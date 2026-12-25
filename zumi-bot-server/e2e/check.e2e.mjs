// End-to-end check of a chat's check command (docs/architecture/chat-check.md) in the built server + web UI (local mode),
// against the FAKE claude: no login or quota is used. Usage: npm run e2e:check   (builds first)
//
// The check fails once, so its output goes back to the agent as a hidden message (read on the fake's stdin), the agent
// replies, the check runs again and passes: the chip reads Check passed and no extra "you" bubble shows.
// Only the mkdtemp dirs made here are deleted; the server and Chrome are stopped in `finally`; overall timeout 3 min.
// RUN_E2E_SHOTS=<dir> also saves PNGs there.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-check-agent'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
// Fails once (and leaves .ok), then passes: one round goes back to the agent, then the chip reads passed.
const CMD = 'test -f .ok || { touch .ok; echo check-e2e-fail; exit 1; }'
const FAIL = 'check-e2e-fail'
const inJson = (text) => JSON.stringify(text).slice(1, -1)
const BASIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'backend', 'tests', 'fixtures', 'stream', 'basic.jsonl')
const REPLY = 'Done.'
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
  const work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-check-'))
  made.push(work)
  const stdinFile = join(await mkdtemp(join(tmpdir(), 'zumibot-e2e-check-stdin-')), 'stdin.txt')
  made.push(dirname(stdinFile))
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work, FAKE_STDIN_OUT: stdinFile } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Check e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  await writeScript(h.script, REPLY)
  const page = h.page
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })

  // 1. a chat with one reply and no check: no chip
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
  const chip = page.locator(tid('check-chip'))
  assert((await chip.count()) === 0, 'a chat with no check has no chip')
  ok('a chat with no check shows no chip')

  // 2. attach a check as Autopilot does (no UI adds one), then edit it from the chip's menu
  const [chat] = await rpc(page, 'chats:list')
  await rpc(page, 'chats:setCheck', chat.id, { command: 'npm test', rounds: 3 })
  await chip.waitFor({ timeout: T })
  assert((await chip.textContent()).trim() === 'Check', 'the chip reads Check')
  await chip.click()
  await page.locator(tid('check-menu')).waitFor({ timeout: T })
  await page.locator(tid('check-command')).fill(CMD)
  await page.locator(tid('check-rounds')).fill('2')
  await page.locator(tid('check-command')).focus()
  await shot(page, 'menu.png')
  await page.locator(tid('check-save')).click()
  await page.locator(tid('check-menu')).waitFor({ state: 'detached', timeout: T })
  ok('a chat with a check shows the chip, and its menu saves a change')

  // 3. the next turn: the check fails once, its output goes back, the agent replies, the check passes
  await page.locator(tid('composer-input')).fill('fix the tests')
  await page.locator(tid('send-button')).click()
  await until(
    async () => (await readFile(stdinFile, 'utf8').catch(() => '')).includes('<bash-input>'),
    30_000,
    'the failed check reached the agent'
  )
  const stdin = await readFile(stdinFile, 'utf8')
  assert(stdin.includes(inJson('(round 1 of 2)')), `stdin lacks the round line:\n${stdin}`)
  assert(stdin.includes(inJson(`<bash-stdout>${FAIL}\n[exit code 1]</bash-stdout>`)), `stdin lacks the output:\n${stdin}`)
  ok('the failure reached the agent as round 1 of 2 with its output')
  await until(
    async () => (await chip.textContent()).includes('Check passed'),
    30_000,
    async () => `chip reads ${await chip.textContent()}`
  )
  assert((await chip.getAttribute('data-tone')) === 'ok', 'the passed chip is ok')
  assert((await page.locator(tid('user-message')).count()) === 2, 'the hidden message drew no user bubble')
  assert((await page.locator(tid('agent-message')).count()) === 3, 'the agent answered the failed check')
  await shot(page, 'passed.png')
  ok('the retry turn ran, the check passed, and no extra bubble shows')

  // 4. Last log opens the check in the Processes panel; Remove clears it
  await chip.click()
  await page.locator(tid('check-log')).click()
  await page.locator(tid('process-log-panel')).waitFor({ timeout: T })
  assert((await page.locator(tid('process-log-command')).textContent()) === CMD, 'the log is the check')
  await chip.click()
  await page.locator(tid('check-remove')).click()
  await chip.waitFor({ state: 'detached', timeout: T })
  ok('Last log opens the check; Remove clears it and its chip')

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
  console.log('CHECK E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
