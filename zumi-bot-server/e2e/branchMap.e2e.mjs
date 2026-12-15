// End-to-end check of the branch map (docs/architecture/branch-map.md) in the built server + web UI (local mode).
// No turn runs: the chats are seeded on disk before the server starts, so no claude (real or fake) is ever called.
// Usage: npm run e2e:branches   (builds first)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gets a throwaway data dir and agents dir made here;
//  - only the mkdtemp dirs made here (plus the harness's own temp root) are deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 2 min.
//
// The seed: chat `src` whose first message was edited (u1 → u2, u2 shown), and fork `fk` made from src at a2.
// DOM hooks relied on (data-testid): side-panel-toggle, side-open-branches, branch-panel, branch-row (+ data-key),
//   branch-go, branch-pick, branch-compare, branch-compare-dialog, branch-col, branch-shared, branch-count, user-message.
// Stored state read: <dataDir>/chats/<id>.json.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-branch-agent'
const OVERALL_TIMEOUT = 2 * 60_000
const T = 15_000
const SHOT = process.env.BRANCH_SHOT // optional: a folder to save screenshots in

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

async function seed(dataDir, cwd) {
  const now = Date.now()
  const meta = (id, title, extra = {}) => ({
    id,
    agentName: AGENT,
    sessionId: null,
    cwd,
    title,
    createdAt: now,
    updatedAt: now,
    inFlight: false,
    ...extra
  })
  const u = (id, text, extra = {}) => ({ type: 'user', id, text, ts: now, ...extra })
  const a = (id, text) => ({ type: 'assistant', id, text, ts: now, agent: AGENT })
  await mkdir(join(dataDir, 'chats'), { recursive: true })
  await writeFile(
    join(dataDir, 'chats.json'),
    JSON.stringify({
      chats: [meta('src', 'Pick a color'), meta('fk', 'Fork of Pick a color', { forkedFrom: { chatId: 'src', itemId: 'a2' } })]
    })
  )
  await writeFile(
    join(dataDir, 'chats', 'src.json'),
    JSON.stringify([u('u2', 'Pick a warm color', { versions: { root: 'u1', index: 1, count: 2 } }), a('a2', 'Orange.')])
  )
  await writeFile(
    join(dataDir, 'chats', 'src.versions.json'),
    JSON.stringify({ u1: { current: 1, list: [{ user: u('u1', 'Pick a cold color'), tail: [a('a1', 'Teal.')] }, null] } })
  )
  await writeFile(
    join(dataDir, 'chats', 'fk.json'),
    JSON.stringify([u('u2', 'Pick a warm color'), a('a2', 'Orange.'), u('u3', 'Darker?'), a('a3', 'Burnt orange.')])
  )
}

