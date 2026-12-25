// Peer asks: agents on one server asking agents on another paired server. The wire shapes both sides check, the handle
// parser and the Settings view types. Validators take untyped JSON and return a fresh, typed copy or null.
import { isUserOnlyAgent } from './engine'
import type { AgentSummary } from './types'
import { ZUMI_BOT_NAME } from './zumiBot'
import { ASK_MAX_HOPS, ASK_MESSAGE_MAX, ASK_REPLY_MAX, ASK_SIDE_QUESTION_MAX } from './agentAsk'

export const PEER_V = 1
export const PEER_CAPS = {
  peers: 9,
  invites: 3,
  inviteMs: 600_000,
  // 20 000 non-Latin chars are 3 bytes each in UTF-8, plus JSON escaping, so a valid ask can pass 64 KB.
  bodyBytes: 160_000,
  waitS: 25,
  idleMs: 600_000,
  retryMaxMs: 30_000,
  giveUpMs: 600_000,
  dailyAsks: 20,
  labelMax: 24
} as const

// Field caps of the validators; bodies are small, so each string gets its own bound.
const ID_MAX = 64
const NAME_MAX = 100
const TITLE_MAX = 200
/** The longest chat title a body carries; the asker cuts to it. */
export const PEER_TITLE_MAX = TITLE_MAX
const DESC_MAX = 500
const SERVER_LABEL_MAX = 60
const CHAIN_ENTRY_MAX = 200
const AGENTS_MAX = 200
const CONTROL = /[\u0000-\u001f\u007f]/

export type PeerState = 'working' | 'waiting' | 'done' | 'stopped' | 'failed' | 'limited' | 'busy'
export type PeerRefusalKey =
  'unknown' | 'notExposed' | 'inChain' | 'tooDeep' | 'busy' | 'broken' | 'unattended' | 'cap' | 'declined' | 'restarted' | 'noConversation'

const STATES: readonly PeerState[] = ['working', 'waiting', 'done', 'stopped', 'failed', 'limited', 'busy']
const REFUSALS: readonly PeerRefusalKey[] = [
  'unknown',
  'notExposed',
  'inChain',
  'tooDeep',
  'busy',
  'broken',
  'unattended',
  'cap',
  'declined',
  'restarted',
  'noConversation'
]

export interface PeerAgent {
  name: string
  description: string
  color: string | null
  icon: string | null
}
export interface PeerAskBody {
  v: number
  askId: string
  agent: string
  message: string
  from: { agent: string; chatKey: string; chatId?: string; chatTitle?: string }
  chain: string[]
  auto?: true
}
export interface PeerSideBody {
  v: number
  sideId: string
  agent: string
  question: string
  from: { agent: string; chatKey: string }
}
export interface PeerPoll {
  v: number
  bootId: string
  state: PeerState
  pending: number
  reply?: string
  resetsAt?: number
  chatId: string
  refusal?: PeerRefusalKey
}
export interface PeerPairBody {
  v: number
  code: string
  serverId: string
  label: string
}
export interface PeerPairAnswer {
  v: number
  serverId: string
  token: string
  agents: PeerAgent[]
}

/** A server that may ask this one, as Settings shows it. */
export interface PeerInboundView {
  id: string
  label: string
  mine: boolean
  teleport: boolean // it may move chats here and read back the ones it moved (teleport.md); only while mine
  agents: string[]
  auto: boolean
  sendWithoutOk: boolean
  dailyCap: number
  lastUsedAt: number | null
}
/** A server this one may ask. `revoked`: it answered 401; `version`: the protocol versions differ. */
export interface PeerOutboundView {
  id: string
  label: string
  url: string
  mine: boolean
  teleport: boolean // chats offered there may move here by themselves (teleport.md); only while mine
  agents: PeerAgent[]
  agentsAt: number | null
  state: 'ok' | 'unreachable' | 'revoked' | 'version'
}
/**
 * The agents a server may expose to a paired one: loadable, never Zumi Bot, never a remote agent (its message would leave this
 * machine again). The server filters every list with this; the page only offers it.
 */
export const exposableAgentNames = (agents: readonly AgentSummary[]): string[] =>
  agents.filter((a) => a.error === null && a.name !== ZUMI_BOT_NAME && a.name.length <= NAME_MAX && !isUserOnlyAgent(a)).map((a) => a.name)

