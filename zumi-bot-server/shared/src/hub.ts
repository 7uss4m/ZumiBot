// The primary peer (hub): one paired server, marked mine, that holds the board (and later workflows, routines, apps and
// missions) for this one. The wire shapes both sides check, the Settings view and the name mapping between the hub's
// names and this server's. Design: docs/superpowers/specs/2026-12-14-primary-peer-hub-design.md; doc: docs/architecture/hub.md.
import type { Routine, RoutineRun, RoutinesSnapshot, WebhookCall } from './routines'
import type { TodoBoard, TodoItem } from './todos'
import type { MiniAppPinInput, PinnedMiniApp } from './miniApps'
import type { ItemRun, PeerStepJob, Step, Visit, Workflow, WorkflowRun, WorkflowsSnapshot } from './workflows'
import { renameTodoItem } from './todos'

/** The hub API's own version, beside `PEER_V`: a hub that answers another one is `unsupported`. */
export const HUB_V = 1

export const HUB_MODULE_KEYS = ['board', 'workflows', 'routines', 'apps', 'missions'] as const
export type HubModule = (typeof HUB_MODULE_KEYS)[number]
export type HubModules = Record<HubModule, boolean>
export const HUB_MODULES_DEFAULT: HubModules = { board: true, workflows: true, routines: true, apps: true, missions: true }
/** What this version serves over the hub API; the others are kept local whatever the switches say. */
export const HUB_SERVED: readonly HubModule[] = ['board', 'routines', 'workflows', 'apps', 'missions']

/** The hub this server uses, kept in peers.json beside the pairing it names (per machine, never synced). */
export interface HubSetting {
  peerId: string
  modules: HubModules
}

/**
 * `notMine`: the hub does not hold this server as mine; `unsupported`: it runs a version without the hub API; `revoked`:
 * it removed this server.
 */
export type HubState = 'off' | 'ok' | 'unreachable' | 'notMine' | 'unsupported' | 'revoked'

/** Settings › Peers' hub block. `you`: this server's label on the hub (its laptop agents are `name@you` there). */
export interface HubView {
  peerId: string | null
  label: string | null
  modules: HubModules
  state: HubState
  you: string | null
}

/** `GET /api/peer/hub`: what the hub serves, and the label it holds the caller under. */
export interface HubInfo {
  v: number
  modules: HubModule[]
  you: string
}

/** A hub agent the caller may give a card to, with the folder its chat would start in on the hub. */
export interface HubAssignee {
  name: string
  color: string | null
  icon: string | null
  folder: string | null
}

/** The sentence of a hub that does not answer; the UI knows it by this shape and offers Retry. */
export const hubUnreachableText = (label: string): string => `Hub (${label}) is unreachable.`
export const isHubUnreachable = (message: string | null | undefined): boolean => /^Hub \([^)]+\) is unreachable\.$/.test(message ?? '')

/** The `todos:*` methods a paired server may call on its hub's board: the board page's own, nothing else. */
export const HUB_BOARD_METHODS = [
  'board',
  'list',
  'add',
  'create',
  'check',
  'remove',
  'restore',
  'edit',
  'assign',
  'answer',
  'reply',
  'move',
  'setPriority',
  'comment',
  'editComment',
  'deleteComment'
] as const
export type HubBoardMethod = (typeof HUB_BOARD_METHODS)[number]

/** The `routines:*` methods a paired server may call on its hub: the Routines view's own. */
export const HUB_ROUTINE_METHODS = [
  'list',
  'save',
  'remove',
  'history',
  'version',
  'duplicate',
  'setEnabled',
  'runNow',
  'draftWebhook',
  'dropDraft',
  'webhook',
  'newSecret'
] as const
export type HubRoutineMethod = (typeof HUB_ROUTINE_METHODS)[number]

/**
 * `POST /api/peer/todos/call` and `POST /api/peer/routines/call`. The args are checked again by the same validators as the
 * hub's own RPC handlers.
 */
export interface HubCallBody<M extends string = HubBoardMethod> {
  v: number
  method: M
  args: unknown[]
}

/** The `workflows:*` methods a paired server may call on its hub: the Workflows view's own. */
export const HUB_WORKFLOW_METHODS = [
  'list',
  'getRun',
  'save',
  'remove',
  'history',
  'version',
  'duplicate',
  'setEnabled',
  'run',
  'stop',
  'continueCap',
  'retry',
  'approve',
  'testStep',
  'checkMail',
  'draftWebhook',
  'dropDraft',
  'webhook',
  'newSecret',
  'approvals'
] as const
export type HubWorkflowMethod = (typeof HUB_WORKFLOW_METHODS)[number]

