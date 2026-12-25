// End-to-end check of the chat outline (docs/architecture/outline.md) in the built server + web UI (local mode).
// The chats are seeded on disk; the one message sent goes to the fake claude.
// Usage: npm run e2e:outline   (builds first)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gets a throwaway data dir and agents dir made here;
//  - only the mkdtemp dirs made here (plus the harness's own temp root) are deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 2 min.
//
// The seed: chat `big` with 1,200 prompts (each with a tool run and a reply, 3,600 items), its 1,150th one of two versions.
// OUTLINE_SHOT (optional): a folder to save screenshots in.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-outline-agent'
const OVERALL_TIMEOUT = 2 * 60_000
const T = 15_000
const SHOT = process.env.OUTLINE_SHOT
const PROMPTS = 1200
const DAY = 86_400_000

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

const promptText = (i) =>
  i === 3 ? 'مرحبا، هل يمكنك مراجعة **هذا** الملف؟' : i === 5 ? '😀 emoji ask' : `Ask number ${i}\n\nhidden-word-${i}. and more`

async function seed(dataDir, cwd) {
  const now = Date.now()
  const at = (i) => now - Math.floor(((PROMPTS - i) * 3 * DAY) / PROMPTS) - 60_000
  const user = (i, extra = {}) => ({ type: 'user', id: `u${i}`, text: promptText(i), ts: at(i), ...extra })
  const turn = (i) => [
    { type: 'tool', id: `t${i}`, name: 'Read', input: { file_path: '/x' }, result: 'ok', isError: false, blocked: false, ts: at(i) },
    { type: 'assistant', id: `a${i}`, text: `Reply ${i}. ${'Some words of the answer. '.repeat(20)}`, ts: at(i), agent: AGENT }
  ]
  const items = []
  for (let i = 1; i <= PROMPTS; i++) {
    items.push(user(i, i === 1150 ? { versions: { root: 'old', index: 1, count: 2 } } : {}), ...turn(i))
  }
  // Not the user's: a Run result and a routine's message.
  items.splice(30, 0, { ...user(9001), text: 'RUN RESULT', run: { processId: 'p' } }, { ...user(9002), text: 'ROUTINE', auto: true })
  const meta = (id, title) => ({
    id,
    agentName: AGENT,
    sessionId: null,
    cwd,
    title,
    createdAt: now,
    updatedAt: now,
    inFlight: false
  })
  await mkdir(join(dataDir, 'chats'), { recursive: true })
  await writeFile(join(dataDir, 'chats.json'), JSON.stringify({ chats: [meta('big', 'A long chat'), meta('small', 'A short chat')] }))
  await writeFile(join(dataDir, 'chats', 'big.json'), JSON.stringify(items))
  await writeFile(
    join(dataDir, 'chats', 'big.versions.json'),
    JSON.stringify({
      old: { current: 1, list: [{ user: { ...user(1150), id: 'old', text: 'The other version' }, tail: [turn(1150)[1]] }, null] }
    })
  )
  await writeFile(
    join(dataDir, 'chats', 'small.json'),
    JSON.stringify([
      {
        type: 'user',
        id: 's1',
        text: '',
        ts: now,
        attachments: [{ id: 'f', name: 'notes.txt', mime: 'text/plain', size: 1, kind: 'file' }]
      }
    ])
  )
}

const activeId = (page) => page.evaluate(() => document.querySelector('.outline-row[aria-current]')?.getAttribute('data-row-id') ?? null)
const waitActive = (page, id) =>
  page.waitForFunction((want) => document.querySelector('.outline-row[aria-current]')?.getAttribute('data-row-id') === want, id, {
    timeout: T
  })
const rowOf = (page, id) => page.locator(`[data-row-id="${id}"]`)
// Where a message sits in the list, from the list's top.
const place = (page, id) =>
  page.evaluate((i) => {
    const el = document.querySelector(`.user-msg[data-item-id="${i}"]`)
    return el ? el.getBoundingClientRect().top - document.querySelector('[data-testid="message-list"]').getBoundingClientRect().top : null
  }, id)
const rowSeen = (page, id) =>
  page.evaluate((i) => {
    const r = document.querySelector(`[data-row-id="${i}"]`).getBoundingClientRect()
    const b = document.querySelector('[data-testid="outline-list"]').getBoundingClientRect()
    return r.top >= b.top && r.bottom <= b.bottom
  }, id)
const shot = (page, name) => (SHOT ? page.screenshot({ path: join(SHOT, `${name}.png`) }) : undefined)

