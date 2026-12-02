// End-to-end check of Night Shift in the built server + web UI against the FAKE claude and a FAKE gh
// (`backend/tests/fixtures/fake-gh.mjs` on the server's PATH). No real GitHub and no real remote: `origin` is a bare
// repo in the same temp dir, so no login or quota is used. Usage: npm run e2e:night-shift   (builds first).
// E2E_SHOT=<path> writes a screenshot of the page when it fails.
//
// The flow: a temp repo (its "Isolate in worktree" toggle left off: a shift isolates by itself) with a bare origin;
// three cards for three agents, two with a priority (urgent, high) and one without. Night Shift is switched on with a
// window hours away, so Start now is what opens the shift. A's agent waits until this suite has committed in its
// worktree, then calls ready_for_review: the card goes In review and the SERVER pushes the branch and opens the PR (the
// body ends "Opened by ZumiBot Night Shift", nothing forced, main untouched). B's agent calls ask_user: the card goes
// Blocked. Stop shift files the report: the Inbox shows "1 ready · 1 blocked on questions", Approve on A moves it to
// Done and clears its `shift`. The card with no priority was never started.
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs made here are deleted, in `finally`: the repo sits one level inside its own mkdtemp dir, so
//    every sibling `<repo>-<slug>` worktree lands inside it too;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 4 min.
//
// DOM hooks relied on (data-testid): rail-inbox, inbox-page, inbox-chip-messages, shift-report (+ data-message-id),
//   shift-report-row (+ data-outcome, data-todo-id), shift-approve.
// Stored state read: <dataDir>/chats.json, <dataDir>/todos.json, <dataDir>/night-shift.json.

import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { start, unexpectedErrors } from './harness.mjs'

const run = promisify(execFile)
const FAKE_GH = fileURLToPath(new URL('../backend/tests/fixtures/fake-gh.mjs', import.meta.url))
const FOOTER = 'Opened by ZumiBot Night Shift'
const AGENT_A = 'e2e-night-a'
const AGENT_B = 'e2e-night-b'
const AGENT_C = 'e2e-night-c'
const TITLE_A = 'Make the sum right'
const TITLE_B = 'Pick the export format'
const TITLE_C = 'Nobody asked for this one'
const QUESTION = 'CSV or JSON?'
const PREFIX = 'zumibot-e2e-night-shift-'
const OVERALL_TIMEOUT = 4 * 60_000
const T = 20_000

let h = null
const made = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const git = (cwd, ...args) => run('git', args, { cwd }).then((r) => r.stdout.trim())
const readJson = (file) => readFile(file, 'utf8').then(JSON.parse)
const chatsOf = async () => (await readJson(join(h.dataDir, 'chats.json'))).chats
const metaOf = async (id) => (await chatsOf()).find((c) => c.id === id)
const cardOf = async (id) => (await readJson(join(h.dataDir, 'todos.json'))).items.find((i) => i.id === id)
const shiftsOf = async () => (await readJson(join(h.dataDir, 'night-shift.json'))).shifts
const statusOf = (card) => card?.status ?? 'new'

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

