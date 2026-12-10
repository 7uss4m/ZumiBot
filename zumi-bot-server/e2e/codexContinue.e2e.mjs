// End-to-end check of Continue on Codex now in the built server + web UI (local mode), against the FAKE claude
// (backend/tests/fixtures/fake-claude.mjs, reading the harness's h.script) and the FAKE Codex app-server
// (backend/tests/fixtures/fake-codex.mjs, through ZUMIBOT_CODEX_BIN): no real CLI call is ever made, so no login or quota is used.
// Usage: npm run e2e:codex-continue   (builds the server first)
//
// A Claude agent's turn meets Claude's usage limit; its notice offers Continue on Codex now. The button keeps that chat and
// its folder, switches it onto Codex, and sends "continue". The Codex turn runs the same agent from the chat's history,
// without its Claude model. No second chat is opened.
//
// Hard rules enforced here:
//  - nothing in ~/.claude or ~/.codex is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 3 min.
//
// DOM hooks relied on (data-testid): new-agent, limit-notice (+ data-state), limit-codex, agent-message.
// Stored state read: <dataDir>/chats.json; the fake's logs: FAKE_INVOCATIONS_OUT (claude calls), h.codex.log (Codex requests).

import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const A = 'e2e-continue-claude'
const BODY = 'You are the continue test agent.'
const PREFIX = 'zumibot-e2e-codex-continue-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 15_000
const SID = '8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a'
const CODEX_REPLY = 'Codex picks it up in the same chat'

let h = null
const made = [] // every mkdtemp dir made here
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

