// End-to-end check of an agent watch's quiet run (docs/architecture/routines.md, "Quiet runs and watches") in the built
// server + web UI (local mode) against the FAKE watch claude (backend/tests/fixtures/fake-watch-claude.mjs): no real CLI call
// is ever made, so no login or quota is used. Usage: npm run e2e:watches (builds the server first).
// It seeds a chat (one fake reply), saves a quiet manual routine aimed at it (`routines:save` with `quiet: true`) and runs it
// with `routines:runNow` twice, the probe's verdict coming from the prompt (`VERDICT=same|changed`):
//   same    -> the run is done with verdict `same`, its summary and cost, and the chat gains no item;
//   changed -> the run posts one visible routine turn: a new user + agent pair in the chat, and the run ends done.
// Then the chat shows the Watching chip with the routine in its menu; Stop switches the routine off and the chip leaves.
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir (and a vault key
//    file outside the data dir);
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 3 min.
//
// DOM hooks relied on (data-testid): watch-chip, watch-menu, watch-row, watch-stop.
// Stored state read over RPC: routines:list (routines and runs), chats:items.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-watches-agent'
const PREFIX = 'zumibot-e2e-watches-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const FAKE_WATCH = fileURLToPath(new URL('../backend/tests/fixtures/fake-watch-claude.mjs', import.meta.url))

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

const itemsOf = async (page, chatId) => {
  const got = await rpc(page, 'chats:items', chatId)
  return Array.isArray(got) ? got : (got.items ?? [])
}
const runsOf = async (page, routineId) =>
  ((await rpc(page, 'routines:list')).runs[routineId] ?? []).slice().sort((a, b) => a.startedAt - b.startedAt)

async function main() {
  const dataDir = await mkdtemp(join(tmpdir(), `${PREFIX}data-`))
  const agentsDir = await mkdtemp(join(tmpdir(), `${PREFIX}agents-`))
  const folder = await mkdtemp(join(tmpdir(), `${PREFIX}folder-`))
  made.push(dataDir, agentsDir, folder)
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Watches e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  h = await start({ mode: 'local', fake: FAKE_WATCH, dataDir, agentsDir })
  dropHarnessHandlers()
  const page = h.page
  await page.locator(tid('composer-input')).waitFor({ timeout: 30_000 })

  // A chat with a session: one message, one fake reply.
  const chatId = (await rpc(page, 'chats:create', AGENT, folder)).id
  await rpc(page, 'chats:send', chatId, 'hello')
  await waitFor(async () => (await itemsOf(page, chatId)).length >= 2, T, 'the seeded chat to hold its reply')
  const base = (await itemsOf(page, chatId)).length

  const input = (prompt) => ({
    id: null,
    name: 'E2E watch',
    enabled: true,
    timeZone: 'UTC',
    trigger: { kind: 'manual' },
    target: { kind: 'chat', chatId },
    prompt,
    limitPolicy: 'skip',
    missedPolicy: 'run-once',
    sessionPolicy: 'continue',
    command: null,
    quiet: true,
    endsAt: null
  })
  const routine = await rpc(page, 'routines:save', input('Check the page. VERDICT=same'))
  assert(routine.quiet === true, `the routine was saved without quiet: ${JSON.stringify(routine)}`)

  // 1: a check that finds no change leaves the chat alone.
  await rpc(page, 'routines:runNow', routine.id)
  await waitFor(async () => (await runsOf(page, routine.id)).some((r) => r.status !== 'running'), T, 'the first check to end')
  const [first] = await runsOf(page, routine.id)
  assert(first.status === 'done' && first.verdict === 'same', `first run ${JSON.stringify(first)}`)
  assert(first.summary === 'Checked the page.', `the summary is ${JSON.stringify(first.summary)}`)
  assert(first.costUsd === 0.01, `the check's cost is ${first.costUsd}`)
  await sleep(500)
  assert((await itemsOf(page, chatId)).length === base, 'a check with no change added an item to the chat')
  ok('1 a quiet run with VERDICT=same ends done with verdict same, its summary and cost, and adds nothing to the chat')

  // 2: a change becomes a visible turn: a new user + agent pair.
  await rpc(page, 'routines:save', { ...input('Check the page. VERDICT=changed'), id: routine.id })
  await rpc(page, 'routines:runNow', routine.id)
  await waitFor(async () => (await itemsOf(page, chatId)).length >= base + 2, T, 'the changed check to post its turn')
  await waitFor(async () => (await runsOf(page, routine.id)).every((r) => r.status !== 'running'), T, 'the second run to settle')
  const items = await itemsOf(page, chatId)
  assert(items.length === base + 2, `the chat holds ${items.length} items, not ${base + 2}`)
  const [, second] = await runsOf(page, routine.id)
  assert(second.status === 'done' && second.verdict === 'changed' && second.chatId === chatId, `second run ${JSON.stringify(second)}`)
  const posted = items.slice(base)
  assert(JSON.stringify(posted[0]).includes('found something'), `the first new item is not the routine turn: ${JSON.stringify(posted[0])}`)
  assert(posted[0].type !== posted[1].type, `the new items are not a user + agent pair: ${posted.map((i) => i.type).join(', ')}`)
  ok('2 a quiet run with VERDICT=changed posts one visible turn, a new user + agent pair, and ends done with verdict changed')

  // 3: the chat shows the Watching chip; Stop switches the routine off and the chip leaves.
  await page.goto(`${h.origin}/chat/${chatId}`)
  const chip = page.locator(tid('watch-chip'))
  await chip.waitFor({ timeout: T })
  assert(/Watching\s*1/.test((await chip.textContent()) ?? ''), 'the chip does not read Watching 1')
  await chip.click()
  const row = page.locator(tid('watch-row'))
  await row.waitFor({ timeout: T })
  assert(await row.getAttribute('data-routine-id').then((v) => v === routine.id), 'the menu row is not the routine')
  await row.locator(tid('watch-stop')).click()
  await chip.waitFor({ state: 'detached', timeout: T })
  const stored = (await rpc(page, 'routines:list')).routines.find((r) => r.id === routine.id)
  assert(stored && stored.enabled === false, 'Stop left the routine on')
  ok('3 the Watching chip lists the routine, and Stop switches it off and removes the chip')

  // The fake watch claude does not answer the slash menu's commands probe, which the server logs; not an error here.
  const bad = unexpectedErrors(h.errors, [/engine commands probe failed/])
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
console.log(failed ? 'e2e:watches FAILED' : 'e2e:watches passed')
process.exit(failed ? 1 : 0)
