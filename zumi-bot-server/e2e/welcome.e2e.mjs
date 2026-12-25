// End-to-end check of the Welcome back card (docs/architecture/welcome-back.md) in the built server + web UI against the
// FAKE claude: no real CLI turn is sent. Usage: npm run e2e:welcome   (builds first)
//
// Hard rules: the harness gives the server a throwaway HOME, agents dir and data dir; only the mkdtemp dirs made here
// are deleted, in `finally`; the server and Chrome are stopped in `finally`; overall timeout 3 min.
// The time away is made by writing welcome-back.json's lastActiveAt 4 h back while the server is down, then restarting it.
//
// DOM hooks relied on (data-testid): agent-row (+ data-agent-name), welcome-card, welcome-shipped, welcome-cost,
//   welcome-dismiss, welcome-pill, settings-open, welcome-back-switch.
// Stored state read: <dataDir>/welcome-back.json, <dataDir>/settings.json.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const BASIC = fileURLToPath(new URL('../backend/tests/fixtures/stream/basic.jsonl', import.meta.url))
const AGENT = 'e2e-welcome-agent'
const PREFIX = 'zumibot-e2e-welcome-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 15_000

let h = null
const made = [] // every mkdtemp dir made here
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const metaOf = async (chatId) => (await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats.find((c) => c.id === chatId)
const itemsOf = async (id) => readFile(join(h.dataDir, 'chats', `${id}.json`), 'utf8').then(JSON.parse, () => [])
const archived = (m) => m.archivedAt !== undefined && m.archivedAt > (m.unarchivedAt ?? 0)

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

// The next turn of the fake claude replies with `word` instead of "pong".
const replyWith = async (word) => writeFile(h.script, (await readFile(BASIC, 'utf8')).replaceAll('pong', word))

async function waitReply(chatId, word) {
  await waitFor(
    async () => {
      const m = await metaOf(chatId)
      return m && !m.inFlight && (await itemsOf(chatId)).some((i) => i.type === 'assistant' && i.text.includes(word))
    },
    30_000,
    `the reply "${word}" in ${chatId}`
  )
}

const welcomeFile = () => readFile(join(h.dataDir, 'welcome-back.json'), 'utf8').then(JSON.parse, () => null)

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const folder = await mk('folder')
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Welcome e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  h = await start({ fake: true, dataDir, agentsDir })
  let page = h.page
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  await waitFor(async () => typeof (await welcomeFile())?.lastActiveAt === 'number', T, 'the page load to stamp lastActiveAt')
  assert((await page.locator(tid('welcome-card')).count()) === 0, 'a card showed on the very first visit')
  ok('the first visit stamps use and shows no card')

  // 1. a turn while "away": the stamp is moved 4 h back with the server down, so the gap covers the reply
  const A = (await rpc(page, 'chats:create', AGENT, folder)).id
  await replyWith('welcome-reply')
  await rpc(page, 'chats:send', A, 'hello')
  await waitReply(A, 'welcome-reply')
  await rpc(page, 'chats:rename', A, 'Shipped thing')
  await page.close()
  await stopServerAndBackdate()
  page = await h.newPage()
  await page.goto(h.origin)
  const card = page.locator(tid('welcome-card'))
  await card.waitFor({ timeout: T })
  const shipped = page.locator(tid('welcome-shipped'))
  assert((await shipped.innerText()).includes('Shipped thing'), `Shipped lacks the chat: ${await shipped.innerText()}`)
  await page.locator(tid('welcome-cost')).waitFor({ timeout: T })
  assert(/away 4 hours/.test(await card.innerText()), `the away line: ${await card.innerText()}`)
  if (process.env.WELCOME_SHOT) await page.screenshot({ path: process.env.WELCOME_SHOT })
  ok('after 4 h away a page load shows the card with the chat under Shipped and the cost')

  // 2. a line opens its chat and folds the card into the pill; the pill opens it again
  await shipped.locator('button', { hasText: 'Shipped thing' }).click()
  await page.locator(tid('welcome-pill')).waitFor({ timeout: T })
  await waitFor(async () => decodeURIComponent(new URL(page.url()).pathname).includes(A), T, 'the chat to open')
  assert((await card.count()) === 0, 'the card still shows after opening a line')
  await page.locator(tid('welcome-pill')).locator('button').first().click()
  await card.waitFor({ timeout: T })
  ok('a line opens its chat and folds the card into a pill; the pill opens it again')

  // 3. Esc folds it too
  await page.keyboard.press('Escape')
  await page.locator(tid('welcome-pill')).waitFor({ timeout: T })

  // 4. Dismiss drops it everywhere and in the file
  await page.locator(tid('welcome-pill')).locator('button').first().click()
  await page.locator(tid('welcome-dismiss')).click()
  await waitFor(async () => (await card.count()) === 0 && (await page.locator(tid('welcome-pill')).count()) === 0, T, 'the card to go')
  await waitFor(async () => (await welcomeFile())?.digest === null, T, 'the file to drop the card')
  ok('Dismiss drops the card and the pill, and the file holds none')

  // 5. the switch in Settings › General turns it off
  await page.locator(tid('settings-open')).click()
  const sw = page.locator(tid('welcome-back-switch'))
  await sw.waitFor({ timeout: T })
  await waitFor(async () => !(await sw.isDisabled()), T, 'the switch to load')
  assert(await sw.isChecked(), 'the switch is not on by default')
  await sw.click()
  await waitFor(
    async () => JSON.parse(await readFile(join(h.dataDir, 'settings.json'), 'utf8')).welcomeBack === false,
    T,
    'settings.json to hold welcomeBack false'
  )
  await page.close()
  await stopServerAndBackdate()
  page = await h.newPage()
  await page.goto(h.origin)
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  await sleep(2_000)
  assert((await page.locator(tid('welcome-card')).count()) === 0, 'a card showed with the switch off')
  ok('with the switch off, 4 h away makes no card')

  const bad = unexpectedErrors(h.errors, [/WebSocket|ERR_CONNECTION_REFUSED|socket/i])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors')
}

// Moves the last-use stamp 4 h back and restarts the server, which reads the file at start. Every page is closed first,
// so nothing pings the old server, which writes the file only on a ping.
async function stopServerAndBackdate() {
  const file = join(h.dataDir, 'welcome-back.json')
  const state = (await welcomeFile()) ?? {}
  await writeFile(file, JSON.stringify({ ...state, lastActiveAt: Date.now() - 4 * 3_600_000 - 60_000, digest: null }))
  await h.restartServer()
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
console.log(failed ? 'e2e:welcome FAILED' : 'e2e:welcome passed')
process.exit(failed ? 1 : 0)
