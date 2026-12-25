// End-to-end check of Undo send in the built server + web UI (local mode), against the FAKE claude: no login or quota.
// Usage: npm run e2e:undo-send
//
// Checks: after Send the box empties and the Undo pill shows, with nothing sent yet; Undo puts the text back and it never
// goes; left alone, the message goes after 5 s and gets its reply; turned off on the device, Send goes at once with no pill.
// The harness's temp dirs, server and Chrome are its own.
//
// DOM hooks relied on (data-testid): agent-row, new-chat, new-chat-folder, new-chat-choose-folder, composer-input,
//   send-button, agent-message, user-message, undo-send, undo-send-btn.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-undo-send-agent'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const SHOT = process.env.UNDO_SEND_SHOT ?? null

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
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-undo-send-'))
  h = await start({ mode: 'local', fake: true, undoSend: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Undo send e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  const page = h.page
  const row = page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`)
  await row.waitFor({ timeout: 30_000 })

  // A chat with one turn: the new-chat screen's first message starts the chat and is not held.
  await row.click()
  await page.locator(tid('new-chat')).waitFor({ timeout: T })
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'), null, {
    timeout: 5_000
  })
  const input = page.locator(tid('composer-input'))
  await input.fill('hello')
  await page.locator(tid('send-button')).click()
  await page.locator(tid('agent-message')).last().waitFor({ timeout: 30_000 })
  const idle = () =>
    page.waitForFunction(() => document.querySelector('[data-testid="send-button"]')?.getAttribute('aria-label') === 'Send', null, {
      timeout: T
    })
  await idle()
  const users = async () => page.locator(tid('user-message')).count()
  const replies = async () => page.locator(tid('agent-message')).count()
  const pill = page.locator(tid('undo-send'))

  // 1. Send holds: the box empties, the pill shows, nothing is sent yet
  const before = await users()
  await input.fill('typo mesage')
  await page.locator(tid('send-button')).click()
  await pill.waitFor({ timeout: T })
  assert((await input.innerText()).trim() === '', 'the box empties at Send')
  assert((await users()) === before, 'nothing is sent while the pill shows')
  if (SHOT) await page.screenshot({ path: SHOT })
  ok('Send empties the box and shows the Undo pill')

  // 2. Undo: the text comes back and it never goes
  await page.locator(tid('undo-send-btn')).click()
  await pill.waitFor({ state: 'detached', timeout: T })
  assert((await input.innerText()).trim() === 'typo mesage', 'Undo puts the text back in the box')
  await sleep(6_000)
  assert((await users()) === before, 'an undone message is never sent')
  ok('Undo puts the message back and nothing goes')

  // 3. Left alone, it goes after the hold and gets its reply
  const repliesBefore = await replies()
  await input.fill('typo message fixed')
  const sentAt = Date.now()
  await page.locator(tid('send-button')).click()
  await pill.waitFor({ timeout: T })
  await pill.waitFor({ state: 'detached', timeout: 10_000 })
  const held = Date.now() - sentAt
  assert(held >= 4_000, `the message waited about 5 s (waited ${held} ms)`)
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="user-message"]').length > n, before, { timeout: T })
  const last = await page.locator(tid('user-message')).last().innerText()
  assert(last.includes('typo message fixed'), `the sent text is the one shown (got ${last})`)
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="agent-message"]').length > n, repliesBefore, {
    timeout: 30_000
  })
  await idle()
  ok(`the message went after ${(held / 1000).toFixed(1)} s and got its reply`)

  // 4. Off on this device: Send goes at once, no pill
  await page.evaluate(() => localStorage.setItem('zumibot.undoSend', 'off'))
  const count = await users()
  await input.fill('straight away')
  await page.locator(tid('send-button')).click()
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="user-message"]').length > n, count, { timeout: 3_000 })
  assert((await pill.count()) === 0, 'no pill when Undo send is off')
  ok('turned off, Send goes at once')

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
  console.log('UNDO SEND E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
} finally {
  await stop()
  if (work) await rm(work, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