async function openOutline(page) {
  await page.locator(tid('side-panel-toggle')).click()
  await page.locator(tid('side-outline-count')).waitFor({ timeout: T })
  const count = await page.locator(tid('side-outline-count')).textContent()
  await page.locator(tid('side-open-outline')).click()
  await page.locator(tid('outline-row')).first().waitFor({ timeout: T })
  return count
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'zumibot-e2e-outline-'))
  made.push(root)
  const dataDir = join(root, 'data')
  const agentsDir = join(root, 'agents')
  await mkdir(agentsDir, { recursive: true })
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Outline e2e agent.\n---\nYou are a test agent.\n`)
  await seed(dataDir, root)
  h = await start({ mode: 'local', fake: true, dataDir, agentsDir })
  const page = h.page
  const calls = []
  page.on('websocket', (ws) =>
    ws.on('framesent', (f) => {
      try {
        const m = JSON.parse(String(f.payload))
        if (m.method) calls.push(m)
      } catch {
        /* not a call */
      }
    })
  )
  const count = (method) => calls.filter((c) => c.method === method).length

  // 1. the count, every row, the place now
  await page.goto(`${h.origin}/chat/big`)
  await page.locator(tid('user-message')).first().waitFor({ timeout: 30_000 })
  assert((await openOutline(page)) === String(PROMPTS), 'the menu counts every message sent')
  assert((await page.locator(tid('outline-row')).count()) === PROMPTS, 'one row per message, unloaded ones included')
  assert(count('chats:outline') === 1, 'one request for the count and the list')
  await waitActive(page, `u${PROMPTS}`)
  assert(await rowSeen(page, `u${PROMPTS}`), 'opens where I am')
  const texts = await page.locator('.outline-text').allTextContents()
  assert(!texts.some((t) => /RUN RESULT|ROUTINE/.test(t)), 'hidden and automatic messages are left out')
  assert(texts[2] === 'مرحبا، هل يمكنك مراجعة هذا الملف؟', `Markdown stripped (got ${texts[2]})`)
  assert((await page.locator('.outline-day').count()) >= 3, 'day headings')
  await shot(page, 'outline-open')
  ok('the outline lists all 1,200 messages and opens on the current one')

  // 2. the first message: at once, near the top, no drift after
  const t1 = Date.now()
  await rowOf(page, 'u1').click()
  await page.locator('.user-msg[data-item-id="u1"]').waitFor({ timeout: 60_000 })
  await waitActive(page, 'u1')
  const took = Date.now() - t1
  await sleep(100)
  const before = await place(page, 'u1')
  assert(before >= 0 && before < 120, `u1 is near the top (${before})`)
  await sleep(1500)
  assert(Math.abs((await place(page, 'u1')) - before) < 2, 'the page does not drift')
  assert((await activeId(page)) === 'u1', 'and stays the current row')
  assert((await page.locator('.tool-run.open, [data-testid="tool-run"][open]').count()) === 0, 'no tool runs opened')
  await shot(page, 'outline-first')
  ok(`the first message in one click: ${took} ms, ${count('chats:items')} item requests`)

  // 3. scrolling: the row follows, stays visible, and few layouts are read
  const measured = await page.evaluate(async () => {
    const list = document.querySelector('[data-testid="message-list"]')
    const real = Element.prototype.getBoundingClientRect
    let reads = 0
    Element.prototype.getBoundingClientRect = function () {
      reads++
      return real.call(this)
    }
    const frames = []
    let last = performance.now()
    for (let i = 0; i < 60; i++) {
      list.scrollTop += 400
      await new Promise((r) => requestAnimationFrame(r))
      const now = performance.now()
      frames.push(now - last)
      last = now
    }
    Element.prototype.getBoundingClientRect = real
    frames.sort((a, b) => a - b)
    return { perFrame: reads / 60, median: frames[30], p95: frames[56] }
  })
  await sleep(200)
  const now3 = await activeId(page)
  assert(now3 !== 'u1' && (await rowSeen(page, now3)), `the row follows and stays visible (${now3})`)
  const truth = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="message-list"]').getBoundingClientRect()
    return [...document.querySelectorAll('.user-msg[data-item-id]')]
      .filter((e) => e.getBoundingClientRect().top <= box.top + box.height / 3)
      .at(-1).dataset.itemId
  })
  assert(truth === now3, `the current row is the prompt on screen (${truth}, ${now3})`)
  assert(measured.perFrame < 40, `few layout reads a frame (${measured.perFrame})`)
  ok(
    `scrolling: ${measured.perFrame.toFixed(1)} layout reads a frame, median ${measured.median.toFixed(1)} ms, p95 ${measured.p95.toFixed(1)} ms`
  )

  // 4. the filter reads the full text
  const filter = page.locator(tid('outline-filter'))
  await filter.fill('HIDDEN-word-77.')
  await page.waitForFunction(() => document.querySelectorAll('.outline-row').length === 1, null, { timeout: T })
  assert((await rowOf(page, 'u77').count()) === 1, 'matches words the row does not show')
  await filter.fill('zzz nothing')
  await page.locator(tid('outline-empty')).waitFor({ timeout: T })
  await filter.press('Escape')
  await page.waitForFunction((n) => document.querySelectorAll('.outline-row').length === n, PROMPTS, { timeout: T })
  assert(await page.locator(tid('outline-panel')).isVisible(), 'Esc clears the filter first')
  ok('the filter matches the full message text')

  // 5. keyboard only
  await filter.press('ArrowDown')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert((await page.evaluate(() => document.activeElement?.getAttribute('data-row-id'))) === 'u3', 'arrows and Home move')
  assert((await page.locator('.outline-row[tabindex="0"]').count()) === 1, 'one Tab stop')
  await page.keyboard.press('Enter')
  await waitActive(page, 'u3')
  assert(
    (await rowOf(page, 'u3')
      .locator('.outline-text')
      .evaluate((e) => getComputedStyle(e).direction)) === 'rtl',
    'Arabic reads right to left'
  )
  ok('the keyboard moves and jumps')

  // 6. a new message shows by itself, with no request
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await waitActive(page, `u${PROMPTS}`)
  const asked = count('chats:outline')
  await page.evaluate(() => {
    const list = document.querySelector('[data-testid="message-list"]')
    list.scrollTop = list.scrollHeight
  })
  await page.locator(tid('composer-input')).click()
  await page.keyboard.type('Brand new question')
  await page.keyboard.press('Enter')
  await shot(page, 'outline-sent')
  await page.locator('.outline-text', { hasText: 'Brand new question' }).waitFor({ timeout: T })
  await page.waitForFunction(() => /Brand new/.test(document.querySelector('.outline-row[aria-current]')?.textContent ?? ''), null, {
    timeout: T
  })
  await sleep(1500)
  assert(count('chats:outline') === asked, 'a sent message and its reply ask for no outline')
  ok('a sent message shows at once, with no request')

  // 7. another tab switches a version: this one, holding only the newest items, follows
  const other = await h.context.newPage()
  await other.goto(`${h.origin}/chat/big`)
  await openOutline(other)
  await page.evaluate(() => 0)
  await other.locator(tid('user-message')).first().waitFor({ timeout: T })
  await rowOf(page, 'u1150').click()
  await waitActive(page, 'u1150')
  const older = page.locator('.user-msg[data-item-id="u1150"]').getByRole('button', { name: /previous|older|earlier/i })
  await older.first().click()
  for (const p of [page, other]) {
    await p.waitForFunction(() => document.querySelectorAll('.outline-row').length === 1150, null, { timeout: T })
    assert((await p.locator('.outline-text').last().textContent()) === 'The other version', 'the shown version is the last row')
  }
  await other.close()
  ok('after a version switch the outline matches the branch on screen, in both tabs')

  // 8. another chat: its own rows, a file's name for a message with no text
  // In the page, as Back does: a reload would start with an empty outline anyway.
  await page.evaluate(() => {
    history.pushState(null, '', '/chat/small')
    dispatchEvent(new PopStateEvent('popstate', { state: null }))
  })
  await page.waitForFunction(() => document.querySelectorAll('.outline-row').length === 1, null, { timeout: T })
  assert((await page.locator('.outline-text').textContent()) === 'notes.txt', 'the file names the row')
  ok('another chat shows its own outline')

  // 9. dark, then a phone: the panel closes after the jump, on the message
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(`${h.origin}/chat/big`)
  await page.locator(tid('user-message')).first().waitFor({ timeout: T })
  await openOutline(page)
  await sleep(300)
  await shot(page, 'outline-dark')
  await page.setViewportSize({ width: 390, height: 780 })
  await page.goto(`${h.origin}/chat/big`)
  await page.locator(tid('user-message')).first().waitFor({ timeout: T })
  await openOutline(page)
  await sleep(300)
  await shot(page, 'outline-phone')
  await rowOf(page, 'u2').click()
  await page.locator(tid('outline-panel')).waitFor({ state: 'detached', timeout: T })
  await page.locator('.user-msg[data-item-id="u2"]').waitFor({ timeout: T })
  await sleep(300)
  const at2 = await place(page, 'u2')
  assert(at2 >= 0 && at2 < 200, `the message shows (${at2})`)
  await shot(page, 'outline-phone-after')
  ok('on a phone the panel closes on the message')

  // 10. a message gone by the click: said, and the list is read again
  const ghostPage = await h.context.newPage()
  let ghost = true
  await ghostPage.routeWebSocket(/\/ws/, (ws) => {
    const server = ws.connectToServer()
    let outlineId = null
    ws.onMessage((m) => {
      const c = JSON.parse(String(m))
      if (c.method === 'chats:outline') outlineId = c.id
      server.send(m)
    })
    server.onMessage((m) => {
      const r = JSON.parse(String(m))
      if (ghost && outlineId !== null && r.id === outlineId) {
        ghost = false
        r.value = [{ id: 'ghost', at: 0, ts: Date.now() - 9 * DAY, text: 'A ghost' }, ...r.value]
        return ws.send(JSON.stringify(r))
      }
      ws.send(m)
    })
  })
  await ghostPage.goto(`${h.origin}/chat/big`)
  await ghostPage.locator(tid('user-message')).first().waitFor({ timeout: T })
  await openOutline(ghostPage)
  await rowOf(ghostPage, 'ghost').click()
  await ghostPage.locator(tid('outline-note')).waitFor({ timeout: T })
  assert((await rowOf(ghostPage, 'ghost').count()) === 0, 'the list was refreshed')
  await shot(ghostPage, 'outline-gone')
  await ghostPage.close()
  ok('a deleted message says so and leaves the list')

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
      console.log('\nALL OUTLINE E2E CHECKS PASSED')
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
