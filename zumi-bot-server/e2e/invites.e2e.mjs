// End-to-end check of scoped invites in the built server + web UI (VPS mode, Invites need it) against the FAKE claude: no real
// CLI turn is sent, so no login or quota is used. Usage: npm run e2e:invites   (builds first)
//
// The owner makes an invite from the sidebar menu (Invite…) and reads the one-time link out of the dialog's field, not the
// clipboard. A guest is a second browser context with no owner session: it opens the link (the server sets the cb_guest cookie
// and sends it to /guest).
//
//  1 Chat invite: the guest sees the chat, sends `hello`, gets the fake reply and its own message (marked `mine`, no author
//    line); the owner's chat shows the message with the `Guest (guest)` badge and the header's Shared chip.
//  2 The guest asking for `/` gets the owner's sign-in page, never the app.
//  3 The owner revokes in the chip's menu: the open guest page shows "This invite has ended."; reopening the link is a 404
//    with "This link has expired or was revoked.".
//  4 Agent invite: the guest has no chat yet, clicks New chat, sends, and the owner sees the new chat under the agent in the
//    sidebar, with the guest badge on its message.
//
// DOM hooks relied on (data-testid): agent-row (+ data-agent-name), agent-toggle, agent-menu-button, agent-menu-invite,
//   chat-row (+ data-chat-id), chat-menu-invite, invite-dialog, invite-name, invite-create, invite-url, invite-cancel,
//   shared-chip, shared-chip menu's revoke (button text "Revoke"), guest-from, guest-input, guest-send,
//   guest-user-message, agent-message, guest-ended, guest-new-chat, guest-sub.
// Stored state read: <dataDir>/chats.json.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-invites-agent'
const PREFIX = 'zumibot-e2e-invites-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 15_000
const GONE_TEXT = 'This link has expired or was revoked.'

