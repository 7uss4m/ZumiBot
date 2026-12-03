// End-to-end check of /remind in the built server + web UI (local mode) against the FAKE claude (fake-claude.mjs): no real
// CLI call is ever made, so no login or quota is used (and a reminder never reaches an agent). Usage: npm run e2e:reminders
// (builds first). It sets `/remind in 1m e2e` on the new-chat screen (target none: no chat is started), waits for the
// reminder to fire, sees it in Inbox > Waiting, clicks Done and sees it gone. Then it seeds a chat (one fake-claude
// reply), opens "Remind me about this" on the reply, picks the 20-minute preset and sees the chip under the message.
//
// ZUMIBOT_TEST_WAIT_SCALE does not apply here: it divides a workflow Wait's minutes only (see e2e.md), so the reminder's
// minute is a real one and the suite takes about 70 s. A reminder's own timer is at most 60 s per tick.
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 3 min.
//
// DOM hooks relied on (data-testid): composer-input, remind-preview (+ data-state), rail-inbox, rail-inbox-count,
//   inbox-page, inbox-chip-reminders, inbox-reminders, reminder-row, reminder-text, inbox-reminder, reminder-done,
//   reminder-new, reminder-snooze, agent-turn, remind-button, remind-preset-20m, message-reminder.
// Stored state read: <dataDir>/reminders.json, <dataDir>/chats.json.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-reminders-agent'
const PREFIX = 'zumibot-e2e-reminders-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 15_000
const FIRE_WITHIN = 100_000 // a minute, plus up to one tick and the browser's refetch
const TEXT = 'e2e'

let h = null
const made = [] // every mkdtemp dir made here
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(200)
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

// The dirs made outside the harness root: the harness removes only its own root, so every exit path calls this.
const cleanup = async () => {
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}

const stored = () => readFile(join(h.dataDir, 'reminders.json'), 'utf8').then((s) => JSON.parse(s).items)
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
const chatCount = async () => (await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse, () => ({ chats: [] }))).chats.length

