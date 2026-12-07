// End-to-end check of Autopilot in the built server + web UI against the FAKE claude and a FAKE gh
// (`backend/tests/fixtures/fake-gh.mjs` on the server's PATH). No real GitHub and no real remote: `origin` is a bare repo in
// the same temp dir. Usage: npm run e2e:autopilot   (builds first).
//
// The flow: `/autopilot "add CSV export to Usage view" --cap 15 --agent <worker>` in a chat on a temp repo. The fake spec
// writer writes a spec with every section to the path its prompt names; the suite then edits the file by hand (a fourth
// Behavior item) before Approve, and checks the planner read that edit. Three plans that break the rules (a cycle, an
// uncovered item, an unlinked file overlap) are refused by the server. The real plan has four cards, run two at a time
// (--parallel 2): card a passes its check and review and gets a PR against the run's epic branch; card d depends on a, so
// its branch starts from a's and its PR is stacked on a's branch; card c's check always fails, so
// it is blocked after its rounds; card b waits on c and is skipped. Card a's first turn waits on a file, and the suite
// stops the server there and starts it again on the same data: the run picks card a up (no card stays "running") and
// carries on. The run reports: one PR, one blocked, one skipped, and
// the cost adds up across spec, plan and cards. main on the remote is never touched. Last, a --night run from the approved
// spec file waits at "ready" until Night Shift's Start now opens a shift, runs in it, and the filed shift report lists it.
//
// Hard rules: nothing in ~/.claude is touched (the harness gives the server a throwaway HOME, agents and data dir); only the
// mkdtemp dirs made here are deleted, in `finally`; the server and Chrome stop in `finally`; overall timeout 4 min.
//
// DOM hooks relied on (data-testid): autopilot-run, autopilot-run-row (+ data-key, data-tone), autopilot-costs.

import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { start, unexpectedErrors } from './harness.mjs'

const run = promisify(execFile)
const FAKE_GH = fileURLToPath(new URL('../backend/tests/fixtures/fake-gh.mjs', import.meta.url))
const WRITER = 'e2e-autopilot-writer'
const WORKER = 'e2e-autopilot-worker'
const PREFIX = 'zumibot-e2e-autopilot-'
const OVERALL_TIMEOUT = 4 * 60_000
const SECTIONS = [
  'Goal',
  'Users and use',
  'Behavior',
  'Out of scope',
  'Affected areas and files',
  'Acceptance checks',
  'Assumptions',
  'Open risks'
]

let h = null
const made = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const git = (cwd, ...args) => run('git', args, { cwd }).then((r) => r.stdout.trim())
const readJson = (file) => readFile(file, 'utf8').then(JSON.parse)

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last) return last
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
const refused = async (p) => {
  try {
    await p
  } catch (e) {
    return e.message
  }
  return null
}

// ---------- the fake claude's scripts: one per agent (FAKE_STDOUT_DIR) ----------
const SID = 'c1b2c3d4-0000-4000-8000-0000000000ap'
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
// Each turn reports a cost, so the run's sums are real numbers. No uuid: Usage keys a turn's cost record by it, and every card
// plays this same script, so each turn gets an id of its own.
const result = (text) =>
  line({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    session_id: SID,
    total_cost_usd: 0.1,
    usage: { input_tokens: 10, output_tokens: 5 }
  })

const SPEC = `# CSV export for the Usage view

## Goal
Let the user export the Usage view as a CSV file.

## Users and use
Someone who tracks spend in a spreadsheet.

## Behavior
1. The Usage view has an Export CSV button.
2. The CSV has one row per day.
3. The export names the file after the date range.

## Out of scope
PDF export.

## Affected areas and files
- src/usage.ts
- src/csv.ts

## Acceptance checks
- \`test -f work.txt\` covers B1, B2, B3

## Assumptions
None.

## Open risks
Large ranges may be slow.
`