// ---------- the fake claude's scripts: one per agent (FAKE_STDOUT_DIR) ----------
const SID = 'c1b2c3d4-0000-4000-8000-0000000000cc'
const line = (o) => JSON.stringify(o)
const init = () => line({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-haiku-5-5', permissionMode: 'default' })
const say = (text) =>
  line({
    type: 'assistant',
    message: {
      model: 'claude-haiku-5-5',
      id: `msg_${text.length}`,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: null,
      usage: { input_tokens: 2, output_tokens: 2 }
    },
    parent_tool_use_id: null,
    session_id: SID,
    uuid: `00000000-0000-4000-8000-${String(text.length).padStart(12, '0')}`
  })
const result = (text) =>
  line({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: SID, uuid: '00000000-0000-4000-8000-0000000000ff' })
const todoCall = (tool, args, id) => `#MCP_CALL ${line({ server: 'zumibot_todos', tool, args, id, permission: `req-${id}` })}`

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  const base = await mk('base')
  const binDir = await mk('bin')
  const scriptsDir = await mk('scripts')
  for (const name of [AGENT_A, AGENT_B, AGENT_C]) {
    await writeFile(
      join(agentsDir, `${name}.md`),
      `---\nname: ${name}\ndescription: Night Shift e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
    )
  }

  // 1. a temp repo pushed to a bare "origin" in the same temp dir: no real remote is ever touched
  const remote = join(base, 'remote.git')
  await git(base, 'init', '--bare', '-b', 'main', remote)
  const repo = join(base, 'repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, 'app.ts'), 'export const sum = 1 + 1\n')
  await git(repo, 'init', '-b', 'main')
  await git(repo, 'remote', 'add', 'origin', remote)
  await git(repo, 'add', '.')
  await git(repo, '-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', 'commit', '-m', 'first')
  await git(repo, 'push', '-u', 'origin', 'main')
  const mainBefore = await git(remote, 'rev-parse', 'main')

  // The fake gh goes on the server's PATH, signed in.
  const ghState = join(binDir, 'gh-state.json')
  const ghCalls = join(binDir, 'calls.jsonl')
  const ghBody = join(binDir, 'body.md')
  await writeFile(ghState, JSON.stringify({ auth: 'in' }))
  await writeFile(join(binDir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`)
  await chmod(join(binDir, 'gh'), 0o755)

  // A waits for the go file (this suite commits first); B asks a question; C must never run.
  const go = join(scriptsDir, 'go')
  await writeFile(
    join(scriptsDir, `${AGENT_A}.jsonl`),
    [
      init(),
      `#WAIT_FILE ${go}`,
      todoCall('ready_for_review', { summary: 'The sum is right now.' }, 'toolu_review'),
      say('Done.'),
      result('Done.')
    ].join('\n') + '\n'
  )
  await writeFile(
    join(scriptsDir, `${AGENT_B}.jsonl`),
    [
      init(),
      todoCall('ask_user', { questions: [{ question: QUESTION, options: ['CSV', 'JSON'] }] }, 'toolu_ask'),
      say('Asked.'),
      result('Asked.')
    ].join('\n') + '\n'
  )
  await writeFile(join(scriptsDir, `${AGENT_C}.jsonl`), [init(), say('Should not run.'), result('Should not run.')].join('\n') + '\n')
  ok(`1 temp repo ${repo} with a bare origin, a fake gh on PATH and one fake script per agent`)

  h = await start({
    fake: true,
    dataDir,
    agentsDir,
    env: {
      PATH: `${binDir}:${process.env.PATH}`,
      FAKE_GH_STATE: ghState,
      FAKE_GH_CALLS: ghCalls,
      FAKE_GH_BODY_OUT: ghBody,
      FAKE_STDOUT_DIR: scriptsDir,
      FAKE_MCP_RESULTS_OUT: join(binDir, 'mcp.jsonl')
    }
  })
  const page = h.page
  for (const name of [AGENT_A, AGENT_B, AGENT_C]) {
    await page.locator(`${tid('agent-row')}[data-agent-name="${name}"]`).waitFor({ timeout: 30_000 })
  }

  // 2. three cards, each given to its own agent; A is urgent, B high, C has no priority
  const ids = {}
  for (const [key, title, agent] of [
    ['a', TITLE_A, AGENT_A],
    ['b', TITLE_B, AGENT_B],
    ['c', TITLE_C, AGENT_C]
  ]) {
    await rpc(page, 'todos:add', title, null)
    ids[key] = (await readJson(join(h.dataDir, 'todos.json'))).items.at(-1).id
    await rpc(page, 'todos:assign', ids[key], agent, repo)
  }
  await rpc(page, 'todos:setPriority', ids.a, 'urgent')
  await rpc(page, 'todos:setPriority', ids.b, 'high')
  for (const k of ['a', 'b', 'c']) assert(!(await cardOf(ids[k])).task, `assigning card ${k} started a chat`)
  ok('2 three assigned cards: A urgent, B high, C with no priority; nothing started')

  // 3. Night Shift on, with a window hours away: it must be Start now that opens the shift
  const view0 = await rpc(page, 'nightShift:get')
  assert(view0.settings.enabled === false, 'Night Shift is on by default')
  assert(view0.settings.maxAtOnce === 2 && view0.settings.openPrs === true, `defaults: ${JSON.stringify(view0.settings)}`)
  assert(
    JSON.stringify(view0.queue) === JSON.stringify([ids.a, ids.b]),
    `the queue is ${JSON.stringify(view0.queue)}, not A then B (C has no priority)`
  )
  const hhmm = (offsetHours) => {
    const d = new Date(Date.now() + offsetHours * 3_600_000)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  await rpc(page, 'nightShift:save', { ...view0.settings, enabled: true, start: hhmm(6), end: hhmm(8) })
  const view1 = await rpc(page, 'nightShift:get')
  assert(view1.active === null, 'a shift opened outside its window')
  assert(view1.nextStart !== null, 'no next start is shown')
  ok('3 Night Shift is on with a window hours away; both prioritised cards are queued, in order, and C is not')

  // 4. Start now: both cards start in their own worktree, though the folder's isolate toggle is off
  await rpc(page, 'nightShift:startNow')
  await waitFor(
    async () => (await cardOf(ids.a)).task?.chatId !== undefined && (await cardOf(ids.b)).task?.chatId !== undefined,
    T,
    'both task chats'
  )
  const chatA = (await cardOf(ids.a)).task.chatId
  const chatB = (await cardOf(ids.b)).task.chatId
  await waitFor(async () => (await metaOf(chatA))?.worktree?.root !== undefined, T, "A's worktree")
  await waitFor(async () => (await metaOf(chatB))?.worktree?.root !== undefined, T, "B's worktree")
  const wtA = (await metaOf(chatA)).worktree
  const shifts = await shiftsOf()
  const open = shifts.find((s) => s.endedAt === null)
  assert(open && open.cards.length === 2, `the open shift: ${JSON.stringify(open)}`)
  assert(
    (await cardOf(ids.a)).shift?.id === open.id && (await cardOf(ids.b)).shift?.id === open.id,
    'the cards do not carry the shift mark'
  )
  assert(wtA.root !== repo, "A's chat runs in the source checkout")
  assert((await cardOf(ids.c)).task === undefined, 'C was started')
  ok(`4 Start now opened a shift and started A and B, A on ${wtA.branch} in its own worktree`)

  // 5. B asks: Blocked. A commits (this suite plays the agent's git), then calls ready_for_review: the server opens the PR.
  await waitFor(async () => statusOf(await cardOf(ids.b)) === 'blocked', 30_000, 'B in Blocked')
  await writeFile(join(wtA.root, 'app.ts'), 'export const sum = 2 + 2\n')
  await git(wtA.root, '-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', 'commit', '-qam', 'make the sum right')
  await writeFile(go, 'go')
  await waitFor(async () => statusOf(await cardOf(ids.a)) === 'review', 30_000, 'A in In review')
  await waitFor(async () => (await cardOf(ids.a)).pr?.number === 7, 30_000, 'the PR on card A')
  await waitFor(
    async () => (await shiftsOf()).find((s) => s.id === open.id)?.cards.find((c) => c.todoId === ids.a)?.pr?.state === 'opened',
    T,
    'the shift to record the PR as opened'
  )
  assert(
    (await git(remote, 'rev-parse', wtA.branch)) === (await git(wtA.root, 'rev-parse', 'HEAD')),
    'the branch did not reach the bare remote'
  )
  assert((await git(remote, 'rev-parse', 'main')) === mainBefore, 'main was pushed to')
  const calls = (await readFile(ghCalls, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l).args)
  assert(
    calls.some((a) => a[0] === 'pr' && a[1] === 'create'),
    'gh pr create was never called'
  )
  assert(!calls.flat().some((a) => a.startsWith('--force')), 'gh was called with --force')
  const body = await readFile(ghBody, 'utf8')
  assert(body.trimEnd().endsWith(FOOTER), `the PR body does not end with the footer: ${JSON.stringify(body.slice(-120))}`)
  assert(!(await metaOf(chatB))?.pr && (await cardOf(ids.b)).pr === undefined, 'B, still asking, got a PR')
  ok(
    '5 B asked (Blocked); A was committed and ready: its branch is on the bare origin and PR #7 opened with the Night Shift footer, main untouched'
  )

  // 6. Stop shift files the report now: the Inbox shows it with the counts
  await rpc(page, 'nightShift:stop')
  await waitFor(async () => (await shiftsOf()).find((s) => s.id === open.id)?.reportAt != null, T, 'the report to be filed')
  const inbox = await rpc(page, 'inbox:messages')
  const entry = (inbox.reports ?? []).find((r) => r.id === open.id)
  assert(entry, `the report is not in inbox:messages: ${JSON.stringify(inbox.reports)}`)
  assert(entry.headline.startsWith('1 ready · 1 blocked on questions'), `the headline reads ${JSON.stringify(entry.headline)}`)
  assert(
    entry.summary.review === 1 && entry.summary.blocked === 1 && entry.summary.notStarted === 0,
    `the summary: ${JSON.stringify(entry.summary)}`
  )
  assert(entry.cards.length === 2 && !entry.cards.some((c) => c.todoId === ids.c), 'the report lists a card that never started')
  await page.goto(h.origin)
  await page.locator(tid('rail-inbox')).click()
  await page.locator(tid('inbox-page')).waitFor({ timeout: T })
  const report = page.locator(`${tid('shift-report')}[data-message-id="${open.id}"]`)
  await report.waitFor({ timeout: T })
  const text = (await report.textContent()) ?? ''
  assert(text.includes('1 ready · 1 blocked on questions'), `the report card reads ${JSON.stringify(text)}`)
  const rowA = report.locator(`${tid('shift-report-row')}[data-todo-id="${ids.a}"]`)
  const rowB = report.locator(`${tid('shift-report-row')}[data-todo-id="${ids.b}"]`)
  await rowA.waitFor({ timeout: T })
  assert((await rowA.getAttribute('data-outcome')) === 'review', `A's row is ${await rowA.getAttribute('data-outcome')}`)
  assert((await rowB.getAttribute('data-outcome')) === 'blocked', `B's row is ${await rowB.getAttribute('data-outcome')}`)
  assert((await report.locator(tid('shift-report-row')).count()) === 2, 'the report shows a row for a card that never started')
  ok('6 Stop shift filed the report: "1 ready · 1 blocked on questions" in the Inbox, A ready with its PR and B blocked')

  // 7. Approve on A: Done, and the shift mark is gone (the user took the card over)
  await rowA.locator(tid('shift-approve')).click()
  await waitFor(async () => (await cardOf(ids.a)).done !== null && (await cardOf(ids.a)).done !== undefined, T, 'A to be Done')
  const doneA = await cardOf(ids.a)
  assert(doneA.shift === undefined, `A kept its shift mark: ${JSON.stringify(doneA.shift)}`)
  assert(statusOf(await cardOf(ids.b)) === 'blocked' && (await cardOf(ids.b)).shift?.id === open.id, 'Approve on A touched B')
  ok('7 Approve on A moved it to Done and cleared its shift mark; B is untouched')

  // 8. the card with no priority was never started, and its agent never ran
  const c = await cardOf(ids.c)
  assert(c.task === undefined && statusOf(c) === 'new' && c.shift === undefined, `C moved: ${JSON.stringify(c)}`)
  assert(!(await chatsOf()).some((x) => x.agentName === AGENT_C), 'a chat was made for the card with no priority')
  ok('8 the card with no priority was never started')

  // 9. nothing unexpected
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
  if (process.env.E2E_SHOT && h?.page) await h.page.screenshot({ path: process.env.E2E_SHOT }).catch(() => {})
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:night-shift FAILED' : 'e2e:night-shift passed')
process.exit(failed ? 1 : 0)
