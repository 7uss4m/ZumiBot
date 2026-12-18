// End-to-end check of the primary peer (hub) board (docs/architecture/hub.md): two built servers on two loopback ports, each with
// the FAKE claude (backend/tests/fixtures/fake-claude.mjs), so no real CLI call is made and no login or quota is used.
// Usage: npm run e2e:hub (builds first)
//
// B runs in VPS mode and is the hub (agent `helper`); A runs in Local mode, like a laptop that answers 404 on every peer route,
// so it pulls its own cards from B (agent `coder`). Both run with ZUMIBOT_TEST_PEER_HTTP=1 (loopback http for the peer client).
//
// Steps:
//  1. B makes a pair code (mine), A pairs; A sets B as its hub; peers:list on A reads the hub as ok.
//  2. A card added on A is stored on B only; A's board reads it back.
//  3. A card A gives to its own `coder` is stored on B as `coder@<label>`; A pulls it, runs it in a local task chat and B's card
//     reaches In review.
//  4. A card A gives to B's `helper` runs on B, in B's own chat.
//  5. A sets B to hold its routines too; a routine A saves for its own `coder` is held on B; Run now waits on B, A takes
//     the run, runs it in its own chat and B's run reads done.
//  6. A sets B to hold its workflows too; a workflow A saves with an Agent step for its own `coder` is held on B; a run
//     on B waits for A, A takes the step, runs it in its own chat and B's run reads done with A's reply as the output.
//  7. A sets B to hold its apps too; an app A pins from its own chat is stored on B (its chat A's), its data feed written
//     on A lands on B, and A's Apps list reads it back. A's earlier app is copied to B under its id; B reads a file in
//     A's folder for A's app (relayed to A).
//  8. A sets B to hold its Missions too; A's Night Shift panel reads B's shift, and Start now and Stop shift on A open
//     and close a shift in B's night-shift.json.
//  9. B is killed: A retries by itself, then its board shows Retry; B restarts and the line goes.
// 10. Night attempts on A are refused with the fixed sentence; B stops: A's board call reads "Hub (b) is unreachable."
//
// Hard rules: the harness gives each server a throwaway HOME, agents dir, data dir and vault key file; only the mkdtemp dirs made
// here are deleted, in `finally`; both servers are stopped in `finally`; overall timeout 5 min.
// Stored state read: <dataDir>/todos.json, <dataDir>/chats.json, <dataDir>/peers.json.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-claude.mjs', import.meta.url))
const LAPTOP_AGENT = 'coder'
const HUB_AGENT = 'helper'
const LABEL = 'b' // what A calls B
const PREFIX = 'zumibot-e2e-hub-'
const OVERALL_TIMEOUT = 5 * 60_000
const T = 20_000
// Verbatim from backend/src/core/hub/ (hubText.unreachable, runsOnHub).
const UNREACHABLE = `Hub (${LABEL}) is unreachable.`
const RUNS_ON_HUB = `That runs on the hub (${LABEL}): open it there.`

