// End-to-end check of the approval card's "Always allow?" hint (remembered-rule suggestions), in the built server + web UI
// (local mode), against the FAKE claude: no real CLI turn is sent. Usage: npm run e2e:rule-suggest   (builds the server first)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dir created here (plus the harness's own temp root) is deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 3 min.
//
// DOM hooks relied on (data-testid): agent-row (+ data-agent-name), new-chat, new-chat-folder, new-chat-choose-folder,
//   composer-input, send-button, agent-message, approval-card (+ data-status), approval-allow-once, rule-suggest,
//   rule-suggest-row (+ data-prefix), rule-suggest-rules, rule-suggest-allow, rule-suggest-dismiss.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-suggest-agent'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const BASIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'backend', 'tests', 'fixtures', 'stream', 'basic.jsonl')
const SHOT = process.env.E2E_SHOT_DIR ?? null

let h = null
let work = null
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

let seq = 0
// The basic reply, with one asked Bash call per command before its text: the call, its permission request, its result.
async function writeScript(path, commands) {
  const lines = (await readFile(BASIC, 'utf8')).split('\n').filter(Boolean)
  const session = JSON.parse(lines[0]).session_id
  const calls = commands.flatMap((command) => {
    const id = `toolu_s${++seq}`
    const req = `req-s${seq}`
    return [
      JSON.stringify({
        type: 'assistant',
        session_id: session,
        parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
      }),
      JSON.stringify({
        type: 'control_request',
        request_id: req,
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command }, description: 'Run it', tool_use_id: id }
      }),
      `#WAIT_RESPONSE ${req}`,
      JSON.stringify({
        type: 'user',
        session_id: session,
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false }] }
      })
    ]
  })
  const out = []
  for (const line of lines) {
    if (JSON.parse(line).type === 'assistant') out.push(...calls)
    out.push(line)
  }
  await writeFile(path, out.join('\n') + '\n')
}

async function send(page, text) {
  const before = await page.locator(tid('agent-message')).count()
  await page.locator(tid('composer-input')).fill(text)
  await page.locator(tid('send-button')).click()
  return before
}

/** Answers each card of the turn with Allow once, in order, until the reply's text arrives. */
async function allowEach(page, n, before) {
  for (let i = 0; i < n; i++) {
    const card = page.locator(`${tid('approval-card')}[data-status="pending"]`).last()
    await card.waitFor({ timeout: T })
    await card.locator(tid('approval-allow-once')).click()
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="approval-card"][data-status="pending"] .approval-actions button:disabled'),
      null,
      { timeout: T }
    )
    await sleep(150)
  }
  await page.waitForFunction((b) => document.querySelectorAll('[data-testid="agent-message"]').length > b, before, { timeout: 30_000 })
}