/**
 * `GET /api/peer/workflows/jobs`: the Agent and For each slots waiting for the caller, and the ones it took that are still
 * open (a slot no longer listed was stopped or ended on the hub: its turn here stops).
 */
export interface HubStepJobs {
  v: number
  jobs: { runId: string; slotId: string }[]
  running: { runId: string; slotId: string; chatId: string | null; messageId: string | null }[]
}
/** `POST /api/peer/workflows/take`. */
export interface HubStepTaken {
  v: number
  job: PeerStepJob
}
/** `POST /api/peer/workflows/report`: the slot's chat and message here, what its turns cost, and its end. */
export interface HubStepReport {
  v: number
  runId: string
  slotId: string
  chatId?: string
  messageId?: string
  costUsd?: number
  end?: { status: 'done'; output: string } | { status: 'failed'; error: string }
}

/** `GET /api/peer/routines/jobs`: the runs of hub routines waiting for the caller (its agent or its chat). */
export interface HubRoutineJobs {
  v: number
  jobs: { routineId: string; runId: string }[]
}
/** `POST /api/peer/routines/take`: the routine as the hub has it and the run, now the caller's to run. */
export interface HubRoutineTaken {
  v: number
  routine: Routine
  run: RoutineRun
  call: WebhookCall | null
}
/** What the caller may tell the hub about a run it took. */
export const HUB_RUN_FIELDS = [
  'status',
  'chatId',
  'messageId',
  'error',
  'missingFields',
  'skipReason',
  'resumeAt',
  'waits',
  'resumes',
  'costUsd',
  'capLimitUsd',
  'capped',
  'verdict',
  'summary',
  'endedAt'
] as const
export type HubRunPatch = Partial<Pick<RoutineRun, (typeof HUB_RUN_FIELDS)[number]>>
/** `POST /api/peer/routines/report`. */
export interface HubRunReport {
  v: number
  routineId: string
  runId: string
  patch: HubRunPatch
}

/**
 * The agent-side ops: `tool` is one `zumibot_todos` call of an agent on the calling server (`args.call` in the bridge's
 * wire form, checked again by `parseTodoWire`), the others the turn hooks around it and the agents that server offers.
 * `chatId` is the caller's own chat (a UUID, so it never meets a hub chat's id); `link` the card that chat works on or
 * comments for, which the hub cannot read from a chat it does not have.
 */
export const HUB_AGENT_OPS = ['tool', 'card', 'note', 'markSeen', 'settle', 'endTurn', 'agents'] as const
export type HubAgentOp = (typeof HUB_AGENT_OPS)[number]
export interface HubAgentBody {
  v: number
  op: HubAgentOp
  chatId: string
  agent: string
  turn: string
  link: { task?: string; comments?: string }
  args: Record<string, unknown>
}
/** The answer: the tool's text (or the note), and what the turn has done to the board so far. */
export interface HubAgentAnswer {
  v: number
  text?: string | null
  rev?: number
  touch?: unknown
  item?: TodoItem
}

/** `POST /api/peer/todos/tasks`: the caller's own task chat started, ran or ended for a card on the hub. */
export interface HubTaskReport {
  v: number
  event: 'started' | 'running' | 'ended'
  todoId: string
  chatId: string
  outcome?: 'ok' | 'error' | 'stopped'
}

/** A message the hub holds for the caller's task chat (an answer or a reply written on the card on the hub). */
export interface HubOutboxEntry {
  id: string
  chatId: string
  text: string
  at: number
}

/** `GET /api/peer/todos/tasks`: the cards given to the caller's agents, and the messages waiting for their chats. */
export interface HubTasksAnswer {
  v: number
  rev: number
  cards: TodoItem[]
  outbox: HubOutboxEntry[]
}

export const HUB_CAPS = {
  // A board answer carries up to 500 open cards plus 200 done ones with notes and comments.
  answerBytes: 8 * 1024 * 1024,
  // A long-poll for changes is held at most this long.
  waitS: 25,
  outboxMax: 50,
  agentsMax: 200
} as const

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keysOk = (o: Record<string, unknown>, required: string[], optional: string[] = []): boolean =>
  required.every((k) => k in o) && Object.keys(o).every((k) => required.includes(k) || optional.includes(k))
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v)
const CONTROL = /[\u0000-\u001f\u007f]/
const shortText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max && !CONTROL.test(v)
const LABEL_RE = /^[a-z0-9-]{1,24}$/