const t0 = Date.now()
const ok = (m) => console.log(`PASS ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const made = []
const servers = []

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(150)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

async function stopAll() {
  const all = servers.splice(0)
  await Promise.all(
    all.map(async (h) => {
      const pid = h.server.pid
      await Promise.race([h.stop().catch(() => {}), sleep(30_000)])
      try {
        process.kill(pid, 0)
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    })
  )
}

const line = (o) => JSON.stringify(o)
const init = (sid) => line({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-haiku-5-5', permissionMode: 'default' })
const say = (sid, text) =>
  line({
    type: 'assistant',
    message: {
      model: 'claude-haiku-5-5',
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: null,
      usage: { input_tokens: 2, output_tokens: 2 }
    },
    parent_tool_use_id: null,
    session_id: sid,
    uuid: randomUUID()
  })
const result = (sid, text) =>
  line({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, uuid: randomUUID() })
const reply = (sid, text) => [init(sid), say(sid, text), result(sid, text)]

const agentFile = (name, description) => `---\nname: ${name}\ndescription: ${description}\nmodel: haiku\n---\nYou are a test agent.\n`
const mkdir = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))

async function boot(name, mode, agentName, description, extraEnv = {}) {
  const dataDir = await mkdir(`${name}-data`)
  const agentsDir = await mkdir(`${name}-agents`)
  const scripts = await mkdir(`${name}-scripts`)
  await writeFile(join(agentsDir, `${agentName}.md`), agentFile(agentName, description))
  const h = await start({
    mode,
    fake: FAKE,
    dataDir,
    agentsDir,
    env: { ZUMIBOT_TEST_PEER_HTTP: '1', FAKE_STDOUT_DIR: scripts, ...extraEnv }
  })
  servers.push(h)
  const page = h.page
  const rpc = (method, ...args) =>
    page.evaluate(
      async ({ method, args }) => {
        const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`)
        await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('the socket did not open')))))
        try {
          return await new Promise((res) => {
            ws.onmessage = (e) => {
              const m = JSON.parse(e.data)
              if (m.id === 1) res(m.ok ? { ok: true, value: m.value } : { ok: false, error: m.error })
            }
            ws.send(JSON.stringify({ id: 1, method, args }))
          })
        } finally {
          ws.close()
        }
      },
      { method, args }
    )
  const call = async (method, ...args) => {
    const r = await rpc(method, ...args)
    if (!r.ok) throw new Error(`${name} ${method}: ${r.error}`)
    return r.value
  }
  const s = {
    name,
    h,
    dataDir,
    rpc,
    call,
    script: (agent, ...lines) => writeFile(join(scripts, `${agent}.jsonl`), lines.flat().join('\n') + '\n'),
    todos: async () => JSON.parse(await readFile(join(dataDir, 'todos.json'), 'utf8').catch(() => '{"items":[]}')).items ?? [],
    chats: async () => JSON.parse(await readFile(join(dataDir, 'chats.json'), 'utf8').catch(() => '{"chats":[]}')).chats ?? [],
    peersFile: async () => JSON.parse(await readFile(join(dataDir, 'peers.json'), 'utf8'))
  }
  return s
}