let h = null
let guestCtx = null
const made = [] // every mkdtemp dir made here
const guestErrors = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const metaOf = async (chatId) => (await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats.find((c) => c.id === chatId)
const itemsOf = async (id) => readFile(join(h.dataDir, 'chats', `${id}.json`), 'utf8').then(JSON.parse, () => [])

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
  await Promise.race([guestCtx?.close().catch(() => {}), sleep(5_000)])
  await Promise.race([cur.stop().catch(() => {}), sleep(30_000)])
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

// One raw RPC over a fresh /ws socket from the owner's page, so the session cookie rides along.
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

const chatRow = (page, id) => page.locator(`${tid('chat-row')}[data-chat-id="${id}"]`)
const agentRow = (page) => page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`)

async function expandAgent(page) {
  const toggle = agentRow(page).locator('xpath=..').locator(tid('agent-toggle'))
  await toggle.waitFor({ timeout: T })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await waitFor(async () => (await toggle.getAttribute('aria-expanded')) === 'true', T, 'the agent to expand')
}

// Fills the dialog, creates the invite and returns the one-time link from its field.
async function createInvite(page) {
  const dialog = page.locator(tid('invite-dialog'))
  await dialog.waitFor({ timeout: T })
  await page.locator(tid('invite-name')).fill('Guest')
  await page.locator(tid('invite-create')).click()
  const url = page.locator(tid('invite-url'))
  await url.waitFor({ timeout: T })
  const link = await url.inputValue()
  await page.locator(tid('invite-cancel')).click()
  await dialog.waitFor({ state: 'detached', timeout: T })
  return link
}

async function openAsGuest(link) {
  const page = await guestCtx.newPage()
  page.on('console', (m) => m.type() === 'error' && guestErrors.push(`console: ${m.text()}`))
  page.on('pageerror', (e) => guestErrors.push(`pageerror: ${e.message}`))
  await page.goto(link)
  return page
}

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const folder = await mk('folder')
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Invites e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  h = await start({ mode: 'vps', fake: true, dataDir, agentsDir })
  const page = h.page
  await agentRow(page).waitFor({ timeout: 30_000 })
  // The guest context has no owner cookie: a visitor with nothing but the link.
  guestCtx = await h.browser.newContext()

  // 1. chat invite
  const A = (await rpc(page, 'chats:create', AGENT, folder)).id
  await rpc(page, 'chats:rename', A, 'Shared plan')
  await page.reload()
  await expandAgent(page)
  await chatRow(page, A).waitFor({ timeout: T })
  await chatRow(page, A).click({ button: 'right' })
  await page.locator(tid('chat-menu-invite')).click()
  const chatLink = await createInvite(page)
  assert(/\/invite\/[^/\s]+$/.test(chatLink), `the invite link is not /invite/<token>: ${chatLink.replace(/[^/]+$/, '<token>')}`)
  ok('Invite… on a chat row makes a one-time link')

  const guest = await openAsGuest(chatLink)
  await guest.waitForURL(`${h.origin}/guest`, { timeout: T })
  await guest.locator(tid('guest-sub')).waitFor({ timeout: T })
  assert((await guest.locator(tid('guest-sub')).textContent()).includes('Guest'), 'the guest page does not name the guest')
  assert((await guest.locator(tid('guest-new-chat')).count()) === 0, 'a chat invite shows New chat')
  await guest.locator(tid('guest-input')).fill('hello')
  await guest.locator(tid('guest-send')).click()
  const reply = guest.locator(tid('agent-message')).filter({ hasText: 'pong' })
  await reply.waitFor({ timeout: 30_000 })
  const mine = guest.locator(tid('guest-user-message')).filter({ hasText: 'hello' })
  await mine.waitFor({ timeout: T })
  assert(/\bmine\b/.test((await mine.getAttribute('class')) ?? ''), "the guest's own message is not marked as its own")
  assert((await mine.locator('.guest-author').count()) === 0, "the guest's own message carries an author line")
  ok('the guest sees the chat, sends hello, gets the reply, and its own message is its own')

  const items = await itemsOf(A)
  const sent = items.find((i) => i.type === 'user' && i.text === 'hello')
  assert(sent?.guest?.name === 'Guest', `the stored message has no guest name: ${JSON.stringify(sent)}`)
  await chatRow(page, A).click()
  const badge = page.locator(tid('guest-from')).filter({ hasText: 'Guest (guest)' })
  await badge.first().waitFor({ timeout: T })
  await page.locator(tid('shared-chip')).waitFor({ timeout: T })
  assert((await page.locator(tid('shared-chip')).textContent()).includes('Shared with Guest'), 'the header chip does not name the guest')
  ok('the owner sees the message badged "Guest (guest)" and the Shared chip')

  // 2. the guest has no way into the owner's app
  const away = await guestCtx.newPage()
  await away.goto(`${h.origin}/`)
  await away.waitForURL(`${h.origin}/login`, { timeout: T })
  assert((await away.locator('#password').count()) === 1, '/ for a guest did not show the sign-in form')
  assert((await away.locator(tid('sidebar-user')).count()) === 0, '/ for a guest showed the app')
  await away.close()
  ok('the guest going to / gets the sign-in page, not the app')

  // 3. revoke from the chip's menu
  await page.locator(tid('shared-chip')).click()
  await page
    .getByRole('menuitem', { name: /Revoke/ })
    .first()
    .click()
  await guest.locator(tid('guest-ended')).waitFor({ timeout: T })
  assert((await guest.locator(tid('guest-ended')).textContent()).trim() === 'This invite has ended.', 'the ended page text differs')
  await guest.close()
  const again = await guestCtx.newPage()
  const res = await again.goto(chatLink)
  assert(res?.status() === 404, `the revoked link answered ${res?.status()}, not 404`)
  assert((await again.locator('body').innerText()).trim() === GONE_TEXT, 'the revoked link text differs')
  await again.close()
  ok('revoking ends the open guest page; the link is then a 404 "expired or was revoked"')

  // 4. agent invite
  await agentRow(page).locator('xpath=..').hover()
  await agentRow(page).locator('xpath=..').locator(tid('agent-menu-button')).click()
  await page.locator(tid('agent-menu-invite')).click()
  const agentLink = await createInvite(page)
  const g2 = await openAsGuest(agentLink)
  await g2.waitForURL(`${h.origin}/guest`, { timeout: T })
  await g2.locator(tid('guest-new-chat')).click()
  await g2.locator(tid('guest-input')).waitFor({ timeout: T })
  await g2.locator(tid('guest-input')).fill('hi from the agent invite')
  await g2.locator(tid('guest-send')).click()
  await g2.locator(tid('agent-message')).filter({ hasText: 'pong' }).waitFor({ timeout: 30_000 })
  // The owner's sidebar gets the new chat by itself: its row is the one that is not A.
  let B = null
  await waitFor(
    async () => {
      const list = await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse)
      B = list.chats.find((c) => c.id !== A && c.agentName === AGENT)?.id ?? null
      return B !== null
    },
    T,
    'the guest-made chat in chats.json'
  )
  assert((await metaOf(B)).invite !== undefined, 'the guest-made chat has no invite mark')
  await chatRow(page, B).waitFor({ timeout: T })
  const sentB = (await itemsOf(B)).find((i) => i.type === 'user' && i.text === 'hi from the agent invite')
  assert(sentB?.guest?.name === 'Guest', `the stored message of the guest-made chat has no guest name: ${JSON.stringify(sentB)}`)
  await chatRow(page, B).click()
  // A's "hello" is gone once B is open, so the badge below cannot be A's.
  await page.getByText('hello', { exact: true }).waitFor({ state: 'detached', timeout: T })
  await page.locator(tid('guest-from')).filter({ hasText: 'Guest (guest)' }).first().waitFor({ timeout: T })
  ok('an agent invite: the guest starts a chat; the owner sees it in the sidebar with the guest badge')

  await g2.close()
  const bad = unexpectedErrors(h.errors, [
    // the revoked guest page's socket and the 404 reloads
    /^console: Failed to load resource: the server responded with a status of (401|404)/,
    /^console: WebSocket connection to .* failed/
  ])
  assert(bad.length === 0, `unexpected owner-side errors: ${JSON.stringify(bad)}`)
  const badGuest = unexpectedErrors(guestErrors, [
    /^console: Failed to load resource: the server responded with a status of (401|403|404)/,
    /^console: WebSocket connection to .* failed/
  ])
  assert(badGuest.length === 0, `unexpected guest-side errors: ${JSON.stringify(badGuest)}`)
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
  if (h) console.error(h.errors.join('\n'))
  if (guestErrors.length) console.error(`guest page errors:\n${guestErrors.join('\n')}`)
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:invites FAILED' : 'e2e:invites passed')
process.exit(failed ? 1 : 0)
