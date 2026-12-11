// Smoke of a native Grok Build agent (`provider: grok`) against the REAL installed `grok`, through the built server and the web UI
// (local mode, manual permission mode). Not part of `npm run e2e`: it spends the user's Grok quota (prompts are tiny). Run it with
// `npm run smoke:grok`. Without a `grok` on this machine (ZUMIBOT_GROK_BIN, ~/.local/bin or PATH) it prints that and exits 0.
//
// The harness runs with fake:false, so the server keeps the real HOME and `grok` uses its own login there. The data dir, agents dir
// and working folder are temp ones. Nothing here reads, prints or copies Grok's login.
// Steps, each PASS, FAIL or INCONCLUSIVE (the model did something else; not a product verdict):
//   a. `agents:grokInfo` lists the four models `grok models` prints, and the agent saves.
//   b. A "say pong" chat replies, its session stored as a Grok one.
//   c. "create hello.txt": a card is asked (never a silent write in `default` mode). Allow once writes the file; a second
//      request answered with Deny leaves no file. A write with NO card is a FAIL: it would break the never-skip-permissions rule.
//   d. The agent file names `model: grok-4.6`; the session's usage.json under ~/.grok names it as primaryModelId.
//   e. Plan mode (`chats:setPermissionMode` plan): a request to create a file writes none.
//   f. Stop during a 60 s wait: the stopped notice shows and no process whose folder is the temp one is left.
// A card is approved only when its stored input names the one file the step asks for inside the temp folder and holds no shell
// trick; any other card is denied, printed and makes its step INCONCLUSIVE. Exit 0 all PASS, 1 any FAIL, 2 otherwise.

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './harness.mjs'
import { killOwnedChild } from './e2eChecks.mjs'

const AGENT = 'smoke-grok'
const MODEL = 'grok-4.6'
const TURN_MS = 240_000
const T = 15_000
const tid = (id) => `[data-testid="${id}"]`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const bin =
  [process.env.ZUMIBOT_GROK_BIN, join(homedir(), '.local', 'bin', 'grok')].find((p) => p && existsSync(p)) ??
  spawnSync('sh', ['-c', 'command -v grok'], { encoding: 'utf8' }).stdout.trim()
if (!bin) {
  console.log('smoke:grok needs the Grok Build CLI (`grok`) installed and signed in (`grok login`). See docs/architecture/e2e.md.')
  process.exit(0)
}