async function main() {
  const folderA = await mkdir('folder-a')
  const folderB = await mkdir('folder-b')
  const [a, b] = await Promise.all([
    boot('a', 'local', LAPTOP_AGENT, 'Codes on the laptop.'),
    boot('b', 'vps', HUB_AGENT, 'Helps on the hub.')
  ])

  // ---- 1. pair, then pick B as the hub ----
  const invite = await b.call('peers:invite', { agents: [HUB_AGENT], auto: false, mine: true })
  const paired = await a.call('peers:add', invite.code, LABEL, true)
  assert(paired.ok === true, `A could not pair: ${JSON.stringify(paired)}`)
  const hubId = (await a.peersFile()).outbound[0].id
  const inbound = (await b.call('peers:list')).inbound[0]
  assert(inbound?.mine === true, `B's inbound peer is ${JSON.stringify(inbound)}`)
  const ME = inbound.label // what B calls A
  await a.call('peers:setHub', hubId, { board: true })
  const view = await a.call('peers:list')
  assert(view.hub?.peerId === hubId && view.hub.state === 'ok', `A's hub view is ${JSON.stringify(view.hub)}`)
  assert((await a.peersFile()).hub?.peerId === hubId, "A's peers.json holds no hub")
  ok(`1 A paired with B and set it as its hub (B calls A "${ME}")`)

  // ---- 2. a card added on A lives on B ----
  await a.call('todos:add', 'Write the hub e2e', null)
  await waitFor(async () => (await b.todos()).some((i) => i.text === 'Write the hub e2e'), T, 'the card on B')
  assert(!(await a.todos()).some((i) => i.text === 'Write the hub e2e'), "the card was stored on A's own board too")
  const board = await a.call('todos:board')
  assert(JSON.stringify(board).includes('Write the hub e2e'), "A's board does not read B's card")
  ok("2 a card added on A is stored on B only and A's board reads it")

  // ---- 3. a card for A's own agent: stored on B, pulled and run on A ----
  const assignees = await a.call('todos:assignees')
  assert(
    assignees.some((x) => x.name === `${HUB_AGENT}@${LABEL}`) || assignees.some((x) => x.name === HUB_AGENT),
    `A's assignees are ${JSON.stringify(assignees)}`
  )
  await a.script(LAPTOP_AGENT, reply('0a1b2c3d-4e5f-4a60-8172-93a4b5c6d7e8', 'Laptop work done'))
  await a.call('todos:add', 'Laptop task', null)
  let laptopCard = null
  await waitFor(async () => (laptopCard = (await b.todos()).find((i) => i.text === 'Laptop task')) !== undefined, T, 'the laptop card on B')
  // B must know what A offers before it takes `coder@<label>`: A reports on boot, so retry briefly.
  await waitFor(async () => (await a.rpc('todos:assign', laptopCard.id, LAPTOP_AGENT, folderA)).ok, T, 'B to take the laptop agent')
  await waitFor(
    async () => (await b.todos()).find((i) => i.id === laptopCard.id)?.assignee === `${LAPTOP_AGENT}@${ME}`,
    T,
    `B's card assigned to ${LAPTOP_AGENT}@${ME}`
  )
  await a.call('todos:move', laptopCard.id, 'todo')
  await waitFor(async () => (await a.chats()).some((c) => c.task?.todoId === laptopCard.id), T, "A's local task chat")
  assert(!(await b.chats()).some((c) => c.task?.todoId === laptopCard.id), 'B made a chat for the laptop card')
  await waitFor(async () => (await b.todos()).find((i) => i.id === laptopCard.id)?.status === 'review', T, "B's laptop card in review")
  ok(`3 A's ${LAPTOP_AGENT} card is stored on B as ${LAPTOP_AGENT}@${ME}, ran in A's own chat, and reached In review on B`)

  // ---- 4. a card for B's agent runs on B ----
  await b.script(HUB_AGENT, reply('1b2c3d4e-5f60-4b71-8283-a4b5c6d7e8f9', 'Hub work done'))
  await a.call('todos:add', 'Hub task', null)
  let hubCard = null
  await waitFor(async () => (hubCard = (await b.todos()).find((i) => i.text === 'Hub task')) !== undefined, T, 'the hub card on B')
  await a.call('todos:assign', hubCard.id, `${HUB_AGENT}@${LABEL}`, folderB)
  await waitFor(
    async () => (await b.todos()).find((i) => i.id === hubCard.id)?.assignee === HUB_AGENT,
    T,
    `B's card assigned to ${HUB_AGENT}`
  )
  await a.call('todos:move', hubCard.id, 'todo')
  await waitFor(async () => (await b.chats()).some((c) => c.task?.todoId === hubCard.id), T, "B's task chat")
  await waitFor(async () => (await b.todos()).find((i) => i.id === hubCard.id)?.status === 'review', T, "B's hub card in review")
  assert(!(await a.chats()).some((c) => c.task?.todoId === hubCard.id), 'A made a chat for the hub card')
  ok(`4 a card A gave to ${HUB_AGENT}@${LABEL} ran in B's own chat and reached In review`)

  // ---- 5. routines: B holds them; a run for A's own agent waits on B, A takes it and runs it ----
  await a.call('peers:setHub', hubId, { ...view.hub.modules, board: true, routines: true })
  assert((await a.call('peers:list')).hub?.modules.routines === true, "A's hub does not hold the routines")
  await a.script(LAPTOP_AGENT, reply('2c3d4e5f-6071-4c82-9394-b5c6d7e8f9a0', 'Routine done on A'))
  const routine = await a.call(
    'routines:save',
    {
      id: null,
      name: 'Laptop routine',
      enabled: false,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target: { kind: 'new-chat', agent: LAPTOP_AGENT, cwd: folderA },
      prompt: 'Run the laptop routine',
      limitPolicy: 'wait',
      missedPolicy: 'run-once',
      sessionPolicy: 'continue',
      command: null,
      quiet: false,
      endsAt: null
    },
    {}
  )
  assert(routine.target.agent === LAPTOP_AGENT, `A reads the routine's agent as ${routine.target.agent}`)
  const bRoutines = JSON.parse(await readFile(join(b.dataDir, 'routines.json'), 'utf8'))
  assert(
    bRoutines.some((r) => r.id === routine.id && r.target.agent === `${LAPTOP_AGENT}@${ME}`),
    "B doesn't hold the routine"
  )
  const run = await a.call('routines:runNow', routine.id)
  assert(run.status === 'waiting', `the run on B reads ${run.status}`)
  const bRun = async () =>
    (JSON.parse(await readFile(join(b.dataDir, 'routine-runs.json'), 'utf8').catch(() => '{}'))[routine.id] ?? []).find(
      (r) => r.id === run.id
    )
  await waitFor(async () => (await a.chats()).some((c) => c.title?.startsWith('Laptop routine')), T, "A's routine chat")
  await waitFor(async () => (await bRun())?.status === 'done', T, "B's run to read done")
  const ran = await bRun()
  assert(ran.peer === ME && (await a.chats()).some((c) => c.id === ran.chatId), `B's run is ${JSON.stringify(ran)}`)
  const listed = await a.call('routines:list')
  assert(
    listed.routines.some((r) => r.id === routine.id),
    "A's Routines view does not list the hub's routine"
  )
  ok(`5 a routine saved on A is held on B as ${LAPTOP_AGENT}@${ME}; its run waited on B, ran in A's chat, and B reads it done`)

  // ---- 6. workflows: B holds them; an Agent step for A's own agent waits on B, A takes it and runs it ----
  await a.call('peers:setHub', hubId, { ...(await a.call('peers:list')).hub.modules, workflows: true })
  assert((await a.call('peers:list')).hub?.modules.workflows === true, "A's hub does not hold the workflows")
  await a.script(LAPTOP_AGENT, reply('3d4e5f60-7182-4d93-a4a5-c6d7e8f9a0b1', 'Workflow step done on A'))
  const pos = (id, name) => ({ id, handle: id, name, x: 0, y: 0 })
  const flow = await a.call(
    'workflows:save',
    {
      id: null,
      name: 'Laptop flow',
      enabled: false,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      steps: [
        { ...pos('t', 'Start'), kind: 'trigger' },
        { ...pos('s', 'Code'), kind: 'agent', agent: LAPTOP_AGENT, cwd: folderA, prompt: 'Run the laptop step' }
      ],
      edges: [{ id: 'e1', from: 't', port: 'out', to: 's' }]
    },
    {}
  )
  assert(flow.steps[1].agent === LAPTOP_AGENT, `A reads the step's agent as ${flow.steps[1].agent}`)
  const bFlows = JSON.parse(await readFile(join(b.dataDir, 'workflows.json'), 'utf8'))
  assert(
    bFlows.some((w) => w.id === flow.id && w.steps[1].agent === `${LAPTOP_AGENT}@${ME}`),
    "B doesn't hold the workflow"
  )
  const wfRun = await a.call('workflows:run', flow.id)
  const bWfRun = async () =>
    (JSON.parse(await readFile(join(b.dataDir, 'workflow-runs.json'), 'utf8').catch(() => '{}'))[flow.id] ?? []).find(
      (r) => r.id === wfRun.id
    )
  await waitFor(async () => (await bWfRun())?.status === 'done', T, "B's workflow run to read done")
  const stepVisit = (await bWfRun()).visits.find((v) => v.stepId === 's')
  assert(
    stepVisit.peer === ME && stepVisit.output === 'Workflow step done on A' && (await a.chats()).some((c) => c.id === stepVisit.chatId),
    `B's step visit is ${JSON.stringify(stepVisit)}`
  )
  assert(!(await b.chats()).some((c) => c.id === stepVisit.chatId), 'B made a chat for the laptop step')
  const flows = await a.call('workflows:list')
  assert(
    flows.workflows.some((w) => w.id === flow.id),
    "A's Workflows view does not list the hub's workflow"
  )
  ok(`6 a workflow saved on A is held on B; its ${LAPTOP_AGENT} step ran in A's chat and B's run reads done with its reply`)

  // ---- 7. apps: B holds them; an app pinned from A's chat keeps its chat on A ----
  const appChat = stepVisit.chatId
  const earlier = await a.call('miniapps:pin', { title: 'Earlier app', format: 'html', code: '<p>old</p>', chatId: appChat, cwd: folderA })
  await writeFile(join(folderA, 'app-notes.txt'), 'read on A')
  await a.call('peers:setHub', hubId, { ...(await a.call('peers:list')).hub.modules, apps: true })
  assert((await a.call('peers:list')).hub?.modules.apps === true, "A's hub does not hold the apps")
  const app = await a.call('miniapps:pin', { title: 'Laptop app', format: 'html', code: '<p>hi</p>', chatId: appChat, cwd: folderA })
  assert(app.chatId === appChat && app.peer === undefined, `A reads the app as ${JSON.stringify(app)}`)
  const bApps = JSON.parse(await readFile(join(b.dataDir, 'miniapps.json'), 'utf8'))
  const bApp = bApps.find((x) => x.id === app.id)
  assert(bApp?.peer === ME && bApp.createdBy?.agent === `${LAPTOP_AGENT}@${ME}`, `B holds the app as ${JSON.stringify(bApp)}`)
  await a.call('miniapps:setData', app.id, { count: 3 })
  const bFeed = JSON.parse(await readFile(join(b.dataDir, 'miniapps-data', `${app.id}.json`), 'utf8'))
  assert(JSON.stringify(bFeed.value) === '{"count":3}', `B's feed is ${JSON.stringify(bFeed)}`)
  assert(
    (await a.call('miniapps:list')).some((x) => x.id === app.id),
    "A's Apps list does not show the hub's app"
  )
  // A's earlier app is copied to B once, under its id.
  await waitFor(
    async () => JSON.parse(await readFile(join(b.dataDir, 'miniapps.json'), 'utf8')).some((x) => x.id === earlier.id && x.peer === ME),
    T,
    "A's earlier app to be copied to B"
  )
  // B's app view reads a file in A's folder: B relays it, A takes it at its next pull.
  const relayed = await b.call('miniapps:readFile', { appId: app.id, path: 'app-notes.txt' })
  assert(relayed.ok === true && relayed.content === 'read on A', `B's relayed read answered ${JSON.stringify(relayed)}`)
  ok(`7 an app pinned on A is held on B with its chat on ${ME}; its feed is B's, A's earlier app was copied, B reads A's file`)

  // ---- 8. missions: A's Night Shift panel is B's shift ----
  await a.call('peers:setHub', hubId, { ...(await a.call('peers:list')).hub.modules, missions: true })
  const nightView = await a.call('nightShift:get')
  assert(nightView.hub === LABEL, `A's Night Shift view is ${JSON.stringify(nightView)}`)
  await a.call('nightShift:startNow')
  const bNight = async () => JSON.parse(await readFile(join(b.dataDir, 'night-shift.json'), 'utf8'))
  const opened = (await bNight()).shifts.find((r) => r.endedAt === null)
  assert(opened?.startedBy === 'now', `B's night shifts are ${JSON.stringify((await bNight()).shifts)}`)
  assert(!(await readFile(join(a.dataDir, 'night-shift.json'), 'utf8').catch(() => '')).includes(opened.id), 'A stored the hub shift')
  await a.call('nightShift:stop')
  assert((await bNight()).shifts.find((r) => r.id === opened.id)?.endedAt !== null, "A's Stop shift did not close B's shift")
  ok(`8 with Missions on, A's Night Shift panel reads B's shift; Start now and Stop shift on A open and close it on B`)

  // ---- 9. B drops out and comes back: Retry shows, and brings A back ----
  const page = a.h.page
  await page.click('[data-testid="rail-todos"]')
  await page.locator('[data-testid="todo-board"]').waitFor({ timeout: T })
  assert((await page.locator('[data-testid="hub-retry"]').count()) === 0, 'Retry shows while the hub answers')
  const down = b.h.server.pid
  process.kill(down, 'SIGKILL')
  const note = page.locator('[data-testid="board-hub-note"]')
  await note.locator('[data-testid="hub-retry"]').waitFor({ timeout: 30_000 })
  await b.h.restartServer()
  await note
    .locator('[data-testid="hub-retry"]')
    .click({ timeout: 5_000 })
    .catch(() => {}) // A's own loop may be first
  await note.waitFor({ state: 'detached', timeout: 15_000 })
  assert((await a.call('peers:retryHub')).hub?.state === 'ok', 'the hub does not read ok after it came back')
  assert((await a.call('todos:board')).open !== undefined, "A cannot read B's board after it came back")
  ok('9 with B gone A tries again by itself, then the board offers Retry; once B is back the line goes and the board reads')

  // ---- 10. local-only refusals, then B goes away ----
  const night = await a.rpc('todos:setNightAttempts', hubCard.id, [LAPTOP_AGENT], folderA)
  assert(!night.ok && night.error.includes(RUNS_ON_HUB), `night attempts on A answered ${JSON.stringify(night)}`)
  const bServer = servers.indexOf(b.h)
  servers.splice(bServer, 1)
  await b.h.stop()
  const gone = await a.rpc('todos:board')
  assert(!gone.ok && gone.error.includes(UNREACHABLE), `A's board with B stopped answered ${JSON.stringify(gone)}`)
  await waitFor(async () => (await a.call('peers:list')).hub?.state === 'unreachable', T, "A's hub to read unreachable")
  ok(`10 night attempts on A are refused ("${RUNS_ON_HUB}"); with B stopped A reads "${UNREACHABLE}"`)

  const bad = unexpectedErrors(a.h.errors, [/Failed to load resource: the server responded with a status of 40[14]/])
  assert(bad.length === 0, `a: unexpected errors: ${bad.join(' | ')}`)
  ok('no unexpected console or server errors on A')
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stopAll().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await stopAll()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:hub FAILED' : 'e2e:hub passed')
process.exit(failed ? 1 : 0)