async function stop() {
  if (!h) return
  const cur = h
  const pid = cur.server.pid
  h = null
  await Promise.race([cur.stop().catch(() => {}), sleep(30_000)])
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

// One raw RPC over a fresh /ws socket from the page, so the auth cookie rides along.
const rpc = (page, method, ...args) =>
  page.evaluate(
    async ({ method, args }) => {
      const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`)
      await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('the socket did not open')))))
      try {
        return await new Promise((res, rej) => {
          ws.onmessage = (e) => {
            const m = JSON.parse(e.data)
            if (m.id === 1) m.ok ? res(m.value) : rej(new Error(m.error))
          }
          ws.send(JSON.stringify({ id: 1, method, args }))
        })
      } finally {
        ws.close()
      }
    },
    { method, args }
  )

const jsonLines = async (file) =>
  (await readFile(file, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
const storedChats = async () => (await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats
const metaOf = async (id) => (await storedChats()).find((c) => c.id === id)
const codexLog = () => jsonLines(h.codex.log)

const line = (o) => JSON.stringify(o)
// As CLI 2.1.299 answers a 429: a rejected rate_limit_event, a synthetic reply, an error result. A reset an hour out keeps the
// wait standing for the whole run.
const limitScript = (resetsAt) =>
  [
    line({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-haiku-5-5', permissionMode: 'default' }),
    line({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' },
      uuid: 'e2e-limit',
      session_id: SID
    }),
    line({
      type: 'assistant',
      message: {
        id: 'e2e-limit-msg',
        model: '<synthetic>',
        role: 'assistant',
        content: [{ type: 'text', text: "You've hit your session limit" }]
      },
      error: 'rate_limit',
      session_id: SID
    }),
    line({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: "You've hit your session limit",
      session_id: SID,
      uuid: randomUUID()
    })
  ].join('\n') + '\n'

// The fake Codex's script for its next turn: a reply in two deltas, then the whole message.
const note = (method, params) => ({ notify: { method, params: { threadId: '$THREAD', turnId: '$TURN', ...params } } })
const codexReply = (text) =>
  writeFile(
    h.codex.script,
    [
      note('item/agentMessage/delta', { itemId: 'msg-1', delta: text.slice(0, 6) }),
      note('item/agentMessage/delta', { itemId: 'msg-1', delta: text.slice(6) }),
      note('item/completed', { item: { type: 'agentMessage', id: 'msg-1', text } })
    ]
      .map((s) => JSON.stringify(s))
      .join('\n') + '\n'
  )

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const folder = await mk('folder')
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  const logs = await mk('logs')
  const invFile = join(logs, 'invocations.jsonl')
  // A Claude agent with a Claude model: the Codex run must not send it.
  await writeFile(join(agentsDir, `${A}.md`), `---\nname: ${A}\ndescription: Fixes tests.\nmodel: haiku\n---\n${BODY}\n`)
  h = await start({ fake: true, fakeCodex: true, dataDir, agentsDir, env: { FAKE_INVOCATIONS_OUT: invFile } })
  h.dataDir = dataDir
  const page = h.page
  await page.locator(tid('new-agent')).waitFor({ timeout: 30_000 })

  // 1. a Claude chat whose turn meets the usage limit: the notice waits, and offers Continue on Codex now
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  await writeFile(h.script, limitScript(resetsAt))
  const src = (await rpc(page, 'chats:create', A, folder)).id
  await rpc(page, 'chats:rename', src, 'Test fix')
  await rpc(page, 'chats:send', src, 'Now fix the failing test', [])
  await waitFor(async () => (await metaOf(src))?.resume?.at === resetsAt * 1000 + 60_000, T, 'the limit wait to be stored')
  await page.goto(`${h.origin}/chat/${encodeURIComponent(src)}`)
  const notice = page.locator(tid('limit-notice')).last()
  await waitFor(async () => (await notice.getAttribute('data-state').catch(() => null)) === 'waiting', T, 'the limit notice to wait')
  const button = notice.locator(tid('limit-codex'))
  await button.waitFor({ timeout: T })
  const label = ((await button.textContent()) ?? '').trim()
  assert(label === 'Continue on Codex now', `the button reads ${JSON.stringify(label)}`)
  ok('1 the Claude turn the usage limit stopped shows a waiting notice with Continue on Codex now')

  // 2. The button keeps this chat: same id, folder and title, now on Codex, returning to Claude after the reset.
  const before = await metaOf(src)
  assert(before.sessionId === SID, `the Claude session was ${JSON.stringify(before.sessionId)}`)
  const claudeCalls = (await jsonLines(invFile)).length
  const mark = (await codexLog()).length
  await codexReply(CODEX_REPLY)
  await button.click()
  await page.locator(tid('agent-message'), { hasText: CODEX_REPLY }).waitFor({ timeout: T })
  await waitFor(
    async () => (await metaOf(src))?.inFlight === false && (await metaOf(src))?.resume === undefined,
    T,
    'the Codex turn to end and the wait to drop'
  )
  const stayed = await metaOf(src)
  assert(
    stayed.agentName === A &&
      stayed.engine === 'codex' &&
      stayed.cwd === folder &&
      stayed.title === 'Test fix' &&
      stayed.handoff === undefined &&
      stayed.engineReturn?.at === resetsAt * 1000 + 60_000,
    `the chat is ${JSON.stringify({ agentName: stayed.agentName, engine: stayed.engine, title: stayed.title, engineReturn: stayed.engineReturn })}`
  )
  assert(decodeURIComponent(new URL(page.url()).pathname.split('/').pop()) === src, 'the page left the chat')
  assert((await storedChats()).filter((c) => c.agentName === A).length === 1, 'a second chat was opened')
  ok('2 the same chat, folder and title now run on Codex, and it returns to Claude after the reset')

  // 3. That turn ran on Codex from the chat's history. haiku is not sent. claude is only the ack line.
  const codexLines = (await codexLog()).slice(mark)
  const threadStart = codexLines.find((l) => l.method === 'thread/start')
  const instructions = threadStart?.params.baseInstructions ?? ''
  const turnStart = codexLines.find((l) => l.method === 'turn/start')
  const prompt = JSON.stringify(turnStart?.params?.input ?? '')
  assert(
    instructions.startsWith(BODY) && threadStart.params.model === undefined && prompt.includes('Now fix the failing test'),
    `the thread started with model ${JSON.stringify(threadStart?.params.model)} and prompt ${prompt.slice(0, 180)}`
  )
  assert(codexLines.filter((l) => l.method === 'thread/start').length === 1, 'Codex opened more than this chat thread')
  assert(stayed.sessionEngine === 'codex', 'the chat stored no Codex thread')
  const later = (await jsonLines(invFile)).slice(claudeCalls)
  const prompts = later.map((l) => (l.args[l.args.indexOf('--system-prompt') + 1] ?? '').slice(0, 80))
  assert(
    later.every((l) => !l.args.includes('--agent') && prompts.every((p) => p.startsWith('You write the one short line an assistant says'))),
    `claude ran for the Codex turn: ${JSON.stringify(prompts)}`
  )
  ok(`3 the same chat's turn runs ${A} on Codex from its history; no model, no claude turn (only the ack line)`)

  // 5. nothing unexpected
  // The open chat's / menu asks Codex for its skills once the chat runs there; the fake app-server has no `skills/list`.
  const bad = unexpectedErrors(h.errors, [/^server stderr: engine commands probe failed \(codex\)$/])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors')
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:codex-continue FAILED' : 'e2e:codex-continue passed')
process.exit(failed ? 1 : 0)
