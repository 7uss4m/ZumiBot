// End-to-end check, with timings, of a chat whose whole history is loaded (docs/architecture/ui.md, long chats) in the
// built server + web UI against the FAKE claude: no real CLI turn is ever sent. Usage: npm run e2e:long-chat  (builds first)
//
// The seed: 1,200 prompts, each with a tool run and a reply (3,600 items), written to disk before the server starts.
// Times are printed, and checked only against loose limits: a shared machine is slow at times. BENCH=1 checks no limit.
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs made here (plus the harness's own temp root) are deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 4 min.
//
// DOM hooks relied on (data-testid): message-list, search-button, search-input, message-hit (+ data-hit-item), composer-input,
//   user-message, agent-message.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-long-agent'
const TURNS = Number(process.env.TURNS ?? 1200)
const BENCH = process.env.BENCH === '1'
const PROFILE = process.env.PROFILE // optional: a file for a .cpuprofile of the typing
const T = 60_000
const CHAT = 'long-chat'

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
  const from = Date.now() - 20 * 86_400_000
  const items = []
  for (let i = 0; i < TURNS; i++) {
    const ts = from + i * 60_000
    const word = i === 0 ? ' about the zephyrine relay' : i === 600 ? ' about the quokkafied relay' : ''
    items.push({ type: 'user', id: `u${i}`, text: `Question ${i}${word}: what does step ${i} do?`, ts })
    items.push({
      type: 'tool',
      id: `t${i}`,
      name: 'Read',
      input: { file_path: `/tmp/file-${i}.ts` },
      result: `line ${i}`,
      ts: ts + 1000,
      doneTs: ts + 2000,
      agent: AGENT
    })
    items.push({
      type: 'assistant',
      id: `a${i}`,
      text: `Step ${i} reads **one file** and checks \`value${i}\`.\n\n- first it opens the file\n- then it compares the lines\n\nThe result is kept for the next step.`,
      ts: ts + 3000,
      agent: AGENT
    })
  }
  await mkdir(join(dataDir, 'chats'), { recursive: true })
  const meta = { id: CHAT, agentName: AGENT, sessionId: null, cwd, title: 'Long chat', createdAt: from, updatedAt: from, inFlight: false }
  await writeFile(join(dataDir, 'chats.json'), JSON.stringify({ chats: [meta] }))
  await writeFile(join(dataDir, 'chats', `${CHAT}.json`), JSON.stringify(items))
}

const inView = (page, id) =>
  page.waitForFunction(
    (id) => {
      const el = document.querySelector(`[data-item-id="${id}"] .bubble`)
      const list = document.querySelector('[data-testid="message-list"]')
      if (!el || !list) return false
      const r = el.getBoundingClientRect()
      const l = list.getBoundingClientRect()
      return r.top >= l.top - 1 && r.bottom <= l.bottom + 1
    },
    id,
    { timeout: T }
  )

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'zumibot-e2e-long-'))
  made.push(root)
  const dataDir = join(root, 'data')
  const agentsDir = join(root, 'agents')
  await mkdir(agentsDir, { recursive: true })
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Long chat e2e agent.\n---\nYou are a test agent.\n`)
  await seed(dataDir, root)
  h = await start({ fake: true, dataDir, agentsDir })
  const page = h.page
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  // Runs `act`, and says what the page's main thread spent on it (ms).
  const timed = async (name, act) => {
    const a = await metrics()
    const at = Date.now()
    await act()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const wall = Date.now() - at
    const b = await metrics()
    const ms = (k) => Math.round((b[k] - a[k]) * 1000)
    const out = {
      wall,
      script: ms('ScriptDuration'),
      layout: ms('LayoutDuration'),
      style: ms('RecalcStyleDuration'),
      task: ms('TaskDuration')
    }
    console.log(`time ${name}: ${JSON.stringify(out)}`)
    return out
  }
  const limit = (name, got, max) => {
    if (!BENCH) assert(got <= max, `${name} took ${got} ms, over ${max}`)
  }

  await page.goto(`${h.origin}/chat/${CHAT}`)
  await page.locator(tid('user-message')).last().waitFor({ timeout: T })

  const search = async (word, id) => {
    if ((await page.locator(tid('search-input')).count()) === 0) await page.locator(tid('search-button')).click()
    await page.locator(tid('search-input')).fill(word)
    const hit = page.locator(`${tid('message-hit')}[data-hit-item="${id}"]`)
    await hit.waitFor({ timeout: T })
    return hit
  }

  // 1. a far jump loads the whole history and lands on its message
  const first = await search('zephyrine', 'u0')
  await timed('jump to the first message, loading all', async () => {
    await first.click()
    await inView(page, 'u0')
  })
  await sleep(1500)
  await inView(page, 'u0')
  const loaded = await page.evaluate(() => ({
    rows: document.querySelectorAll('[data-testid="user-message"]').length,
    nodes: document.querySelectorAll('*').length
  }))
  console.log(`loaded ${JSON.stringify(loaded)}`)
  ok('a jump to the first message lands on it, with everything loaded')

  const mid = await search('quokkafied', 'u600')
  await timed('jump to the middle, all loaded', async () => {
    await mid.click()
    await inView(page, 'u600')
  })
  await sleep(1500)
  await inView(page, 'u600')
  ok('a jump inside the loaded history lands on its message and stays there')

  // 2. typing
  const box = page.locator(tid('composer-input'))
  await box.click()
  if (PROFILE) await cdp.send('Profiler.enable').then(() => cdp.send('Profiler.start'))
  const typing = await timed('typing 18 characters', async () => {
    await page.keyboard.type('hello long chat ok', { delay: 0 })
    await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]')?.textContent?.includes('hello long chat ok'))
  })
  if (PROFILE) await writeFile(PROFILE, JSON.stringify((await cdp.send('Profiler.stop')).profile))
  limit('typing', typing.script, 4000)
  ok('typing does not wait for the messages')

  // 3. sending, with the fake reply
  const before = await page.locator(tid('agent-message')).count()
  const sent = await timed('sending, until the reply is in', async () => {
    await page.keyboard.press('Enter')
    await page.waitForFunction((n) => document.querySelectorAll('[data-testid="agent-message"]').length > n, before, { timeout: T })
  })
  limit('sending', sent.script, 6000)
  ok('a message goes and its reply lands')

  const errs = unexpectedErrors(h.errors, [])
  assert(errs.length === 0, `unexpected page errors:\n${errs.join('\n')}`)
}

const timer = setTimeout(() => {
  console.error('TIMEOUT')
  void stop().finally(() => process.exit(1))
}, 4 * 60_000)

main()
  .then(
    () => {
      console.log('\nALL LONG CHAT E2E CHECKS PASSED')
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