const rowKeys = (page) => page.locator(tid('branch-row')).evaluateAll((els) => els.map((e) => e.getAttribute('data-key')))
const row = (page, key) => page.locator(`${tid('branch-row')}[data-key="${key}"]`)

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'zumibot-e2e-branches-'))
  made.push(root)
  const dataDir = join(root, 'data')
  const agentsDir = join(root, 'agents')
  await mkdir(agentsDir, { recursive: true })
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Branch map e2e agent.\n---\nYou are a test agent.\n`)
  await seed(dataDir, root)
  h = await start({ mode: 'local', dataDir, agentsDir })
  const page = h.page

  // 1. the menu row opens the map: the start, both versions, and the fork under v2
  await page.goto(`${h.origin}/chat/src`)
  await page.locator(tid('user-message')).first().waitFor({ timeout: 30_000 })
  await page.locator(tid('side-panel-toggle')).click()
  await page.locator(tid('side-open-branches')).click()
  await page.locator(tid('branch-panel')).waitFor({ timeout: T })
  await page.locator(tid('branch-row')).nth(3).waitFor({ timeout: T })
  const keys = await rowKeys(page)
  assert(JSON.stringify(keys) === JSON.stringify(['src', 'src/u1:0', 'src/u1:1', 'fk']), `rows in tree order (got ${keys})`)
  assert((await row(page, 'src/u1:1').getAttribute('aria-current')) === 'location', 'the shown version is Here')
  assert((await page.locator(tid('branch-count')).textContent()) === '2 branches', 'two leaves')
  if (SHOT) await page.screenshot({ path: join(SHOT, 'branch-map.png') })
  ok('Open Branches shows the start, both versions and the fork under the version it came from')

  // 2. Compare v1 with the fork: nothing shared (v1 is another first message), each side its own messages
  await row(page, 'src/u1:0').locator(tid('branch-pick')).check()
  await row(page, 'fk').locator(tid('branch-pick')).check()
  await page.locator(tid('branch-compare')).click()
  const dialog = page.locator(tid('branch-compare-dialog'))
  await dialog.locator(tid('branch-shared')).waitFor({ timeout: T })
  assert((await dialog.locator(tid('branch-shared')).textContent()).includes('share no messages'), 'v1 and the fork share nothing')
  const cols = dialog.locator(tid('branch-col'))
  assert((await cols.nth(0).textContent()).includes('Teal.'), 'the hidden version is read without switching')
  assert((await cols.nth(1).textContent()).includes('Burnt orange.'), "the fork's own reply")
  if (SHOT) await page.screenshot({ path: join(SHOT, 'branch-compare.png') })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached', timeout: T })
  assert(await page.locator(tid('branch-panel')).isVisible(), 'Esc closes the dialog, not the panel')
  const stored = JSON.parse(await readFile(join(dataDir, 'chats', 'src.json'), 'utf8'))
  assert(stored[0].id === 'u2', 'Compare switched nothing')

  // v2 against the fork: they share the two messages the fork copied
  await row(page, 'src/u1:0').locator(tid('branch-pick')).uncheck()
  await row(page, 'src/u1:1').locator(tid('branch-pick')).check()
  await page.locator(tid('branch-compare')).click()
  await dialog.locator(tid('branch-shared')).waitFor({ timeout: T })
  assert((await dialog.locator(tid('branch-shared')).textContent()).includes('same 2 messages'), 'v2 and the fork share their start')
  await page.keyboard.press('Escape')
  ok('Compare reads both branches side by side, folds the shared start, and Esc leaves the panel open')

  // 3. a click on v1 shows it in the chat, and the map follows
  await row(page, 'src/u1:0').locator(tid('branch-go')).click()
  await page.locator(tid('user-message')).filter({ hasText: 'Pick a cold color' }).waitFor({ timeout: T })
  await page.waitForFunction(
    () => document.querySelector('[data-testid="branch-row"][data-key="src/u1:0"]')?.getAttribute('aria-current') === 'location',
    null,
    { timeout: T }
  )
  ok('a version row switches the chat to that version')

  // 4. the fork row opens the fork, and the map shows it as Here
  await row(page, 'fk').locator(tid('branch-go')).click()
  await page.waitForFunction(() => location.pathname.endsWith('/chat/fk'), null, { timeout: T })
  await page.waitForFunction(
    () => document.querySelector('[data-testid="branch-row"][data-key="fk"]')?.getAttribute('aria-current') === 'location',
    null,
    { timeout: T }
  )
  ok('a fork row opens the fork, and the map stays open on it')

  const errs = unexpectedErrors(h.errors, [])
  assert(errs.length === 0, `unexpected page errors:\n${errs.join('\n')}`)
  ok('no unexpected errors')
}

const timer = setTimeout(() => {
  console.error('TIMEOUT')
  void stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)

main()
  .then(
    () => {
      console.log('\nALL BRANCH MAP E2E CHECKS PASSED')
      process.exitCode = 0
    },
    (err) => {
      console.error(err)
      process.exitCode = 1
    }
  )
  .finally(async () => {
    clearTimeout(timer)
    await stop()
    for (const d of made) await rm(d, { recursive: true, force: true })
  })