/** What Settings may change on an inbound peer; the server checks every key. */
export interface PeerInboundPatch {
  label?: string
  teleport?: boolean
  mine?: boolean
  agents?: string[]
  auto?: boolean
  sendWithoutOk?: boolean
  dailyCap?: number
}
/** What Settings may change on an outbound peer. */
export interface PeerOutboundPatch {
  label?: string
  teleport?: boolean
  mine?: boolean
}
/** The daily ask cap's bounds (an integer). */
export const PEER_DAILY_CAP_MAX = 1000
export interface PeersView {
  serverId: string
  ownerAllowed: boolean
  inbound: PeerInboundView[]
  outbound: PeerOutboundView[]
  invites: { expiresAt: number }[]
  /** The hub this server uses (docs/architecture/hub.md); absent on a server built without it. */
  hub?: import('./hub').HubView
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** Required keys all present, optional ones allowed, nothing else. */
const keysOk = (o: Record<string, unknown>, required: string[], optional: string[] = []): boolean => {
  const own = Object.keys(o)
  return required.every((k) => k in o) && own.every((k) => required.includes(k) || optional.includes(k))
}
const str = (v: unknown, min: number, max: number): v is string =>
  typeof v === 'string' && v.length >= min && v.length <= max && !CONTROL.test(v)
// An id travels in URLs, so it takes no spaces or slashes.
const ID_RE = new RegExp(`^[A-Za-z0-9_-]{1,${ID_MAX}}$`)
const idStr = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v)
const version = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const hex = (v: unknown, n: number): v is string => typeof v === 'string' && v.length === n && /^[0-9a-f]+$/.test(v)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
// Question and message text may hold newlines, so no control-character check there.
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max

const LABEL_RE = new RegExp(`^[a-z0-9-]{1,${PEER_CAPS.labelMax}}$`)
export const isPeerLabel = (s: string): boolean => LABEL_RE.test(s)

/** Free text to a handle label: lowercase `[a-z0-9-]`, no edge or doubled dashes, at most `labelMax`. */
export function normalizePeerLabel(raw: string): string {
  const dashed = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
  const cut = dashed.replace(/^-+/, '').slice(0, PEER_CAPS.labelMax).replace(/-+$/, '')
  return isPeerLabel(cut) ? cut : 'peer'
}

/**
 * `@name@label` or `name@label`: split on the last `@`, label lowercased. No `@` is a local agent (label null); a trailing
 * `@` keeps an empty label, which matches no peer, so a typo never turns into a local ask.
 */
export function parsePeerHandle(raw: string): { name: string; label: string | null } {
  const t = raw.trim()
  const h = t.startsWith('@') ? t.slice(1) : t
  const i = h.lastIndexOf('@')
  if (i < 0) return { name: h, label: null }
  return { name: h.slice(0, i), label: h.slice(i + 1).toLowerCase() }
}

const B64URL_43 = /^[A-Za-z0-9_-]{43}$/
/** `<https origin>#<43-char base64url>`. The origin carries no path, query, credentials or default port. */
export function parsePairCode(code: string): { origin: string; secret: string } | null {
  if (typeof code !== 'string') return null
  const parts = code.split('#')
  if (parts.length !== 2) return null
  const [originPart, secret] = parts
  if (!B64URL_43.test(secret)) return null
  let u: URL
  try {
    u = new URL(originPart)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.origin.toLowerCase() !== originPart.toLowerCase()) return null
  return { origin: u.origin, secret }
}

function checkFrom(v: unknown, withChat: boolean): PeerAskBody['from'] | null {
  if (!isObject(v) || !keysOk(v, ['agent', 'chatKey'], withChat ? ['chatId', 'chatTitle'] : [])) return null
  if (!str(v.agent, 1, NAME_MAX) || !hex(v.chatKey, 32)) return null
  const out: PeerAskBody['from'] = { agent: v.agent, chatKey: v.chatKey }
  if ('chatId' in v) {
    if (!str(v.chatId, 1, TITLE_MAX)) return null
    out.chatId = v.chatId
  }
  if ('chatTitle' in v) {
    if (!str(v.chatTitle, 0, TITLE_MAX)) return null
    out.chatTitle = v.chatTitle
  }
  return out
}

export function checkPeerAskBody(x: unknown): PeerAskBody | null {
  if (!isObject(x) || !keysOk(x, ['v', 'askId', 'agent', 'message', 'from', 'chain'], ['auto'])) return null
  if (!version(x.v) || !idStr(x.askId) || !str(x.agent, 1, NAME_MAX) || !text(x.message, ASK_MESSAGE_MAX)) return null
  const from = checkFrom(x.from, true)
  if (!from) return null
  // The chain holds the askers so far, so it never exceeds the hop cap.
  if (!Array.isArray(x.chain) || x.chain.length > ASK_MAX_HOPS) return null
  if (!x.chain.every((e) => str(e, 1, CHAIN_ENTRY_MAX))) return null
  const out: PeerAskBody = { v: x.v, askId: x.askId, agent: x.agent, message: x.message, from, chain: [...(x.chain as string[])] }
  if ('auto' in x) {
    if (x.auto !== true) return null
    out.auto = true
  }
  return out
}