export function checkHubInfo(v: unknown): HubInfo | null {
  if (!isObject(v) || !keysOk(v, ['v', 'modules', 'you'])) return null
  if (typeof v.v !== 'number' || !Array.isArray(v.modules) || typeof v.you !== 'string' || !LABEL_RE.test(v.you)) return null
  const modules = v.modules.filter((m): m is HubModule => (HUB_MODULE_KEYS as readonly string[]).includes(m as string))
  if (modules.length !== v.modules.length) return null
  return { v: v.v, modules, you: v.you }
}

export function checkHubCallBody<M extends string = HubBoardMethod>(
  v: unknown,
  methods: readonly M[] = HUB_BOARD_METHODS as unknown as readonly M[]
): HubCallBody<M> | null {
  if (!isObject(v) || !keysOk(v, ['v', 'method', 'args'])) return null
  if (typeof v.v !== 'number' || !(methods as readonly string[]).includes(v.method as string)) return null
  if (!Array.isArray(v.args) || v.args.length > 4) return null
  return { v: v.v, method: v.method as M, args: [...v.args] }
}

const RUN_STATUSES = ['running', 'waiting', 'limited', 'paused', 'done', 'failed', 'skipped']
const VERDICTS = ['same', 'changed', 'done', 'approval', 'unclear']
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0
const RUN_FIELD_OK: Record<(typeof HUB_RUN_FIELDS)[number], (x: unknown) => boolean> = {
  status: (x) => RUN_STATUSES.includes(x as string),
  chatId: (x) => x === null || isId(x),
  messageId: (x) => x === null || isId(x),
  error: (x) => typeof x === 'string' && x.length <= 2000,
  missingFields: (x) => Array.isArray(x) && x.length <= 50 && x.every((f) => typeof f === 'string' && f.length <= 200),
  skipReason: (x) => ['missed', 'limit', 'cap'].includes(x as string),
  resumeAt: finite,
  waits: finite,
  resumes: finite,
  costUsd: finite,
  capLimitUsd: finite,
  capped: (x) => x === true,
  verdict: (x) => VERDICTS.includes(x as string),
  summary: (x) => typeof x === 'string' && x.length <= 2000,
  endedAt: finite
}

export function checkHubRunReport(v: unknown): HubRunReport | null {
  if (!isObject(v) || !keysOk(v, ['v', 'routineId', 'runId', 'patch'])) return null
  if (typeof v.v !== 'number' || !isId(v.routineId) || !isId(v.runId) || !isObject(v.patch)) return null
  const patch: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v.patch)) {
    const ok = RUN_FIELD_OK[k as (typeof HUB_RUN_FIELDS)[number]]
    // undefined clears a field (a resumed run drops resumeAt); JSON never carries it, so it only comes from a caller here.
    if (!ok || (x !== undefined && !ok(x))) return null
    patch[k] = x
  }
  // A run the caller says waits again would be taken a second time.
  if (patch.status === 'waiting') return null
  return { v: v.v, routineId: v.routineId, runId: v.runId, patch: patch as HubRunPatch }
}

export function checkHubStepRef(v: unknown): { v: number; runId: string; slotId: string } | null {
  if (!isObject(v) || !keysOk(v, ['v', 'runId', 'slotId'])) return null
  if (typeof v.v !== 'number' || !isId(v.runId) || !isId(v.slotId)) return null
  return { v: v.v, runId: v.runId, slotId: v.slotId }
}