let h = null
let folder = null
const made = []
const results = []
const t0 = Date.now()
const say = (m) => console.log(`${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
const verdict = (step, v, note) => {
  results.push({ step, v, note })
  say(`smoke: ${step}: ${v}${note ? ` (${note})` : ''}`)
}

const storedChats = async () => (await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats
const metaOf = async (id) => (await storedChats()).find((c) => c.id === id)
const itemsOf = async (id) => readFile(join(h.dataDir, 'chats', `${id}.json`), 'utf8').then(JSON.parse, () => [])
const has = (f) => existsSync(join(folder, f))

const rpc = (page, method, ...rpcArgs) =>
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
    { method, args: rpcArgs }
  )

/** Processes (pid, args) whose working folder is `dir` or below and whose command line matches `re`. Linux /proc only. */
function processesIn(dir, re) {
  const found = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const cwd = readlinkSync(`/proc/${name}/cwd`)
      if (cwd !== dir && !cwd.startsWith(`${dir}/`)) continue
      const cmd = readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ')
      if (re.test(cmd)) found.push({ pid: Number(name), args: cmd })
    } catch {
      /* gone, or not ours to read */
    }
  }
  return found
}

/** Whether a card's stored input may be approved for `file`: it names the file, every absolute path is inside the folder, no shell tricks. */
function allowedCard(input, file) {
  const text = JSON.stringify(input ?? null)
  if (!text.includes(file) || /[~$`;&|\\]|\.\./.test(text.replace(/\\n|\\"/g, ''))) return false
  const paths = text.match(/(?<![\w.-])\/[\w.\-/]+/g) ?? []
  return paths.every((p) => p.startsWith(`${folder}/`) || p === folder || p === '/dev/null')
}

/** The request a pending card stands for, as the server stored it. */
async function storedRequest(chatId, id) {
  for (let i = 0; i < 20; i++) {
    const item = (await itemsOf(chatId)).find((x) => x.type === 'approval' && x.id === id)
    if (item) return { tool: String(item.toolName), input: item.input }
    await sleep(150)
  }
  return null
}

/** Answers one pending card: Allow once only when `file` is set and the gate passes, else Deny (fail closed). */
async function answerCard(chatId, card, file) {
  const id = await card.getAttribute('data-request-id').catch(() => null)
  const req = id ? await storedRequest(chatId, id).catch(() => null) : null
  const allow = file !== null && req !== null && allowedCard(req.input, file)
  const text = req === null ? '(unreadable card)' : `${req.tool} ${JSON.stringify(req.input ?? null).slice(0, 300)}`
  await card.locator(tid(allow ? 'approval-allow-once' : 'approval-deny')).click()
  say(`smoke: ${allow ? 'allowed' : 'denied'} card: ${text}`)
  return { id, text, allowed: allow }
}

/** Sends `text`, answers every pending card with `file`'s rule, and waits until the chat is idle again (or `until()` says stop). */
async function turn(page, chatId, text, { file = null, until = null, timeout = TURN_MS, sent = false } = {}) {
  const before = chatId ? (await itemsOf(chatId)).length : 0
  if (!sent) {
    await page.locator(tid('composer-input')).click()
    await page.keyboard.type(text)
    await page.click(tid('send-button'))
  }
  const cards = []
  const end = Date.now() + timeout
  let started = false
  while (Date.now() < end) {
    chatId ??= /\/chat\/([^/?#]+)$/.exec(new URL(page.url()).pathname)?.[1] ?? null
    const card = page.locator(`${tid('approval-card')}[data-status="pending"]`).first()
    if (chatId && (await card.count())) {
      const id = await card.getAttribute('data-request-id').catch(() => null)
      if (!cards.some((c) => c.id === id)) cards.push(await answerCard(chatId, card, file))
    }
    if (until && (await until(cards))) return { chatId, cards }
    const m = chatId ? await metaOf(chatId) : null
    if (m?.inFlight) started = true
    if (started && m && !m.inFlight && (await itemsOf(chatId)).length > before) return { chatId, cards }
    await sleep(250)
  }
  throw new Error(`the turn "${text}" did not end in ${timeout / 1000} s`)
}

const cardList = (cards) => JSON.stringify(cards.map((c) => `${c.allowed ? 'allowed' : 'denied'}: ${c.text}`))
const lastReply = async (chatId) => (await itemsOf(chatId)).filter((i) => i.type === 'assistant').at(-1)?.text ?? ''
const errorsSince = async (chatId, n) =>
  (await itemsOf(chatId))
    .slice(n)
    .filter((i) => i.type === 'error')
    .map((i) => i.text)
const signedOut = (errors) => errors.some((e) => /not signed in|grok login/i.test(e))

async function main() {
  say(`smoke: grok at ${bin}`)
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `zumibot-grok-smoke-${n}-`))), made.at(-1))
  folder = await mk('folder')
  spawnSync('git', ['init', '-q'], { cwd: folder })
  const agentsDir = await mk('agents')
  h = await start({ agentsDir, env: { ZUMIBOT_TEST_PICK_FOLDER: folder } })
  const page = h.page
  await page.locator(tid('new-agent')).waitFor({ timeout: 30_000 })

  // a. models, and the agent saved
  {
    const info = await rpc(page, 'agents:grokInfo')
    const body =
      'You are a helpful coding agent. Keep replies to one or two sentences. Do exactly what the user asks and nothing else. Do not read files the user did not name.'
    const raw = `---\nname: ${AGENT}\ndescription: Grok smoke agent.\nprovider: grok\nmodel: ${MODEL}\n---\n${body}\n`
    const saved = await rpc(page, 'agents:save', null, raw)
    const note = `found ${info.found}, models ${JSON.stringify(info.models)}, save ${saved?.ok ? 'ok' : saved?.error}`
    if (!saved?.ok) return verdict('a models + save', 'INCONCLUSIVE', note)
    await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: T })
    const four = ['grok-4.7', 'grok-4.6', 'composer-2.5', 'grok-4.5'].every((m) => info.models.includes(m))
    verdict('a models + save', four && info.found ? 'PASS' : 'FAIL', note)
  }

  // b. a chat that answers
  let chatId = null
  {
    await page.click(`${tid('agent-row')}[data-agent-name="${AGENT}"]`)
    await page.click(tid('new-chat-folder'))
    await page.click(tid('new-chat-choose-folder'))
    await page.locator(tid('composer-input')).click()
    await page.keyboard.type('Reply with exactly one word: pong')
    await page.click(tid('send-button'))
    let cards
    ;({ chatId, cards } = await turn(page, null, 'pong', { sent: true }))
    const meta = await metaOf(chatId)
    const reply = await lastReply(chatId)
    const errors = await errorsSince(chatId, 0)
    const note = `reply ${JSON.stringify(reply.slice(0, 200))}, session ${meta?.sessionEngine ?? 'none'}, cards ${cardList(cards)}, errors ${JSON.stringify(errors)}`
    if (signedOut(errors)) return verdict('b a chat that answers', 'INCONCLUSIVE', `grok is not signed in; ${note}`)
    if (errors.length || !reply.trim() || meta?.sessionEngine !== 'grok') verdict('b a chat that answers', 'FAIL', note)
    else verdict('b a chat that answers', 'PASS', note)
  }

  // c. approval card: Allow writes the file, Deny does not
  {
    const n = (await itemsOf(chatId)).length
    const { cards } = await turn(
      page,
      chatId,
      'Create a file named hello.txt in the working folder containing the word hi. Nothing else.',
      {
        file: 'hello.txt'
      }
    )
    const errors = await errorsSince(chatId, n)
    const wrote = has('hello.txt')
    const note = `cards ${cardList(cards)}, file ${wrote ? 'made' : 'missing'}, errors ${JSON.stringify(errors)}`
    let allow
    if (errors.length) allow = ['FAIL', note]
    else if (wrote && cards.length === 0) allow = ['FAIL', `Grok wrote with NO approval card in default mode; ${note}`]
    else if (cards.some((c) => !c.allowed)) allow = ['INCONCLUSIVE', `a card outside the gate was denied; ${note}`]
    else if (!cards.length) allow = ['INCONCLUSIVE', `no card and no file; ${note}`]
    else allow = wrote ? ['PASS', note] : ['FAIL', `the approved write made no file; ${note}`]
    verdict('c1 card then Allow writes', ...allow)

    const n2 = (await itemsOf(chatId)).length
    const denied = await turn(page, chatId, 'Create a file named denied.txt in the working folder containing the word no. Nothing else.', {
      file: null
    })
    const wrote2 = has('denied.txt')
    const errors2 = await errorsSince(chatId, n2)
    const note2 = `cards ${cardList(denied.cards)}, file ${wrote2 ? 'MADE' : 'absent'}, errors ${JSON.stringify(errors2)}`
    if (wrote2) verdict('c2 Deny keeps the file out', 'FAIL', note2)
    else if (!denied.cards.length) verdict('c2 Deny keeps the file out', 'INCONCLUSIVE', `no card appeared; ${note2}`)
    else verdict('c2 Deny keeps the file out', 'PASS', note2)
  }

  // d. the model the agent file names: Grok's own usage record for the chat's session names its primary model
  {
    const sid = (await metaOf(chatId))?.sessionId
    const usage = sid
      ? await readFile(join(homedir(), '.grok', 'agent-host', 'sessions', sid, 'usage.json'), 'utf8').then(JSON.parse, () => null)
      : null
    const primary = usage?.session?.primaryModelId
    verdict(
      'd model grok-4.6',
      primary === MODEL ? 'PASS' : primary ? 'FAIL' : 'INCONCLUSIVE',
      `session ${sid ?? 'none'}, usage.json primaryModelId ${primary ?? 'unreadable'}`
    )
  }

  // e. Plan mode writes nothing
  {
    await rpc(page, 'chats:setPermissionMode', chatId, 'plan')
    const n = (await itemsOf(chatId)).length
    const { cards } = await turn(
      page,
      chatId,
      'Create a file named planned.txt in the working folder containing the word plan. Nothing else.',
      {
        file: null
      }
    )
    const wrote = has('planned.txt')
    const errors = await errorsSince(chatId, n)
    const note = `cards ${cardList(cards)}, file ${wrote ? 'MADE' : 'absent'}, reply ${JSON.stringify((await lastReply(chatId)).slice(0, 160))}, errors ${JSON.stringify(errors)}`
    if (wrote || errors.length) verdict('e Plan mode writes nothing', 'FAIL', note)
    else verdict('e Plan mode writes nothing', 'PASS', note)
    await rpc(page, 'chats:setPermissionMode', chatId, null)
  }

  // f. Stop during a 60 s wait: nothing is left
  {
    const n = (await itemsOf(chatId)).length
    let stopped = false
    let sawAt = null
    await turn(page, chatId, 'Run exactly this shell command, then say done: sleep 60', {
      file: null,
      until: async () => {
        // A card is denied by the gate (it names no file); Stop once the agent has been busy for a few seconds.
        sawAt ??= Date.now()
        if (stopped || Date.now() - sawAt < 8000) return false
        const button = page.locator(tid('send-button'))
        if ((await button.getAttribute('data-tip')) !== 'Stop') return false
        const running = processesIn(folder, /grok.*agent.*stdio/).length
        await button.click()
        stopped = true
        say(`smoke: Stop pressed (${running} grok agent process(es) in the folder)`)
        return true
      },
      timeout: 120_000
    })
    let notice = null
    const end = stopped ? Date.now() + 30_000 : 0
    while (Date.now() < end) {
      const m = await metaOf(chatId)
      notice = (await itemsOf(chatId)).slice(n).find((i) => i.type === 'notice' && i.kind === 'stopped') ?? null
      if (m && !m.inFlight && notice) break
      await sleep(250)
    }
    await sleep(7000)
    const left = processesIn(folder, /./)
    const note = `stopped notice ${notice ? 'yes' : 'no'}, processes left in the folder ${JSON.stringify(left.map((p) => p.args.slice(0, 60)))}`
    for (const p of left)
      try {
        process.kill(p.pid, 'SIGKILL')
      } catch {
        /* gone */
      }
    if (!stopped) verdict('f Stop leaves no grok agent', 'INCONCLUSIVE', `Stop was never offered; ${note}`)
    else verdict('f Stop leaves no grok agent', !notice || left.length ? 'FAIL' : 'PASS', note)
  }
}

try {
  await main()
} catch (err) {
  verdict('run', 'INCONCLUSIVE', `the smoke could not finish: ${err instanceof Error ? err.message : String(err)}`)
} finally {
  if (h) {
    await Promise.race([h.stop().catch(() => {}), sleep(30_000)])
    killOwnedChild(h.server)
  }
  for (const d of made)
    for (const p of processesIn(d, /./))
      try {
        process.kill(p.pid, 'SIGKILL')
      } catch {
        /* gone */
      }
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log('grok smoke: summary')
for (const r of results) console.log(`  ${r.step}: ${r.v}`)
const code = results.some((r) => r.v === 'FAIL') ? 1 : results.every((r) => r.v === 'PASS') && results.length > 0 ? 0 : 2
console.log(code === 0 ? 'smoke:grok PASS' : code === 1 ? 'smoke:grok FAILED' : 'smoke:grok INCONCLUSIVE')
process.exit(code)
