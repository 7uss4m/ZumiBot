// End-to-end check of Continue on Codex now in the built server + web UI (local mode), against the FAKE claude
// (backend/tests/fixtures/fake-claude.mjs, reading the harness's h.script) and the FAKE Codex app-server
// (backend/tests/fixtures/fake-codex.mjs, through ZUMIBOT_CODEX_BIN): no real CLI call is ever made, so no login or quota is used.
// Usage: npm run e2e:codex-continue   (builds the server first)
//
// A Claude agent's turn meets Claude's usage limit; its notice offers Continue on Codex now; Codex (never claude) writes the
// handoff on a read-only, untrusted thread; the user creates the chat; it runs the same Claude agent on Codex, with the agent
// file's body and the handoff leading its instructions and without its Claude model.
//
// Hard rules enforced here:
//  - nothing in ~/.claude or ~/.codex is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 3 min.
//
// DOM hooks relied on (data-testid): new-agent, limit-notice (+ data-state), limit-codex, clone-dialog (+ data-step), clone-text,
//   clone-create, handoff-card, composer-input, send-button, agent-message.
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
const HANDOFF = '## Goal\nFix the failing test (HANDOFF-MARK-4K).\n\n## Open items\nRun the suite again.'
const CODEX_REPLY = 'Codex picks it up from the note'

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

  // 2. Codex writes the handoff, on a new read-only, untrusted thread with no model; claude is never called
  const claudeCalls = (await jsonLines(invFile)).length
  const mark = (await codexLog()).length
  await codexReply(HANDOFF)
  await button.click()
  const dialog = page.locator(tid('clone-dialog'))
  await dialog.waitFor({ timeout: T })
  await waitFor(async () => (await dialog.getAttribute('data-step')) === 'review', T, 'the Codex summary to reach review')
  const draft = await page.locator(tid('clone-text')).inputValue()
  assert(draft === HANDOFF, `the review box holds ${JSON.stringify(draft)}`)
  const summaryStart = (await codexLog()).slice(mark).find((l) => l.method === 'thread/start')
  assert(
    summaryStart?.params.baseInstructions.startsWith('You write a handoff note for an agent') &&
      summaryStart.params.sandbox === 'read-only' &&
      summaryStart.params.approvalPolicy === 'untrusted' &&
      summaryStart.params.model === undefined,
    `the summary thread started with ${JSON.stringify(summaryStart?.params && { sandbox: summaryStart.params.sandbox, approvalPolicy: summaryStart.params.approvalPolicy, model: summaryStart.params.model })}`
  )
  assert((await jsonLines(invFile)).length === claudeCalls, 'claude ran while Codex wrote the summary')
  ok('2 Codex writes the handoff on a read-only, untrusted thread with no model; no claude call')

  // 3. Create chat: the same agent, the same folder, run on Codex, from the reviewed note; the source is unchanged
  await page.click(tid('clone-create'))
  let id = null
  await waitFor(
    async () => {
      const m = /\/chat\/([^/?#]+)$/.exec(new URL(page.url()).pathname)
      id = m ? decodeURIComponent(m[1]) : null
      return id !== null && id !== src
    },
    T,
    'the new chat to open'
  )
  const made3 = await metaOf(id)
  assert(
    made3?.agentName === A &&
      made3.engine === 'codex' &&
      made3.cwd === folder &&
      made3.title === 'Test fix (Codex)' &&
      made3.handoff?.text === HANDOFF,
    `the new chat is ${JSON.stringify(made3 && { agentName: made3.agentName, engine: made3.engine, title: made3.title })}`
  )
  assert((await metaOf(src)).engine === undefined, 'the source chat changed engine')
  await page.locator(tid('handoff-card')).waitFor({ timeout: T })
  ok(`3 Create chat opens "Test fix (Codex)": ${A} with engine codex, the same folder and the note; the source is unchanged`)

  // 4. its first turn runs on Codex: the agent's body, then the note, lead the instructions; haiku is not sent
  const mark4 = (await codexLog()).length
  await codexReply(CODEX_REPLY)
  await page.locator(tid('composer-input')).click()
  await page.keyboard.type('continue')
  await page.click(tid('send-button'))
  await page.locator(tid('agent-message'), { hasText: CODEX_REPLY }).waitFor({ timeout: T })
  await waitFor(async () => (await metaOf(id))?.inFlight === false, T, 'the Codex turn to end')
  const turnStart = (await codexLog()).slice(mark4).find((l) => l.method === 'thread/start')
  const instructions = turnStart?.params.baseInstructions ?? ''
  assert(
    instructions.startsWith(BODY) && instructions.includes('HANDOFF-MARK-4K') && turnStart.params.model === undefined,
    `the chat's thread started with model ${JSON.stringify(turnStart?.params.model)} and instructions ${JSON.stringify(instructions.slice(0, 120))}`
  )
  assert((await metaOf(id)).sessionEngine === 'codex', 'the new chat stored no Codex thread')
  // No claude run for the turn: only the bare ack line every typed message gets (acknowledge.ts), whatever the chat's engine; at
  // the limit it fails quietly and the turn does not wait on it.
  const later = (await jsonLines(invFile)).slice(claudeCalls)
  const prompts = later.map((l) => (l.args[l.args.indexOf('--system-prompt') + 1] ?? '').slice(0, 80))
  assert(
    later.every((l) => !l.args.includes('--agent') && prompts.every((p) => p.startsWith('You write the one short line an assistant says'))),
    `claude ran for the Codex chat: ${JSON.stringify(prompts)}`
  )
  ok(
    `4 the new chat's turn runs ${A} on Codex: its body, then the note, lead the instructions; no model, no claude turn (only the ack line)`
  )

  // The source chat's own wait is the user's to drop.
  await rpc(page, 'chats:cancelResume', src)

  // 5. nothing unexpected
  const bad = unexpectedErrors(h.errors, [])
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