const STEP_OUTPUT_MAX = 50_000
export function checkHubStepReport(v: unknown): HubStepReport | null {
  if (!isObject(v) || !keysOk(v, ['v', 'runId', 'slotId'], ['chatId', 'messageId', 'costUsd', 'end'])) return null
  if (typeof v.v !== 'number' || !isId(v.runId) || !isId(v.slotId)) return null
  if (v.chatId !== undefined && !isId(v.chatId)) return null
  if (v.messageId !== undefined && !isId(v.messageId)) return null
  if (v.costUsd !== undefined && !finite(v.costUsd)) return null
  let end: HubStepReport['end']
  if (v.end !== undefined) {
    const e = v.end
    if (!isObject(e)) return null
    if (e.status === 'done' && keysOk(e, ['status', 'output']) && typeof e.output === 'string' && e.output.length <= STEP_OUTPUT_MAX)
      end = { status: 'done', output: e.output }
    else if (e.status === 'failed' && keysOk(e, ['status', 'error']) && typeof e.error === 'string' && e.error.length <= 2000)
      end = { status: 'failed', error: e.error }
    else return null
  }
  return {
    v: v.v,
    runId: v.runId,
    slotId: v.slotId,
    ...(v.chatId !== undefined ? { chatId: v.chatId as string } : {}),
    ...(v.messageId !== undefined ? { messageId: v.messageId as string } : {}),
    ...(v.costUsd !== undefined ? { costUsd: v.costUsd as number } : {}),
    ...(end ? { end } : {})
  }
}

export function checkHubRunRef(v: unknown): { v: number; routineId: string; runId: string } | null {
  if (!isObject(v) || !keysOk(v, ['v', 'routineId', 'runId'])) return null
  if (typeof v.v !== 'number' || !isId(v.routineId) || !isId(v.runId)) return null
  return { v: v.v, routineId: v.routineId, runId: v.runId }
}

export function checkHubAgentBody(v: unknown): HubAgentBody | null {
  if (!isObject(v) || !keysOk(v, ['v', 'op', 'chatId', 'agent', 'turn', 'link', 'args'])) return null
  if (typeof v.v !== 'number' || !(HUB_AGENT_OPS as readonly string[]).includes(v.op as string)) return null
  // `agent` is a bare name (the hub adds `@<label>`); a turn id may be empty for a hook that has none.
  if (!isId(v.chatId) || !shortText(v.agent, 100) || v.agent.includes('@') || typeof v.turn !== 'string' || v.turn.length > 128) return null
  if (!isObject(v.link) || !keysOk(v.link, [], ['task', 'comments'])) return null
  if (v.link.task !== undefined && !isId(v.link.task)) return null
  if (v.link.comments !== undefined && !isId(v.link.comments)) return null
  if (!isObject(v.args)) return null
  const link: HubAgentBody['link'] = {
    ...(v.link.task !== undefined ? { task: v.link.task as string } : {}),
    ...(v.link.comments !== undefined ? { comments: v.link.comments as string } : {})
  }
  return { v: v.v, op: v.op as HubAgentOp, chatId: v.chatId, agent: v.agent, turn: v.turn, link, args: { ...v.args } }
}

export function checkHubTaskReport(v: unknown): HubTaskReport | null {
  if (!isObject(v) || !keysOk(v, ['v', 'event', 'todoId', 'chatId'], ['outcome'])) return null
  if (typeof v.v !== 'number' || !['started', 'running', 'ended'].includes(v.event as string)) return null
  if (!isId(v.todoId) || !isId(v.chatId)) return null
  if (v.event === 'ended' ? !['ok', 'error', 'stopped'].includes(v.outcome as string) : v.outcome !== undefined) return null
  return {
    v: v.v,
    event: v.event as HubTaskReport['event'],
    todoId: v.todoId,
    chatId: v.chatId,
    ...(v.event === 'ended' ? { outcome: v.outcome as 'ok' | 'error' | 'stopped' } : {})
  }
}

/** The hub's names as this server shows them: its own agents get `@<hub label>`, ours (`name@<you>`) lose the suffix. */
export function hubToLocalName(name: string, hubLabel: string, you: string): string {
  if (name === 'user' || name === '') return name
  const at = name.lastIndexOf('@')
  if (at < 0) return `${name}@${hubLabel}`
  return name.slice(at + 1) === you ? name.slice(0, at) : name
}

/** This server's names as the hub stores them: the reverse of `hubToLocalName`. */
export function localToHubName(name: string, hubLabel: string, you: string): string {
  if (name === 'user' || name === '') return name
  const at = name.lastIndexOf('@')
  if (at < 0) return `${name}@${you}`
  return name.slice(at + 1) === hubLabel ? name.slice(0, at) : name
}

export const hubItemToLocal = (i: TodoItem, hubLabel: string, you: string): TodoItem =>
  renameTodoItem(i, (n) => hubToLocalName(n, hubLabel, you))

export const hubBoardToLocal = (b: TodoBoard, hubLabel: string, you: string): TodoBoard => ({
  ...b,
  open: b.open.map((i) => hubItemToLocal(i, hubLabel, you)),
  done: b.done.map((i) => hubItemToLocal(i, hubLabel, you))
})

