// End-to-end check of /reach-goal and a check command in one chat (reach-goal.md, chat-check.md), against the FAKE claude.
// Usage: npm run e2e:goal-check   (builds first)
//
// While the goal is working, its nudges own each turn and the check does not run. Once the agent says "Goal reached.",
// the check runs and fails once: its output goes back as round 1 of 2 and opens the goal again (the message carries the
// goal and the verdict rule). The agent says reached again, the check passes, and both chips end green. Only the mkdtemp dirs made here are deleted; server and Chrome stop in `finally`.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-goal-check-agent'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
// Fails once (and leaves .ok), then passes: one round goes back to the agent, then the chip reads passed.
const CMD = 'test -f .ok || { touch .ok; echo check-e2e-fail; exit 1; }'
const FAIL = 'check-e2e-fail'
const inJson = (text) => JSON.stringify(text).slice(1, -1)
const BASIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'backend', 'tests', 'fixtures', 'stream', 'basic.jsonl')
const NOT_YET = 'Working on it.\n\nGoal not reached yet: tests still red'
const REACHED = 'All green now.\n\nGoal reached.'
const SHOTS = process.env.RUN_E2E_SHOTS || null

let h = null
const made = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`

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

/** basic.jsonl with its "pong" reply swapped for `text` (the fake re-reads the script on every run). */
async function writeScript(path, text) {
  const out = []
  for (const line of (await readFile(BASIC, 'utf8')).split('\n').filter(Boolean)) {
    const m = JSON.parse(line)
    if (m.type === 'stream_event' && m.event?.delta?.type === 'text_delta') m.event.delta.text = text
    else if (m.type === 'assistant') m.message.content = [{ type: 'text', text }]
    else if (m.type === 'result') m.result = text
    out.push(JSON.stringify(m))
  }
  await writeFile(path, out.join('\n') + '\n')
}

/** Never throws: a screenshot is for the reviewer's eyes, not a check. */
async function shot(page, name) {
  if (!SHOTS) return
  try {
    await mkdir(SHOTS, { recursive: true })
    await page.screenshot({ path: join(SHOTS, name) })
    console.log(`shot ${name}`)
  } catch (e) {
    console.log(`shot ${name} failed: ${e instanceof Error ? e.message : e}`)
  }
}

/** `msg` may be a function, read at the failure, so it can say what the page shows by then. */
async function until(fn, ms, msg) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`ASSERT FAILED: ${typeof msg === 'function' ? await msg() : msg}`)
    await sleep(100)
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

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-goalcheck-'))
  made.push(work)
  const stdinFile = join(await mkdtemp(join(tmpdir(), 'zumibot-e2e-goalcheck-stdin-')), 'stdin.txt')
  made.push(dirname(stdinFile))
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work, FAKE_STDIN_OUT: stdinFile } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Goal and check e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  await writeScript(h.script, 'Hi.')
  const page = h.page
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })

  // 1. a chat with a check attached
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).click()
  await page.locator(tid('new-chat')).waitFor({ timeout: T })
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'), null, {
    timeout: 5_000
  })
  await page.locator(tid('composer-input')).fill('hello')
  await page.locator(tid('send-button')).click()
  await page.locator(tid('agent-message')).first().waitFor({ timeout: 30_000 })
  const check = page.locator(tid('check-chip'))
  const [chat] = await rpc(page, 'chats:list')
  await rpc(page, 'chats:setCheck', chat.id, { command: CMD, rounds: 2 })
  await check.waitFor({ timeout: T })
  ok('the check is attached')

  // 2. /reach-goal: the nudges own the turns, and no check runs meanwhile
  await writeScript(h.script, NOT_YET)
  await page.locator(tid('composer-input')).fill('/reach-goal all tests pass')
  await page.locator(tid('send-button')).click()
  const goal = page.locator(tid('goal-chip'))
  await goal.waitFor({ timeout: 30_000 })
  await until(
    async () => (await readFile(stdinFile, 'utf8').catch(() => '')).includes('Keep going toward the goal: all tests pass'),
    30_000,
    'the nudge reached the agent'
  )
  assert((await check.getAttribute('data-tone')) === 'idle', `no check ran while the goal worked (chip: ${await check.textContent()})`)
  assert(
    !(await readFile(join(work, '.ok')).then(
      () => true,
      () => false
    )),
    'the check command never ran while the goal worked'
  )
  ok('while the goal works, its nudges go out and the check stays idle')

  // 3. the agent says the goal is met: now the check runs, fails once, goes back, and passes
  await writeScript(h.script, REACHED)
  await until(
    async () => (await goal.textContent()).includes('Goal reached'),
    30_000,
    async () => `goal chip reads ${await goal.textContent()}`
  )
  await until(
    async () => (await readFile(stdinFile, 'utf8').catch(() => '')).includes(inJson('(round 1 of 2)')),
    30_000,
    'the failed check reached the agent'
  )
  const stdin = await readFile(stdinFile, 'utf8')
  assert(stdin.includes(inJson(`<bash-stdout>${FAIL}\n[exit code 1]</bash-stdout>`)), `stdin lacks the check output:\n${stdin}`)
  assert(
    stdin.includes(inJson('The goal is open again until the check passes: all tests pass')),
    `stdin lacks the reopened goal:\n${stdin}`
  )
  assert(stdin.includes(inJson('Goal reached.')), 'the reopened goal asks for the verdict line again')
  ok('after "Goal reached." the check ran, failed, went back as round 1 of 2, and opened the goal again')
  await until(
    async () => (await check.textContent()).includes('Check passed'),
    30_000,
    async () => `check chip reads ${await check.textContent()}`
  )
  await until(
    async () => (await goal.textContent()).includes('Goal reached'),
    T,
    async () => `goal chip reads ${await goal.textContent()}`
  )
  assert((await page.locator(tid('user-message')).count()) === 2, 'nudges and the check result drew no user bubble')
  await shot(page, 'both.png')
  ok('the agent met the reopened goal, the check passed, and no hidden message drew a bubble')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors')
}

const timer = setTimeout(() => {
  console.error(`FAIL: overall timeout ${OVERALL_TIMEOUT / 1000} s`)
  void stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let code = 0
try {
  await main()
  console.log('GOAL + CHECK E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