const card = (key, o) => ({
  key,
  title: `Card ${key}`,
  goal: `Build ${key}.`,
  covers: [],
  check: 'test -f work.txt',
  files: [],
  dependsOn: [],
  ...o
})
const PLAN = {
  cards: [
    card('a', { covers: ['B1'], files: ['src/usage.ts'] }),
    card('c', { covers: ['B2'], check: 'false', files: ['src/csv.ts'] }),
    card('b', { covers: ['B3'], files: ['src/csv.ts'], dependsOn: ['c'] }),
    card('d', { covers: ['B4'], files: ['src/usage.ts'], dependsOn: ['a'] })
  ],
  tools: ['Bash(git add:*)', 'Bash(git commit:*)', 'Bash(test:*)']
}

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  const base = await mk('base')
  const binDir = await mk('bin')
  const scriptsDir = await mk('scripts')
  for (const name of [WRITER, WORKER]) {
    await writeFile(
      join(agentsDir, `${name}.md`),
      `---\nname: ${name}\ndescription: Autopilot e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
    )
  }

  // 1. a temp repo pushed to a bare origin, with the specs folder the repo's naming follows
  const remote = join(base, 'remote.git')
  await git(base, 'init', '--bare', '-b', 'main', remote)
  const repo = join(base, 'repo')
  await mkdir(join(repo, 'docs/superpowers/specs'), { recursive: true })
  await writeFile(join(repo, 'docs/superpowers/specs/.keep'), '')
  await writeFile(join(repo, 'app.ts'), 'export const x = 1\n')
  await git(repo, 'init', '-b', 'main')
  await git(repo, 'remote', 'add', 'origin', remote)
  await git(repo, 'add', '.')
  await git(repo, '-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', 'commit', '-m', 'first')
  await git(repo, 'push', '-u', 'origin', 'main')
  const mainBefore = await git(remote, 'rev-parse', 'main')

  const ghCalls = join(binDir, 'calls.jsonl')
  const ghBody = join(binDir, 'body.md')
  await writeFile(join(binDir, 'gh-state.json'), JSON.stringify({ auth: 'in' }))
  await writeFile(join(binDir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`)
  await chmod(join(binDir, 'gh'), 0o755)

  const specTemplate = join(scriptsDir, 'spec.md')
  await writeFile(specTemplate, SPEC)
  const planFile = join(scriptsDir, 'plan.json')
  await writeFile(planFile, JSON.stringify(PLAN))
  const plannerIn = join(binDir, 'planner-in.txt')
  await writeFile(
    join(scriptsDir, `${WRITER}.jsonl`),
    [init(), `#WRITE_SPEC ${line({ from: specTemplate })}`, say('Spec written.'), result('Spec written.')].join('\n') + '\n'
  )
  // Every card's agent writes its work, commits it, and says the goal is reached; card c's check (`false`) never passes.
  // Each turn first waits for the go file, which the suite writes only after it restarted the server under card a.
  const go = join(scriptsDir, 'go')
  await writeFile(
    join(scriptsDir, `${WORKER}.jsonl`),
    [
      init(),
      `#WAIT_FILE ${go}`,
      // Its own content per worktree, so a card stacked on another still has a change of its own.
      `#WRITE_FILE ${line({ path: 'work.txt', content: 'done in __CWD__\n' })}`,
      `#GIT ${line(['add', '-A'])}`,
      `#GIT ${line(['commit', '-q', '-m', 'card work'])}`,
      say('Done.\nGoal reached.'),
      result('Done.\nGoal reached.')
    ].join('\n') + '\n'
  )
  ok('1 temp repo with a bare origin, a fake gh, and fake scripts for the spec writer, the planner and the cards')

  const serverOpts = {
    fake: true,
    dataDir,
    agentsDir,
    env: {
      PATH: `${binDir}:${process.env.PATH}`,
      FAKE_GH_STATE: join(binDir, 'gh-state.json'),
      FAKE_GH_CALLS: ghCalls,
      FAKE_GH_BODY_OUT: ghBody,
      FAKE_STDOUT_DIR: scriptsDir,
      FAKE_PLAN_FILE: planFile,
      FAKE_PLANNER_IN: plannerIn,
      GIT_AUTHOR_NAME: 'e2e',
      GIT_AUTHOR_EMAIL: 'e2e@example.test',
      GIT_COMMITTER_NAME: 'e2e',
      GIT_COMMITTER_EMAIL: 'e2e@example.test'
    }
  }
  h = await start(serverOpts)
  let page = h.page
  await page.locator(`[data-testid="agent-row"][data-agent-name="${WRITER}"]`).waitFor({ timeout: 30_000 })
  const runOf = async () => (await rpc(page, 'autopilot:list'))[0]

  // 2. /autopilot in a chat on the repo: the spec writer writes a spec with every section
  const chat = await rpc(page, 'chats:create', WRITER, repo)
  assert((await refused(rpc(page, 'autopilot:start', chat.id, '/autopilot add CSV export'))) !== null, 'a run with no --cap started')
  const started = await rpc(
    page,
    'autopilot:start',
    chat.id,
    `/autopilot "add CSV export to Usage view" --cap 15 --parallel 2 --agent ${WORKER}`
  )
  assert(
    started.stage === 'writing' && started.capUsd === 15 && started.parallel === 2,
    `the run started as ${started.stage}, cap ${started.capUsd}`
  )
  assert(
    /docs\/superpowers\/specs\/\d{4}-\d{2}-\d{2}-add-csv-export-to-usage-view-design\.md$/.test(started.specPath),
    `spec path ${started.specPath}`
  )
  const review = await waitFor(
    async () => {
      const r = await runOf()
      return r.stage === 'specReview' ? r : null
    },
    30_000,
    'the spec card'
  )
  assert(review.problems.length === 0, `the written spec breaks the rules: ${JSON.stringify(review.problems)}`)
  const written = await readFile(review.specPath, 'utf8')
  for (const s of SECTIONS) assert(written.includes(`## ${s}\n`), `the spec has no ${s} section`)
  ok('2 the spec writer wrote a spec with every section, and it follows the rules')

  // 3. the user edits the file before Approve; the planner gets the edit
  const edited = written
    .replace(
      '3. The export names the file after the date range.\n',
      '3. The export names the file after the date range.\n4. Edited by user: the CSV has a header row.\n'
    )
    .replace('covers B1, B2, B3', 'covers B1, B2, B3, B4')
  await writeFile(review.specPath, edited)
  const approved = await rpc(page, 'autopilot:answerSpec', review.id, { kind: 'approve' })
  assert(approved.behavior.map((b) => b.id).join() === 'B1,B2,B3,B4', `approved items ${JSON.stringify(approved.behavior)}`)
  const planned = await waitFor(
    async () => {
      const r = await runOf()
      return r.stage === 'planReview' ? r : null
    },
    30_000,
    'the plan card'
  )
  assert(
    (await readFile(plannerIn, 'utf8')).includes('Edited by user: the CSV has a header row.'),
    "the planner did not get the user's edit"
  )
  const covered = new Set(planned.plan.cards.flatMap((c) => c.covers))
  for (const b of planned.behavior) assert(covered.has(b.id), `no card covers ${b.id}`)
  ok("3 the user's edit reached the planner, and every Behavior item is covered by a card")

  // 4. the server refuses a plan with a cycle, an uncovered item or an unlinked file overlap
  const withCycle = { ...PLAN, cards: PLAN.cards.map((c) => (c.key === 'c' ? { ...c, dependsOn: ['b'] } : c)) }
  // Two cards running at once from the start: a and c, which share no file.
  const uncovered = { ...PLAN, cards: PLAN.cards.filter((c) => c.key !== 'a') }
  const overlap = { ...PLAN, cards: PLAN.cards.map((c) => (c.key === 'b' ? { ...c, dependsOn: [] } : c)) }
  assert(
    /cycle/.test((await refused(rpc(page, 'autopilot:answerPlan', planned.id, { kind: 'approve', plan: withCycle }))) ?? ''),
    'a cycle was accepted'
  )
  assert(
    /No card covers Behavior item B1/.test(
      (await refused(rpc(page, 'autopilot:answerPlan', planned.id, { kind: 'approve', plan: uncovered }))) ?? ''
    ),
    'an uncovered item was accepted'
  )
  assert(
    /both touch src\/csv\.ts/.test(
      (await refused(rpc(page, 'autopilot:answerPlan', planned.id, { kind: 'approve', plan: overlap }))) ?? ''
    ),
    'an overlap was accepted'
  )
  assert((await runOf()).stage === 'planReview', 'a refused plan moved the run on')
  assert(
    !(await readJson(join(dataDir, 'todos.json')).catch(() => ({ items: [] }))).items.some((i) => i.group === 'Autopilot'),
    'cards were made before Approve'
  )
  ok('4 the server refused a cycle, an uncovered item and an unlinked file overlap; nothing went on the board')

  // 5. Approve: a main task and three subtasks on the board, then the run
  await rpc(page, 'autopilot:answerPlan', planned.id, { kind: 'approve', plan: PLAN })
  const items = (await readJson(join(dataDir, 'todos.json'))).items.filter((i) => i.group === 'Autopilot')
  const main = items.find((i) => i.parentId === undefined)
  const subs = items.filter((i) => i.parentId === main?.id)
  assert(main && subs.length === 4, `board: ${items.length} Autopilot cards`)
  assert(
    subs.find((s) => s.text === 'Card b').dependsOn?.[0] === subs.find((s) => s.text === 'Card c').id,
    'card b does not wait on card c on the board'
  )
  ok('5 the approved plan is on the board: one main task, four subtasks, b waiting on c, d on a')

  // 6. a restart while card a's agent works: the run picks the card up again and nothing stays "running" with nothing behind it
  const chatA = await waitFor(
    async () => (await runOf()).cards?.find((x) => x.key === 'a' && x.status === 'running')?.chatId,
    20_000,
    'card a to start'
  )
  await waitFor(
    async () => (await readJson(join(dataDir, 'chats.json'))).chats.find((x) => x.id === chatA)?.inFlight === true,
    20_000,
    "card a's turn"
  )
  // --parallel 2: c, which shares no file with a, runs beside it.
  await waitFor(async () => (await runOf()).cards?.find((x) => x.key === 'c')?.status === 'running', 20_000, 'card c to run beside a')
  await stop()
  await writeFile(go, '')
  h = await start(serverOpts)
  page = h.page
  await page.locator(`[data-testid="agent-row"][data-agent-name="${WRITER}"]`).waitFor({ timeout: 30_000 })
  const after = await runOf()
  const cardA = after.cards.find((x) => x.key === 'a')
  // Picked up again: working or already through its PR, never blocked by the shutdown's stopped turn.
  assert(
    ['running', 'reported'].includes(after.stage) && ['running', 'done'].includes(cardA.status),
    `after the restart: ${after.stage}, card a ${cardA.status} ${cardA.reason ?? ''}`
  )
  const itemsA = await readJson(join(dataDir, 'chats', `${chatA}.json`))
  const goals = (itemsA.items ?? itemsA).filter((x) => x.type === 'user' && x.command?.name === 'reach-goal')
  assert(
    goals.length === 2 && goals[1].command.prompt.startsWith('The server restarted'),
    `card a's chat has ${goals.length} /reach-goal messages`
  )
  ok('6 the server restarted under card a; the run is still running and card a was picked up again')

  // 7. the run ends in a report: a's PR, c blocked, b skipped, the costs adding up
  const done = await waitFor(
    async () => {
      const r = await runOf()
      return r.stage === 'reported' ? r : null
    },
    90_000,
    'the report'
  )
  const rep = done.report
  assert(rep.prs.map((p) => p.key).join() === 'a,d' && rep.prs[0].url.endsWith('/pull/7'), `PRs ${JSON.stringify(rep.prs)}`)
  assert(
    rep.blocked.map((b) => b.key).join() === 'c' && /still fails after 3 rounds/.test(rep.blocked[0].reason),
    `blocked ${JSON.stringify(rep.blocked)}`
  )
  assert(rep.skipped.map((s) => s.key).join() === 'b' && rep.skipped[0].waitingOn.join() === 'c', `skipped ${JSON.stringify(rep.skipped)}`)
  assert(rep.undelivered.join() === 'B2,B3', `undelivered ${rep.undelivered}`)
  const c = rep.costs
  const sum = Math.round((c.spec + c.plan + c.cards.reduce((a, x) => a + x.usd, 0)) * 100) / 100
  assert(c.spec > 0 && c.plan === 0.05 && c.cards.length === 3 && c.cards.every((x) => x.usd > 0), `costs ${JSON.stringify(c)}`)
  assert(Math.abs(c.total - sum) < 0.005, `the total ${c.total} is not the sum ${sum}`)
  ok(`7 the report: PRs for a and d, c blocked, b skipped; total ${c.total} = spec ${c.spec} + plan ${c.plan} + cards`)

  // 8. the PR targets the epic branch, the spec is committed there, main is untouched
  const calls = (await readFile(ghCalls, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).args)
  const creates = calls.filter((a) => a[0] === 'pr' && a[1] === 'create')
  const baseOf = (args) => args[args.indexOf('--base') + 1]
  const headOf = (args) => args[args.indexOf('--head') + 1]
  const branchA = done.cards.find((x) => x.key === 'a').branch
  const branchD = done.cards.find((x) => x.key === 'd').branch
  const createA = creates.find((a) => headOf(a) === branchA)
  const createD = creates.find((a) => headOf(a) === branchD)
  assert(
    createA && baseOf(createA) === done.epicBranch && done.epicBranch.startsWith('autopilot/'),
    `a's pr create ${JSON.stringify(createA)}`
  )
  assert(createD && baseOf(createD) === branchA, `d's PR is not stacked on a's branch: ${JSON.stringify(createD)}`)
  assert(
    await git(repo, 'merge-base', '--is-ancestor', branchA, branchD).then(
      () => true,
      () => false
    ),
    "d's branch does not contain a's work"
  )
  assert((await readFile(ghBody, 'utf8')).includes('Opened by ZumiBot Autopilot'), 'the PR body has no footer')
  assert(
    (await git(remote, 'show', `${done.epicBranch}:docs/superpowers/specs/${done.specPath.split('/').at(-1)}`)).includes('Edited by user'),
    'the epic branch has no spec'
  )
  assert((await git(remote, 'rev-parse', 'main')) === mainBefore, 'main on the remote moved')
  ok("8 a's PR targets the epic branch (which holds the approved spec), d's is stacked on a's branch; main never moved")

  // 9. the report card shows in the starting chat
  await page.goto(`${new URL(page.url()).origin}/chat/${encodeURIComponent(chat.id)}`)
  await page.locator('[data-testid="autopilot-run"][data-stage="reported"]').waitFor({ timeout: 20_000 })
  const tones = await page
    .locator('[data-testid="autopilot-run-row"]')
    .evaluateAll((els) => els.map((e) => `${e.dataset.key}:${e.dataset.tone}`))
  assert(tones.join() === 'a:ok,c:bad,b:muted,d:ok', `rows ${tones}`)
  await page.locator('[data-testid="autopilot-costs"]').waitFor({ timeout: 5_000 })
  ok('9 the report card shows in the starting chat, with each card and the costs')

  // 10. a --night run: queued until a shift opens, then run in it; the shift's report has a line for it
  const specRel = done.specPath.slice(repo.length + 1)
  const night = await rpc(page, 'autopilot:start', chat.id, `/autopilot ${specRel} --cap 15 --parallel 2 --night --agent ${WORKER}`)
  assert(night.stage === 'specReview' && night.specGiven && night.night, `the night run started as ${night.stage}`)
  await rpc(page, 'autopilot:answerSpec', night.id, { kind: 'approve' })
  const nightPlan = await waitFor(
    async () => {
      const r = (await rpc(page, 'autopilot:list')).find((x) => x.id === night.id)
      return r.stage === 'planReview' ? r : null
    },
    30_000,
    "the night run's plan"
  )
  const queued = await rpc(page, 'autopilot:answerPlan', night.id, { kind: 'approve', plan: nightPlan.plan })
  assert(queued.stage === 'ready' && /Queued for the night/.test(queued.note), `the approved night run is ${queued.stage}`)
  await sleep(500)
  assert((await rpc(page, 'autopilot:list')).find((x) => x.id === night.id).stage === 'ready', 'a night run started with no shift')
  await rpc(page, 'nightShift:startNow')
  const nightDone = await waitFor(
    async () => {
      const r = (await rpc(page, 'autopilot:list')).find((x) => x.id === night.id)
      return r.stage === 'reported' ? r : null
    },
    90_000,
    "the night run's report"
  )
  assert(
    nightDone.shiftId && nightDone.report.prs.length === 2,
    `night run: shift ${nightDone.shiftId}, PRs ${nightDone.report.prs.length}`
  )
  await rpc(page, 'nightShift:stop')
  const shiftReport = await waitFor(
    async () => (await rpc(page, 'inbox:messages')).reports?.find((r) => r.id === nightDone.shiftId),
    20_000,
    'the shift report'
  )
  const runLine = shiftReport.autopilot?.[0]
  assert(
    runLine && runLine.runId === night.id && /2 PRs opened, 1 blocked, 1 skipped/.test(runLine.headline),
    `shift report line ${JSON.stringify(shiftReport.autopilot)}`
  )
  ok('10 a --night run waited for the shift, ran in it, and the shift report lists it')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected page errors: ${bad.join(' | ')}`)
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
  // Where the run stood, for a run that never reported.
  if (h?.page) console.error(JSON.stringify((await rpc(h.page, 'autopilot:list').catch(() => []))[0]?.cards ?? null, null, 1))
  if (process.env.E2E_SHOT && h?.page) await h.page.screenshot({ path: process.env.E2E_SHOT }).catch(() => {})
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:autopilot FAILED' : 'e2e:autopilot passed')
process.exit(failed ? 1 : 0)