/** `name@label` split for a peer assignee; null for a plain name, 'user' or a malformed one. */
export function peerAssignee(name: string): { agent: string; label: string } | null {
  const at = name.lastIndexOf('@')
  if (at <= 0) return null
  const agent = name.slice(0, at)
  const label = name.slice(at + 1)
  return LABEL_RE.test(label) && !agent.includes('@') ? { agent, label } : null
}

/**
 * Whose chat a routine's target or run is, as the other side sees it: the hub's own (no `peer`) is `<hub>` here, the
 * caller's own (`peer: you`) has none here, a third server's keeps its label. The reverse with the two labels swapped.
 */
function flipPeer(peer: string | undefined, theirs: string, mine: string): string | undefined {
  if (peer === undefined) return theirs
  return peer === mine ? undefined : peer
}

function mapRoutine(r: Routine, rn: (n: string) => string, theirs: string, mine: string): Routine {
  const t = r.target
  const target: Routine['target'] =
    t.kind === 'new-chat'
      ? { ...t, agent: rn(t.agent) }
      : t.kind === 'new-group'
        ? { ...t, members: t.members.map(rn) }
        : (() => {
            const { peer: _p, ...rest } = t
            const peer = flipPeer(t.peer, theirs, mine)
            return { ...rest, ...(peer !== undefined ? { peer } : {}) }
          })()
  return {
    ...r,
    target,
    ...(r.command?.agent ? { command: { ...r.command, agent: rn(r.command.agent) } } : {}),
    ...(r.watch ? { watch: { ...r.watch, agent: rn(r.watch.agent) } } : {})
  }
}

function mapRun(run: RoutineRun, theirs: string, mine: string): RoutineRun {
  const { peer: _p, call: _c, ...rest } = run
  const peer = flipPeer(run.peer, theirs, mine)
  return { ...rest, ...(peer !== undefined ? { peer } : {}) }
}

export const hubRoutineToLocal = (r: Routine, hubLabel: string, you: string): Routine =>
  mapRoutine(r, (n) => hubToLocalName(n, hubLabel, you), hubLabel, you)

export const localRoutineToHub = (r: Routine, hubLabel: string, you: string): Routine =>
  mapRoutine(r, (n) => localToHubName(n, hubLabel, you), you, hubLabel)

export const hubRunToLocal = (run: RoutineRun, hubLabel: string, you: string): RoutineRun => mapRun(run, hubLabel, you)

export function hubRoutinesToLocal(s: RoutinesSnapshot, hubLabel: string, you: string): RoutinesSnapshot {
  const runs: RoutinesSnapshot['runs'] = {}
  for (const [id, list] of Object.entries(s.runs)) runs[id] = list.map((r) => hubRunToLocal(r, hubLabel, you))
  return { routines: s.routines.map((r) => hubRoutineToLocal(r, hubLabel, you)), runs }
}

/** Which paired server a hub routine runs on: the label of its agent's or its chat's server; null = the hub itself. */
export function routinePeer(r: Pick<Routine, 'target'>): string | null {
  const t = r.target
  if (t.kind === 'new-chat') return peerAssignee(t.agent)?.label ?? null
  if (t.kind === 'chat') return t.peer ?? null
  return null
}

function mapStep(st: Step, rn: (n: string) => string): Step {
  if (st.kind === 'agent' || st.kind === 'foreach' || st.kind === 'browser') return { ...st, agent: rn(st.agent) }
  if (st.kind === 'room' && st.members) return { ...st, members: st.members.map(rn) }
  return st
}

function mapWorkflow(w: Workflow, rn: (n: string) => string): Workflow {
  return { ...w, steps: w.steps.map((s) => mapStep(s, rn)), ...(w.watch ? { watch: { ...w.watch, agent: rn(w.watch.agent) } } : {}) }
}

/** A visit or item's chat as the other side sees it (as a routine run's); a job never leaves the hub this way. */
function mapSlot<T extends Visit | ItemRun>(x: T, theirs: string, mine: string): T {
  const { peer: _p, job: _j, ...rest } = x
  const peer = x.chatId === undefined ? undefined : flipPeer(x.peer, theirs, mine)
  return { ...rest, ...(peer !== undefined ? { peer } : {}) } as T
}

