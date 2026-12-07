// End-to-end check of the composer's Rewrite in the built server + web UI (local mode), against the FAKE claude, which
// answers the rewrite call with "Please <draft>." and a list line: no login or quota. Usage: npm run e2e:rewrite
//
// Checks: the button shows only with text typed and is off for a command; the strip shows the rewrite; Use rewrite puts it
// in the box and sends nothing; Keep mine leaves the draft as typed. The harness's temp dirs, server and Chrome are its own.
//
// DOM hooks relied on (data-testid): agent-row, new-chat, new-chat-folder, new-chat-choose-folder, composer-input,
//   send-button, agent-message, user-message, rewrite-button, rewrite-strip, rewrite-text, rewrite-use, rewrite-dismiss.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-rewrite-agent'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const SHOT = process.env.REWRITE_SHOT ?? null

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

async function main() {
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-rewrite-'))
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Rewrite e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  const page = h.page
  const row = page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`)
  await row.waitFor({ timeout: 30_000 })

  // A chat with one turn, so the rewrite has a last reply to read.
  await row.click()
  await page.locator(tid('new-chat')).waitFor({ timeout: T })
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'), null, {
    timeout: 5_000
  })
  await page.locator(tid('composer-input')).fill('hello')
  await page.locator(tid('send-button')).click()
  await page.locator(tid('agent-message')).last().waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('[data-testid="send-button"]')?.getAttribute('aria-label') === 'Send', null, {
    timeout: T
  })
  const users = async () => page.locator(tid('user-message')).count()
  const sentBefore = await users()

  // 1. the button: hidden on an empty box, off for a command
  const button = page.locator(tid('rewrite-button'))
  assert((await button.count()) === 0, 'no Rewrite button on an empty box')
  await page.locator(tid('composer-input')).fill('/later 5pm ping')
  await button.waitFor({ timeout: T })
  assert(await button.isDisabled(), 'a command cannot be rewritten')
  ok('the button shows with text and is off for a command')

  // 2. rewrite, then Use rewrite: the box takes it and nothing is sent
  await page.locator(tid('composer-input')).fill('fix login bug pls')
  assert(!(await button.isDisabled()), 'a draft can be rewritten')
  await button.click()
  const text = page.locator(tid('rewrite-text'))
  await text.waitFor({ timeout: T })
  const shown = await text.textContent()
  assert(shown?.startsWith('Please fix login bug pls.') && shown.includes('- keep it short'), `the rewrite shows (got ${shown})`)
  if (SHOT) await page.screenshot({ path: SHOT })
  await page.locator(tid('rewrite-use')).click()
  await page.locator(tid('rewrite-strip')).waitFor({ state: 'detached', timeout: T })
  const box = await page.locator(tid('composer-input')).innerText()
  assert(box.includes('Please fix login bug pls.') && box.includes('keep it short'), `the box holds the rewrite (got ${box})`)
  assert((await users()) === sentBefore, 'Use rewrite sends nothing')
  ok('Use rewrite puts the rewrite in the box and sends nothing')

  // 3. Keep mine leaves the draft as typed
  await page.locator(tid('composer-input')).fill('add tests')
  await button.click()
  await text.waitFor({ timeout: T })
  await page.locator(tid('rewrite-dismiss')).click()
  await page.locator(tid('rewrite-strip')).waitFor({ state: 'detached', timeout: T })
  assert((await page.locator(tid('composer-input')).innerText()).trim() === 'add tests', 'Keep mine leaves the draft')
  assert((await users()) === sentBefore, 'Keep mine sends nothing')
  ok('Keep mine leaves the draft as typed')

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
  console.log('REWRITE E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
} finally {
  await stop()
  if (work) await rm(work, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
