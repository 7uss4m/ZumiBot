// End-to-end check of /reach-goal (docs/architecture/reach-goal.md) in the built server + web UI (local mode), against the
// FAKE claude: no login or quota is used. Usage: npm run e2e:reach-goal   (builds first)
//
// The fake first ends its replies with "Goal not reached yet: …", so the agent is sent back by itself with a hidden nudge
// (read on the fake's stdin); then its replies end with "Goal reached.": the loop stops and the chip says so.
// Only the mkdtemp dirs made here are deleted; the server and Chrome are stopped in `finally`; overall timeout 3 min.
// RUN_E2E_SHOTS=<dir> also saves PNGs there.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-goal-agent'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const BASIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'backend', 'tests', 'fixtures', 'stream', 'basic.jsonl')
const NOT_YET = 'Fixed the parser.\n\nGoal not reached yet: one test still fails.'
const REACHED = 'All 12 tests pass.\n\nGoal reached.'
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

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-goal-'))
  made.push(work)
  const stdinFile = join(await mkdtemp(join(tmpdir(), 'zumibot-e2e-goal-stdin-')), 'stdin.txt')
  made.push(dirname(stdinFile))
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work, FAKE_STDIN_OUT: stdinFile } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Goal e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  await writeScript(h.script, NOT_YET)
  const page = h.page
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })

  // 1. a chat; the / menu offers /reach-goal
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
  await page.locator(tid('composer-input')).click()
  await page.keyboard.type('/reach')
  await until(async () => (await page.getByText('/reach-goal').count()) > 0, T, 'the / menu lists /reach-goal')
  await shot(page, 'menu.png')
  await page.keyboard.press('Escape')
  ok('the / menu offers /reach-goal')

  // 2. send the goal in plain words; the reply is not there yet, so the agent is sent back by itself
  await page.locator(tid('composer-input')).fill('/reach-goal all tests pass')
  await page.locator(tid('send-button')).click()
  const chip = page.locator(tid('goal-chip'))
  await chip.waitFor({ timeout: 30_000 })
  await until(
    async () => (await readFile(stdinFile, 'utf8').catch(() => '')).includes('Keep going toward the goal: all tests pass'),
    30_000,
    'the nudge reached the agent'
  )
  ok('a reply that says "not reached yet" sends the agent back with a hidden nudge')

  // 3. the agent says it is done: the goal ends, the chip says so, and no nudge drew a bubble
  await writeScript(h.script, REACHED)
  await until(
    async () => (await chip.textContent()).includes('Goal reached'),
    30_000,
    async () => `chip reads ${await chip.textContent()}`
  )
  assert((await chip.getAttribute('data-tone')) === 'ok', 'the reached chip is ok')
  assert((await page.locator(tid('user-message')).count()) === 2, 'the nudges drew no user bubble')
  assert((await page.locator(tid('agent-message')).count()) >= 3, 'the agent answered at least one nudge')
  await shot(page, 'reached.png')
  ok('"Goal reached." ends the loop and the chip reads Goal reached')

  // 4. the menu shows the goal; Dismiss removes the chip
  await chip.click()
  assert((await page.locator(tid('goal-text')).textContent()) === 'all tests pass', 'the menu quotes the goal')
  await page.locator(tid('goal-dismiss')).click()
  await chip.waitFor({ state: 'detached', timeout: T })
  ok('the menu shows the goal and Dismiss removes it')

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
  console.log('REACH GOAL E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
