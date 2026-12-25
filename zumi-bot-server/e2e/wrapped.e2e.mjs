// End-to-end check of ZumiBot Wrapped (docs/architecture/wrapped.md) in the built server + web UI. No claude turn runs:
// usage records, ratings and a Night Shift are seeded on disk before the server starts. Usage: npm run e2e:wrapped
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 3 min.
//
// DOM hooks relied on (data-testid): agent-row, palette-input, palette-item (+ data-key), usage-page, usage-wrapped,
//   wrapped, wrapped-year, wrapped-week, wrapped-next, wrapped-prev, wrapped-hours, wrapped-personality, wrapped-card,
//   wrapped-spend, wrapped-download, wrapped-close, palette.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-wrapped-coder'
const PREFIX = 'zumibot-e2e-wrapped-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 15_000
const SECRET_REPLY = 'the-private-reply-text'

let h = null
const made = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const mk = async (what) => {
  const d = await mkdtemp(join(tmpdir(), `${PREFIX}${what}-`))
  made.push(d)
  return d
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

/** This year's usage: ten 30-minute runs of the agent, some at night, all earlier today or this year. */
async function seed(dataDir) {
  const now = Date.now()
  const yearStart = new Date(new Date().getFullYear(), 0, 1).getTime()
  const span = Math.max(1, now - yearStart - 3_600_000)
  const lines = []
  for (let i = 0; i < 10; i++) {
    const end = yearStart + Math.floor((span * (i + 1)) / 11)
    lines.push({
      kind: 'cost',
      id: `r${i}`,
      chatId: `chat-${i % 3}`,
      agent: AGENT,
      at: end,
      sessionId: null,
      window: [end - 30 * 60_000, end],
      models: { 'claude-sonnet-5-5': { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, costUsd: 1.25 } },
      v: 2
    })
    lines.push({ kind: 'msg', id: `m${i}`, chatId: `chat-${i % 3}`, at: end - 31 * 60_000 })
  }
  await writeFile(join(dataDir, 'usage-records.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 })
  const rating = (i, r) => ({
    chatId: 'chat-0',
    itemId: `a${i}`,
    agent: AGENT,
    rating: r,
    reply: `${SECRET_REPLY} ${i}`,
    createdAt: now - 1000,
    updatedAt: now - 1000,
    ratedAt: now - 1000
  })
  await writeFile(
    join(dataDir, 'ratings.json'),
    JSON.stringify({ v: 1, ratings: [rating(1, 'up'), rating(2, 'up'), rating(3, 'up'), rating(4, 'up')] }),
    {
      mode: 0o600
    }
  )
  const shiftStart = now - 10 * 3_600_000
  await writeFile(
    join(dataDir, 'night-shift.json'),
    JSON.stringify({
      v: 1,
      settings: {},
      shifts: [
        {
          id: 's1',
          startedAt: shiftStart,
          endsAt: shiftStart + 6 * 3_600_000,
          endedAt: shiftStart + 5 * 3_600_000,
          budgetUsd: 20,
          limitUsd: 20,
          cards: [
            {
              todoId: 't1',
              startedAt: shiftStart,
              chatIds: [],
              attempts: false,
              ciSends: 0,
              nudged: false,
              messageIds: [],
              pr: { state: 'opened' }
            }
          ],
          capHitAt: null,
          reportAt: null,
          summary: null,
          costUsd: 3
        }
      ]
    }),
    { mode: 0o600 }
  )
}

async function main() {
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Wrapped e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  await seed(dataDir)
  h = await start({ fake: true, dataDir, agentsDir })
  const page = h.page
  await page.locator(tid('agent-row')).first().waitFor({ timeout: 30_000 })

  // 1. Ctrl+K finds it; the year opens with the seeded hours
  await page.keyboard.press('Control+k')
  await page.locator(tid('palette-input')).fill('wrapped')
  await page.locator(`${tid('palette-item')}[data-key="view:wrapped"]`).waitFor({ timeout: T })
  await page.keyboard.press('Enter')
  const story = page.locator(tid('wrapped'))
  await story.waitFor({ timeout: T })
  await page.locator(tid('wrapped-year')).click()
  await page.locator(tid('wrapped-next')).waitFor({ timeout: T })
  ok('Ctrl+K "wrapped" opens the story')

  await page.locator(tid('wrapped-next')).click()
  const hours = await page.locator(tid('wrapped-hours')).innerText({ timeout: T })
  assert(hours === '5 h', `the totals slide shows 5 h, got ${hours}`)
  ok('the totals slide adds up ten 30-minute runs to 5 h')

  // 2. arrow keys walk to the personality and the share card; the reply text stays off the card
  for (let i = 0; i < 12; i++) {
    if ((await page.locator(tid('wrapped-card')).count()) > 0) break
    if ((await page.locator(tid('wrapped-personality')).count()) > 0) {
      const p = await page.locator(tid('wrapped-personality')).first().innerText()
      assert(p.includes('The Crowd Pleaser'), `four thumbs up make a Crowd Pleaser, got ${p}`)
    }
    await page.keyboard.press('ArrowRight')
    await sleep(150)
  }
  const card = page.locator(tid('wrapped-card'))
  await card.waitFor({ timeout: T })
  const label = await card.getAttribute('aria-label')
  assert(label && label.includes('5 h agent hours') && !label.includes('spent'), `the card's words: ${label}`)
  assert(!label.includes(SECRET_REPLY), 'a reply excerpt reached the share card')
  await page.locator(tid('wrapped-spend')).check()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="wrapped-card"]')?.getAttribute('aria-label')?.includes('$12.50 spent'),
    null,
    {
      timeout: T
    }
  )
  ok('the share card shows hours, adds $12.50 spent only when asked, and never a reply')

  const size = await card.evaluate((c) => [c.width, c.height])
  assert(size[0] === 1080 && size[1] === 1350, `the card is 1080×1350, got ${size}`)
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: T }), page.locator(tid('wrapped-download')).click()])
  assert(/^zumibot-wrapped-\d{4}\.png$/.test(download.suggestedFilename()), `download name ${download.suggestedFilename()}`)
  ok('Download image saves a 1080×1350 PNG named for the year')

  // 3. the week is its own report; Esc closes
  await page.locator(tid('wrapped-week')).click()
  await page.locator(`${tid('wrapped')} [aria-pressed="true"]`, { hasText: 'This week' }).waitFor({ timeout: T })
  await page.keyboard.press('Escape')
  await story.waitFor({ state: 'detached', timeout: T })
  ok('switching to the week reloads; Esc closes the story')

  // 4. the Usage page opens it too
  await page.goto(`${h.origin}/settings/usage`)
  await page.locator(tid('usage-wrapped')).click({ timeout: T })
  await story.waitFor({ timeout: T })
  await page.locator(tid('wrapped-year')).click()
  const next = page.locator(tid('wrapped-next'))
  await next.waitFor({ timeout: T })
  while (await next.isEnabled()) await next.click() // the last click disables Next, which would drop focus to the body
  await page.keyboard.press('Control+k')
  await sleep(200)
  assert((await page.locator(tid('palette')).count()) === 0, 'Ctrl+K opened the palette under Wrapped')
  await page.keyboard.press('Escape')
  await story.waitFor({ state: 'detached', timeout: T })
  await sleep(200)
  assert((await page.locator(tid('usage-page')).count()) === 1, 'Esc in Wrapped also closed Settings behind it')
  await page.locator(tid('usage-wrapped')).click()
  await page.locator(tid('wrapped-close')).click()
  await story.waitFor({ state: 'detached', timeout: T })
  ok('Usage › Your Wrapped opens it; Ctrl+K is swallowed; Esc on the last slide closes only Wrapped; Close closes it')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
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
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:wrapped FAILED' : 'e2e:wrapped passed')
process.exit(failed ? 1 : 0)