export const hubWorkflowToLocal = (w: Workflow, hubLabel: string, you: string): Workflow =>
  mapWorkflow(w, (n) => hubToLocalName(n, hubLabel, you))

export const localWorkflowToHub = (w: Workflow, hubLabel: string, you: string): Workflow =>
  mapWorkflow(w, (n) => localToHubName(n, hubLabel, you))

export function hubWorkflowRunToLocal(r: WorkflowRun, hubLabel: string, you: string): WorkflowRun {
  const rn = (n: string): string => hubToLocalName(n, hubLabel, you)
  return {
    ...r,
    snapshot: { ...r.snapshot, steps: r.snapshot.steps.map((s) => mapStep(s, rn)) },
    visits: r.visits.map((v) => ({
      ...mapSlot(v, hubLabel, you),
      ...(v.items ? { items: v.items.map((i) => mapSlot(i, hubLabel, you)) } : {})
    }))
  }
}

export const hubWorkflowsToLocal = (s: WorkflowsSnapshot, hubLabel: string, you: string): WorkflowsSnapshot => ({
  ...s,
  workflows: s.workflows.map((w) => hubWorkflowToLocal(w, hubLabel, you))
})

/**
 * `POST /api/peer/miniapps/call`: what a paired server's Apps view, agent tools and app bridge do on the hub's apps. The
 * store's own operations, the refresh schedule, the bridge calls of an app whose chat is the hub's, and `dataTimes` (each
 * app's feed time, so the caller sees which feeds changed). `adopt` copies one of the caller's own apps in under its id,
 * `renameAgent` renames the caller's agent on its apps, and `calls`/`answer` are the bridge calls the hub relays to the
 * caller for an app whose chat is the caller's (its files, a side question).
 */
export const HUB_MINIAPP_METHODS = [
  'list',
  'get',
  'pin',
  'update',
  'remove',
  'setError',
  'clearRefresh',
  'getState',
  'setState',
  'getData',
  'setData',
  'setRefresh',
  'refreshNow',
  'reconcile',
  'readFile',
  'sendPrompt',
  'runWorkflow',
  'confirmAsk',
  'ask',
  'dataTimes',
  'adopt',
  'renameAgent',
  'calls',
  'answer'
] as const
export type HubMiniAppMethod = (typeof HUB_MINIAPP_METHODS)[number]

/** An app as the other side sees it: its chat's server flipped (as a routine's chat target), its creator's agent mapped. */
function mapApp<T extends Pick<PinnedMiniApp, 'chatId' | 'peer' | 'createdBy'>>(
  a: T,
  rn: (n: string) => string,
  theirs: string,
  mine: string
): T {
  const { peer: _p, ...rest } = a
  const peer = a.chatId ? flipPeer(a.peer, theirs, mine) : undefined
  return {
    ...rest,
    ...(peer !== undefined ? { peer } : {}),
    ...(a.createdBy ? { createdBy: { ...a.createdBy, agent: rn(a.createdBy.agent) } } : {})
  } as T
}

export const hubAppToLocal = (a: PinnedMiniApp, hubLabel: string, you: string): PinnedMiniApp =>
  mapApp(a, (n) => hubToLocalName(n, hubLabel, you), hubLabel, you)

export const localPinToHub = (p: MiniAppPinInput, hubLabel: string, you: string): MiniAppPinInput =>
  mapApp({ ...p, chatId: p.chatId ?? null }, (n) => localToHubName(n, hubLabel, you), you, hubLabel)

/** The bridge calls the hub relays to the server that has an app's chat. */
export const HUB_RELAYED_APP_CALLS = ['readFile', 'confirmAsk', 'ask'] as const
export type HubRelayedAppCall = (typeof HUB_RELAYED_APP_CALLS)[number]
export interface HubAppCall {
  id: string
  method: HubRelayedAppCall
  /** The bridge call's one argument, in the hub's names (ids are the same on both servers). */
  arg: Record<string, unknown>
}

/**
 * `POST /api/peer/nightshift/call`: a paired server's Night Shift panel and Inbox reports on the hub's shift. The panel's
 * `nightShift:*` methods, and the reports (each card's outcome read on the hub) with their archive, delete and Undo.
 */
export const HUB_NIGHT_METHODS = [
  'get',
  'save',
  'startNow',
  'stop',
  'allowMore',
  'retry',
  'reports',
  'archive',
  'remove',
  'restore'
] as const
export type HubNightMethod = (typeof HUB_NIGHT_METHODS)[number]
