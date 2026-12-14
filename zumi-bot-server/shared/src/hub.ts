// The primary peer (hub): one paired server, marked mine, that holds the board (and later workflows, routines, apps and
// missions) for this one. The wire shapes both sides check, the Settings view and the name mapping between the hub's
// names and this server's. Design: docs/superpowers/specs/2026-12-14-primary-peer-hub-design.md; doc: docs/architecture/hub.md.
import type { TodoBoard, TodoItem } from './todos'
import { renameTodoItem } from './todos'

/** The hub API's own version, beside `PEER_V`: a hub that answers another one is `unsupported`. */
export const HUB_V = 1

export const HUB_MODULE_KEYS = ['board', 'workflows', 'routines', 'apps', 'missions'] as const
export type HubModule = (typeof HUB_MODULE_KEYS)[number]
export type HubModules = Record<HubModule, boolean>
export const HUB_MODULES_DEFAULT: HubModules = { board: true, workflows: true, routines: true, apps: true, missions: true }
/** What this version serves over the hub API; the others are kept local whatever the switches say. */
export const HUB_SERVED: readonly HubModule[] = ['board']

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

/** `POST /api/peer/todos/call`. The args are checked again by the same validators as the hub's own RPC handlers. */
export interface HubCallBody {
  v: number
  method: HubBoardMethod
  args: unknown[]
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

export function checkHubCallBody(v: unknown): HubCallBody | null {
  if (!isObject(v) || !keysOk(v, ['v', 'method', 'args'])) return null
  if (typeof v.v !== 'number' || !(HUB_BOARD_METHODS as readonly string[]).includes(v.method as string)) return null
  if (!Array.isArray(v.args) || v.args.length > 4) return null
  return { v: v.v, method: v.method as HubBoardMethod, args: [...v.args] }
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
