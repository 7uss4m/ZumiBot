// End-to-end check of remembered threads (docs/architecture/remembering.md) in the built server (local mode) against the FAKE
// remember claude (backend/tests/fixtures/fake-remember-claude.mjs): no real CLI call is made. Usage: npm run e2e:remembering.
// Dev hooks used (ignored in production): ZUMIBOT_TEST_REMEMBER_IDLE_MS=1500 stands in for the 30-minute idle, and
// ZUMIBOT_TEST_REMEMBER_ANYTIME=1 lifts the 9:00-21:00 delivery window so the run does not depend on the clock.
// Three chats each get one turn about `topic-<tag>`, then:
//   1 the idle passes -> each has a remembered thread, and no chat gains an item;
//   2 a forced check answering `SEEN:` + `WATCH: changed` posts one routine turn that quotes the finding with `> `;
//   3 the weekly cap is two, so the third chat's forced finding stays held (remembering:get held = 1).
// The harness gives the server a throwaway HOME, agents dir and data dir; the dirs made here are removed in `finally`;
// overall timeout 3 min.

// Stored state read over RPC: routines:list (routines and runs), chats:items.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-remembering-agent'
const PREFIX = 'zumibot-e2e-remembering-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-remember-claude.mjs', import.meta.url))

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
    `---\nname: ${AGENT}\ndescription: Remembering e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  // The note-taker only reads chats of an agent that may search and fetch: seed those two rules.
  const rule = (tool) => ({ key: JSON.stringify([tool]), toolName: tool, command: null })
  await writeFile(join(dataDir, 'approvals.json'), JSON.stringify({ [AGENT]: [rule('WebSearch'), rule('WebFetch')] }))
  h = await start({
    mode: 'local',
    fake: FAKE,
    dataDir,
    agentsDir,
    // Dev hooks (ignored in production): a 1.5 s idle instead of 30 min, and findings may post at any hour.
    env: { ZUMIBOT_TEST_REMEMBER_IDLE_MS: '1500', ZUMIBOT_TEST_REMEMBER_ANYTIME: '1' }
  })
  dropHarnessHandlers()
  const page = h.page
  await page.locator(tid('composer-input')).waitFor({ timeout: 30_000 })

  await rpc(page, 'remembering:set', { enabled: true, weeklyBudgetUsd: 2 })
  const tags = ['alpha', 'beta', 'gamma']
  const chats = []
  for (const tag of tags) {
    const id = (await rpc(page, 'chats:create', AGENT, folder)).id
    await rpc(page, 'chats:send', id, `Please follow topic-${tag} for me`)
    chats.push(id)
  }
  const base = []
  for (const id of chats) {
    await waitFor(async () => (await itemsOf(page, id)).length >= 2, T, 'a chat to hold its reply')
    base.push((await itemsOf(page, id)).length)
  }
  const view = () => rpc(page, 'remembering:get')

  // 1: after the idle, each chat has a remembered thread and no new item.
  await waitFor(async () => (await view()).threads.length === 3, T, 'three remembered threads')
  for (const [i, id] of chats.entries())
    assert((await itemsOf(page, id)).length === base[i], 'a remembered thread added an item to its chat')
  ok('1 an idle chat gets a remembered thread and no new item')

  const threadOf = async (tag) => (await view()).threads.find((t) => t.subject === `Topic ${tag}`)
  const force = async (tag) => {
    const t = await threadOf(tag)
    assert(t, `no thread for ${tag}`)
    await rpc(page, 'routines:runNow', t.routineId)
    await waitFor(async () => (await runsOf(page, t.routineId)).some((r) => r.status !== 'running'), T, `the ${tag} check to end`)
    return t
  }

  // 2: a changed finding posts as a routine turn quoting the found text.
  const alpha = await force('alpha')
  await waitFor(async () => (await itemsOf(page, alpha.chatId)).length >= base[0] + 2, T, 'the finding to post')
  const posted = await itemsOf(page, alpha.chatId)
  assert(
    JSON.stringify(posted[base[0]]).includes('> Found news alpha'),
    `the posted turn does not quote the finding: ${JSON.stringify(posted[base[0]])}`
  )
  assert(!JSON.stringify(posted[base[0]]).includes('SEEN:'), 'a SEEN line leaked into the finding')
  // The instruction is hidden as a Run result is: the chat draws only the agent's reply.
  assert(posted[base[0]].run?.remembered === true, `the delivery prompt is not hidden: ${JSON.stringify(posted[base[0]].run)}`)
  ok('2 a changed check posts one hidden routine turn that quotes the finding')

  // 3: two findings a week are the cap, so the third chat's finding stays held.
  await force('beta')
  await waitFor(async () => (await itemsOf(page, chats[1])).length >= base[1] + 2, T, 'the second finding to post')
  await force('gamma')
  await sleep(1500)
  assert((await itemsOf(page, chats[2])).length === base[2], 'a third finding in one week posted')
  assert((await view()).held === 1, `held is ${(await view()).held}, not 1`)
  ok('3 a third finding the same week stays held')

  // 4: with the switch off a thread neither runs (Run now is skipped, no probe) nor switches back on.
  await rpc(page, 'remembering:set', { enabled: false, weeklyBudgetUsd: 2 })
  const beta = await threadOf('beta')
  const before = (await runsOf(page, beta.routineId)).length
  await rpc(page, 'routines:runNow', beta.routineId)
  await waitFor(async () => (await runsOf(page, beta.routineId)).length > before, T, 'the switched-off run to be recorded')
  await waitFor(async () => (await runsOf(page, beta.routineId)).some((r) => r.skipReason === 'off'), T, 'the run to be skipped as off')
  const refused = await rpc(page, 'routines:setEnabled', beta.routineId, true).then(
    () => null,
    (e) => String(e?.message ?? e)
  )
  assert(refused?.includes('Turn on Remember loose ends'), `setEnabled was not refused: ${refused}`)
  ok('4 switched off, Run now is skipped and the toggle is refused')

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
console.log(failed ? 'e2e:remembering FAILED' : 'e2e:remembering passed')
process.exit(failed ? 1 : 0)