export function checkPeerSideBody(x: unknown): PeerSideBody | null {
  if (!isObject(x) || !keysOk(x, ['v', 'sideId', 'agent', 'question', 'from'])) return null
  if (!version(x.v) || !idStr(x.sideId) || !str(x.agent, 1, NAME_MAX) || !text(x.question, ASK_SIDE_QUESTION_MAX)) return null
  const from = checkFrom(x.from, false)
  if (!from) return null
  return { v: x.v, sideId: x.sideId, agent: x.agent, question: x.question, from: { agent: from.agent, chatKey: from.chatKey } }
}

export function checkPeerPoll(x: unknown): PeerPoll | null {
  if (!isObject(x) || !keysOk(x, ['v', 'bootId', 'state', 'pending', 'chatId'], ['reply', 'resetsAt', 'refusal'])) return null
  if (!version(x.v) || !idStr(x.bootId) || !count(x.pending) || !str(x.chatId, 0, TITLE_MAX)) return null
  if (typeof x.state !== 'string' || !STATES.includes(x.state as PeerState)) return null
  const out: PeerPoll = { v: x.v, bootId: x.bootId, state: x.state as PeerState, pending: x.pending, chatId: x.chatId }
  if ('reply' in x) {
    if (typeof x.reply !== 'string' || x.reply.length > ASK_REPLY_MAX) return null
    out.reply = x.reply
  }
  if ('resetsAt' in x) {
    if (typeof x.resetsAt !== 'number' || !Number.isFinite(x.resetsAt)) return null
    out.resetsAt = x.resetsAt
  }
  if ('refusal' in x) {
    if (typeof x.refusal !== 'string' || !REFUSALS.includes(x.refusal as PeerRefusalKey)) return null
    out.refusal = x.refusal as PeerRefusalKey
  }
  return out
}

// The code in a pair request is the secret half only: the owner already knows its own origin.
export function checkPeerPairBody(x: unknown): PeerPairBody | null {
  if (!isObject(x) || !keysOk(x, ['v', 'code', 'serverId', 'label'])) return null
  if (!version(x.v) || typeof x.code !== 'string' || !B64URL_43.test(x.code) || !hex(x.serverId, 16) || !str(x.label, 1, SERVER_LABEL_MAX))
    return null
  return { v: x.v, code: x.code, serverId: x.serverId, label: x.label }
}

// A newline and a tab are plain text; anything else (a bare `\r` above all) could end a line in a prompt.
const DESC_BAD = /[\u0000-\u0008\u000b-\u001f\u007f]/

function checkPeerAgent(x: unknown): PeerAgent | null {
  if (!isObject(x) || !keysOk(x, ['name', 'description', 'color', 'icon'])) return null
  const opt = (v: unknown): v is string | null => v === null || str(v, 0, NAME_MAX)
  if (
    !str(x.name, 1, NAME_MAX) ||
    !(typeof x.description === 'string' && x.description.length <= DESC_MAX && !DESC_BAD.test(x.description)) ||
    !opt(x.color) ||
    !opt(x.icon)
  )
    return null
  return { name: x.name, description: x.description, color: x.color, icon: x.icon }
}

/** What the owner answers to the agents list. */
export function checkPeerAgentsAnswer(x: unknown): { v: number; serverId: string; agents: PeerAgent[] } | null {
  if (!isObject(x) || !keysOk(x, ['v', 'serverId', 'agents'])) return null
  if (!version(x.v) || !hex(x.serverId, 16) || !Array.isArray(x.agents) || x.agents.length > AGENTS_MAX) return null
  const agents: PeerAgent[] = []
  for (const a of x.agents) {
    const c = checkPeerAgent(a)
    if (!c) return null
    agents.push(c)
  }
  return { v: x.v, serverId: x.serverId, agents }
}

export function checkPeerPairAnswer(x: unknown): PeerPairAnswer | null {
  if (!isObject(x) || !keysOk(x, ['v', 'serverId', 'token', 'agents'])) return null
  if (!version(x.v) || !hex(x.serverId, 16) || typeof x.token !== 'string' || !B64URL_43.test(x.token)) return null
  if (!Array.isArray(x.agents) || x.agents.length > AGENTS_MAX) return null
  const agents: PeerAgent[] = []
  for (const a of x.agents) {
    const c = checkPeerAgent(a)
    if (!c) return null
    agents.push(c)
  }
  return { v: x.v, serverId: x.serverId, token: x.token, agents }
}