async function main() {
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-suggest-'))
  const argsOut = join(work, 'args.json')
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work, FAKE_ARGS_OUT: argsOut } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Rule suggestion e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  const page = h.page

  // 1. a turn of five asked npm test calls and five make build calls, each allowed once
  const first = [...Array(5)].flatMap((_, i) => [`npm test -- case${i}`, `make build`])
  await writeScript(h.script, first)
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).click()
  await page.locator(tid('new-chat')).waitFor({ timeout: T })
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'), null, {
    timeout: 5_000
  })
  let before = await send(page, 'run the tests')
  // The first cards come before any suggestion can: under five approvals, no hint.
  await page
    .locator(`${tid('approval-card')}[data-status="pending"]`)
    .last()
    .waitFor({ timeout: 30_000 })
  await sleep(500)
  assert((await page.locator(tid('rule-suggest')).count()) === 0, 'no hint before five approvals')
  await allowEach(page, first.length, before)
  ok('ten calls allowed once, with no hint before the count was reached')

  // 2. make build again: the hint asks, with the prefix and count; Not now hides it and the card still waits
  await writeScript(h.script, ['make build'])
  before = await send(page, 'build it')
  const card2 = page.locator(`${tid('approval-card')}[data-status="pending"]`).last()
  await card2.waitFor({ timeout: 30_000 })
  const hint2 = card2.locator(tid('rule-suggest'))
  await hint2.waitFor({ timeout: T })
  const head2 = await hint2.textContent()
  assert(head2.includes('You approved make build 5 times for'), `the hint names prefix and count (got ${head2})`)
  assert((await hint2.locator(tid('rule-suggest-rules')).textContent()).includes('Bash(make build:*)'), 'the hint shows the rule')
  if (SHOT) await card2.screenshot({ path: join(SHOT, 'rule-suggest-one.png') })
  await hint2.locator(tid('rule-suggest-dismiss')).click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="rule-suggest"]'), null, { timeout: T })
  assert((await card2.getAttribute('data-status')) === 'pending', 'Not now leaves the card waiting')
  await card2.locator(tid('approval-allow-once')).click()
  await page.waitForFunction((b) => document.querySelectorAll('[data-testid="agent-message"]').length > b, before, { timeout: 30_000 })
  ok('the hint names make build 5 times with its rule; Not now hides it and the card still waits')

  // 3. both commands: make build stays dismissed, npm test is offered; an edited prefix is checked against the command
  await writeScript(h.script, ['make build && npm test -- --ci'])
  before = await send(page, 'build and test')
  const card3 = page.locator(`${tid('approval-card')}[data-status="pending"]`).last()
  await card3.waitFor({ timeout: 30_000 })
  const hint3 = card3.locator(tid('rule-suggest'))
  await hint3.waitFor({ timeout: T })
  const prefixes = await hint3.locator(tid('rule-suggest-row')).evaluateAll((els) => els.map((e) => e.getAttribute('data-prefix')))
  assert(JSON.stringify(prefixes) === JSON.stringify(['npm test']), `only npm test is offered (got ${JSON.stringify(prefixes)})`)
  assert((await hint3.textContent()).includes('You approved npm test 5 times'), 'npm test counted 5 times')
  const input = hint3.locator('input.allow-prefix')
  await input.fill('npm run')
  assert(await hint3.locator(tid('rule-suggest-allow')).isDisabled(), 'a prefix that does not start the command disables the button')
  await input.fill('npm test')
  if (SHOT) await card3.screenshot({ path: join(SHOT, 'rule-suggest-dismissed-one.png') })
  await hint3.locator(tid('rule-suggest-allow')).click()
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-testid="approval-card"]')].at(-1)?.getAttribute('data-status') === 'allowed-once',
    null,
    { timeout: T }
  )
  await page.waitForFunction((b) => document.querySelectorAll('[data-testid="agent-message"]').length > b, before, { timeout: 30_000 })
  const approvals = JSON.parse(await readFile(join(h.dataDir, 'approvals.json'), 'utf8'))
  const rules = JSON.stringify(approvals)
  assert(
    rules.includes('Bash(npm test:*)') && !rules.includes('Bash(make build:*)'),
    `the npm test rule is stored, not make build (${rules})`
  )
  ok('a dismissed prefix stays hidden; Always allow stores Bash(npm test:*) and allows the call once')

  // 4. the next turn carries the rule to the CLI, and its npm test card offers no hint (held)
  await writeScript(h.script, ['npm test -- again'])
  before = await send(page, 'test again')
  const card4 = page.locator(`${tid('approval-card')}[data-status="pending"]`).last()
  await card4.waitFor({ timeout: 30_000 })
  const args = JSON.parse(await readFile(argsOut, 'utf8')).join(' ')
  assert(args.includes('Bash(npm test:*)'), 'the next turn passes the rule to the CLI')
  await sleep(800)
  assert((await card4.locator(tid('rule-suggest')).count()) === 0, 'a held prefix is not suggested again')
  await card4.locator(tid('approval-allow-once')).click()
  await page.waitForFunction((b) => document.querySelectorAll('[data-testid="agent-message"]').length > b, before, { timeout: 30_000 })
  ok('the next turn gets the rule in --settings; a held prefix gets no hint')

  const errors = unexpectedErrors(h.errors, [])
  assert(errors.length === 0, `no unexpected errors (got ${errors.join(' | ')})`)
  ok('no unexpected page or server errors')
}

const timer = setTimeout(() => {
  console.error('TIMEOUT')
  void stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
try {
  await main()
  console.log('PASS')
} catch (err) {
  console.error(err)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await stop()
  if (work) await rm(work, { recursive: true, force: true })
}