async function main() {
  const dataDir = await mkdtemp(join(tmpdir(), `${PREFIX}data-`))
  const agentsDir = await mkdtemp(join(tmpdir(), `${PREFIX}agents-`))
  const folder = await mkdtemp(join(tmpdir(), `${PREFIX}folder-`))
  made.push(dataDir, agentsDir, folder)
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Reminders e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  h = await start({ mode: 'local', fake: true, dataDir, agentsDir })
  dropHarnessHandlers()
  const page = h.page
  const box = page.locator(tid('composer-input'))
  await box.waitFor({ timeout: 30_000 })

  // 1: a bad time is refused with the parse error as the preview, and sets nothing.
  await box.click()
  await page.keyboard.type('/remind blah')
  const preview = page.locator(tid('remind-preview'))
  await preview.waitFor({ timeout: T })
  assert((await preview.getAttribute('data-state')) === 'error', 'a /remind with no time did not read as an error')
  await page.keyboard.press('Enter')
  await sleep(500)
  assert((await stored().catch(() => [])).length === 0, 'a bad /remind stored a reminder')
  await box.press('Control+A')
  await box.press('Backspace')
  ok('1 a /remind with no time shows the error and stores nothing')

  // 2: /remind in 1m on the new-chat screen: a reminder with no target, and no chat started.
  await page.keyboard.type(`/remind in 1m ${TEXT}`)
  await waitFor(async () => (await preview.getAttribute('data-state').catch(() => null)) === 'ok', T, 'the preview to read ok')
  await page.keyboard.press('Enter')
  await waitFor(async () => (await stored().catch(() => [])).length === 1, T, 'the reminder to be stored')
  const [r] = await stored()
  assert(r.text === TEXT && r.target.kind === 'none' && r.firedAt === null && r.done === null, `stored ${JSON.stringify(r)}`)
  assert(r.at - r.createdAt >= 59_000 && r.at - r.createdAt <= 61_000, `the reminder is due in ${r.at - r.createdAt} ms, not a minute`)
  assert((await chatCount()) === 0, 'a /remind started a chat')
  assert((await box.textContent()).trim() === '', 'the box was not emptied')
  ok('2 /remind in 1m on the new-chat screen stores one reminder with no target, starts no chat, and empties the box')

  // 3: it fires, once, and waits in Inbox > Waiting.
  await waitFor(async () => (await stored())[0].firedAt !== null, FIRE_WITHIN, 'the reminder to fire')
  const fired = (await stored())[0]
  assert(fired.late === false && fired.done === null, `fired as ${JSON.stringify(fired)}`)
  await page.click(tid('rail-inbox'))
  await page.locator(tid('inbox-page')).waitFor({ timeout: T })
  const row = page.locator(tid('inbox-reminder'))
  await row.waitFor({ timeout: T })
  assert((await row.locator(tid('reminder-text')).textContent())?.trim() === TEXT, 'the Waiting entry does not read the reminder text')
  assert((await page.locator(tid('rail-inbox-count')).textContent({ timeout: T }))?.trim() === '1', 'the rail badge does not read 1')
  ok('3 the reminder fires after a minute, is not late, and shows in Inbox > Waiting with the badge at 1')

  // 4: Done closes it.
  await row.locator(tid('reminder-done')).click()
  await row.waitFor({ state: 'detached', timeout: T })
  await waitFor(async () => (await stored())[0].done?.how === 'done', T, 'the reminder to be stored as done')
  assert((await page.locator(tid('rail-inbox-count')).count()) === 0, 'the badge stayed after Done')
  ok('4 Done closes it: the entry and the badge leave and it is stored as done')

  // 5: Remind me about this, on a seeded chat's reply (the fake claude's "pong"): the 20-minute preset stores a chat-target
  // reminder with the message's text and the chip shows under it. The wait is short: nothing here waits for it to fire.
  const chatId = (await rpc(page, 'chats:create', AGENT, folder)).id
  await rpc(page, 'chats:send', chatId, 'hello')
  await page.goto(`${h.origin}/chat/${chatId}`)
  const turn = page.locator(tid('agent-turn')).filter({ hasText: 'pong' }).first()
  await turn.waitFor({ timeout: 30_000 })
  await turn.hover()
  await turn.locator(tid('remind-button')).click()
  await page.locator(tid('remind-preset-20m')).click()
  await page.locator(tid('message-reminder')).waitFor({ timeout: T })
  await waitFor(async () => (await stored()).some((x) => x.target.kind === 'chat'), T, 'the message reminder to be stored')
  const msg = (await stored()).find((x) => x.target.kind === 'chat')
  assert(msg.via === 'message' && msg.target.chatId === chatId && msg.target.itemId, `stored ${JSON.stringify(msg)}`)
  assert(msg.text.length > 0 && msg.done === null && msg.firedAt === null, `the message reminder is ${JSON.stringify(msg)}`)
  assert(msg.at - msg.createdAt >= 19 * 60_000 && msg.at - msg.createdAt <= 21 * 60_000, `due in ${msg.at - msg.createdAt} ms, not 20 min`)
  ok('5 Remind me about this on a reply: the 20 min preset stores a chat reminder with its item id and the chip shows under the message')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected errors: ${bad.join(' | ')}`)
  ok('no console or server errors')
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stop()
    .then(cleanup)
    .finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

// Ctrl-C or a kill: the harness's own handler stops the server and exits without our dirs, so it is replaced by this one
// once start() has installed it (dropHarnessHandlers).
const onInterrupt = () =>
  void stop()
    .then(cleanup)
    .finally(() => process.exit(130))
const signals = ['SIGINT', 'SIGTERM']
const mine = Object.fromEntries(signals.map((sig) => [sig, process.listeners(sig)]))
const dropHarnessHandlers = () => {
  for (const sig of signals) for (const l of process.listeners(sig)) if (!mine[sig].includes(l)) process.off(sig, l)
}
for (const sig of signals) process.once(sig, onInterrupt)
for (const sig of signals) mine[sig] = process.listeners(sig)

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await stop()
  await cleanup()
}
console.log(failed ? 'e2e:reminders FAILED' : 'e2e:reminders passed')
process.exit(failed ? 1 : 0)
