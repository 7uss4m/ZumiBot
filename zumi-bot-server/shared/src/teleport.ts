import type { ChatItem, ChatMeta } from './types'
import { ZUMI_BOT_NAME } from './zumiBot'

export const TELEPORT_V = 1
export const TELEPORT_CAPS = {
  partBytes: 8 * 1024 * 1024,
  haves: 1000,
  ignoredFiles: 200,
  ignoredBytes: 5 * 1024 * 1024,
  programs: 40,
  idleMs: 900_000
} as const
export interface FolderState {
  head: string | null
  branch: string | null
  index: string
  tree: string
  root: string
}
export interface TeleportMark {
  state: 'offered' | 'moving' | 'unsure' | 'away' | 'here'
  id: string
  peer: { id: string; label: string; url: string | null; dir: 'out' | 'in' }
  at: number
  home?: FolderState
  ignored?: string[]
  problem?: TeleportProblem
  /** The mark an away chat had before it left (it came from a third server), put back when it returns. */
  back?: TeleportMark
}
/** Why a move did not happen: the only words one server may tell the other. */
export const TELEPORT_PROBLEMS = {
  changed: 'Files changed while the chat was moving. Try again.',
  history: 'The incoming history is incomplete.',
  damaged: 'The chat did not arrive whole. Try again.',
  disk: 'Not enough free disk space for this chat.',
  noRepo: 'The other server has no copy of this repository.',
  newer: 'The other server has newer messages in its own copy of this chat.',
  busy: 'The chat is running. Wait for it to finish.',
  notThere: 'The chat is no longer there to bring back.',
  refused: 'This chat cannot be moved right now.',
  notAllowed: 'The other server does not allow chats to be moved. Turn it on in its Settings › Peers.',
  version: 'The two servers run different ZumiBot versions. Update both and try again.',
  unreachable: 'The other server did not answer.',
  cancelled: 'The move was cancelled.',
  failed: 'The move did not work. Nothing was changed here.'
} as const
export type TeleportProblem = keyof typeof TELEPORT_PROBLEMS
export const isProblem = (x: unknown): x is TeleportProblem => typeof x === 'string' && Object.hasOwn(TELEPORT_PROBLEMS, x)
export interface TeleportTarget {
  id: string
  label: string
  dir: 'out' | 'in'
  state: 'ok' | 'unreachable' | 'revoked' | 'version'
}
export interface TeleportOptions {
  refusal: string | null
  targets: TeleportTarget[]
}
export type TeleportStep = 'packing' | 'sending' | 'receiving' | 'placing'
export type TeleportProgress =
  { chatId: string; step: TeleportStep; done?: number; total?: number } | { chatId: string; end: true; problem?: TeleportProblem }
export const TELEPORT_TEXT = {
  locked: 'This chat is moving or lives on another server.',
  owned: 'Only ordinary single chats can move.',
  builtIn: 'Zumi Bot cannot move to another server.',
  busy: 'Wait for this chat to finish before moving it.',
  side: 'Wait for the side question to be answered before moving this chat.',
  paused: 'Resume or stop this paused chat before moving it.',
  waiting: 'Clear pending messages and waits before moving this chat.',
  goal: 'Stop the running goal before moving this chat.',
  midMerge: 'Finish the merge, rebase, cherry-pick, revert or bisect before moving this chat.',
  changed: 'Files changed while the chat was moving. Try again.',
  history: 'The incoming history is incomplete.',
  damaged: 'The chat did not arrive whole. Try again.',
  disk: 'Not enough free disk space for this chat.',
  fileName: 'A file name in this chat cannot be stored on another machine.'
} as const
export const isLocked = (m: Pick<ChatMeta, 'teleport'>): boolean => !!m.teleport && ['moving', 'unsure', 'away'].includes(m.teleport.state)
export function teleportRefusal(m: ChatMeta): string | null {
  if (isLocked(m)) return TELEPORT_TEXT.locked
  if (m.group || m.asked || m.embed || m.channel || m.invite || m.autopilot || m.attempt || m.workflow || m.workflowTest || m.cardComments)
    return TELEPORT_TEXT.owned
  if (m.agentName === ZUMI_BOT_NAME) return TELEPORT_TEXT.builtIn
  if (m.inFlight || m.compacting) return TELEPORT_TEXT.busy
  if (m.pause || m.held || m.pauseCap) return TELEPORT_TEXT.paused
  if (m.tasks?.length || m.steering?.length || m.later?.length || m.resume) return TELEPORT_TEXT.waiting
  if (m.goal?.status === 'working') return TELEPORT_TEXT.goal
  return null
}
export const CARRIED_KEYS = [
  'private',
  'agentName',
  'title',
  'titlePending',
  'createdAt',
  'updatedAt',
  'reactions',
  'sessionId',
  'sessionEngine',
  'next',
  'compact',
  'context',
  'model',
  'modelByHand',
  'permissionMode',
  'effort',
  'handoff',
  'muted',
  'voice',
  'forkedFrom',
  'suggested',
  'coach',
  'check',
  'replyAt',
  'failedAt',
  'seenAt',
  'pr'
] as const satisfies readonly (keyof ChatMeta)[]
export type CarriedMeta = Pick<ChatMeta, (typeof CARRIED_KEYS)[number]>
export function carriedMeta(meta: ChatMeta, claude: boolean): CarriedMeta {
  const out = Object.fromEntries(CARRIED_KEYS.filter((k) => Object.hasOwn(meta, k)).map((k) => [k, meta[k]])) as unknown as CarriedMeta
  if (!claude || meta.sessionEngine) {
    out.sessionId = null
    delete out.sessionEngine
    out.next = { seed: true }
  }
  return out
}
export type CheckKind =
  | 'noRepo'
  | 'newerThere'
  | 'runningThere'
  | 'version'
  | 'disk'
  | 'noAgent'
  | 'agentBroken'
  | 'noCli'
  | 'signedOut'
  | 'program'
  | 'vaultItem'
  | 'mcpServer'
  | 'skill'
  | 'modules'
  | 'lfs'
  | 'submodule'
  | 'nestedRepo'
  | 'history'
  | 'filesStay'
  | 'processes'
export interface CheckLine {
  kind: CheckKind
  name?: string
}
export interface TeleportReport {
  blocks: CheckLine[]
  warnings: CheckLine[]
  folder: string | null
  needsFolder?: true
  bytes: number
}
export interface IgnoredFile {
  path: string
  bytes: number
}
/** What the dialog shows. pending: the other server collects the chat itself, and checks then. */
export interface TeleportCheck extends TeleportReport {
  ignored: IgnoredFile[]
  more: boolean
  pending?: true
}
export interface TeleportFacts {
  agent: string
  engine: string
  kind: 'repo' | 'scratch' | 'none'
  homeRel: string | null
  roots: string[]
  commits: string[]
  branch: string | null
  programs: string[]
  vaultItems: string[]
  mcpServers: string[]
  skills: string[]
  modules: boolean
  lfs: boolean
  submodules: string[]
  nested: string[]
  items: { count: number; lastId: string | null }
  bytes: number
  history: boolean
  processes: number
}
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const exact = (x: Record<string, unknown>, keys: string[], optional: string[] = []): boolean =>
  keys.every((k) => Object.hasOwn(x, k)) && Object.keys(x).every((k) => keys.includes(k) || optional.includes(k))
const str = (x: unknown): x is string => typeof x === 'string' && x.length <= 4096 && !x.includes('\0')
const count = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0
const strings = (x: unknown, cap = 1000): x is string[] => Array.isArray(x) && x.length <= cap && x.every(str)
const sha = (x: unknown): x is string => typeof x === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x)
export const safeRelative = (x: string): boolean =>
  !!x && !/^(?:[\\/]|[A-Za-z]:)/.test(x) && !x.split(/[\\/]/).some((s) => s === '..' || s === '.' || s === '') && !x.includes('\0')
const haves = (x: unknown): x is string[] => strings(x, TELEPORT_CAPS.haves) && x.every(sha)
const ignored = (x: unknown): x is string[] => strings(x, TELEPORT_CAPS.ignoredFiles) && x.every(safeRelative)
export function checkFacts(x: unknown): TeleportFacts | null {
  if (
    !object(x) ||
    !exact(x, [
      'agent',
      'engine',
      'kind',
      'homeRel',
      'roots',
      'commits',
      'branch',
      'programs',
      'vaultItems',
      'mcpServers',
      'skills',
      'modules',
      'lfs',
      'submodules',
      'nested',
      'items',
      'bytes',
      'history',
      'processes'
    ])
  )
    return null
  if (
    !str(x.agent) ||
    !str(x.engine) ||
    !['repo', 'scratch', 'none'].includes(String(x.kind)) ||
    !(x.homeRel === null || (str(x.homeRel) && safeRelative(x.homeRel))) ||
    !(x.branch === null || str(x.branch))
  )
    return null
  if (
    !haves(x.roots) ||
    !haves(x.commits) ||
    !strings(x.programs, 40) ||
    !['vaultItems', 'mcpServers', 'skills', 'submodules', 'nested'].every((k) => strings(x[k]))
  )
    return null
  if (
    !['modules', 'lfs', 'history'].every((k) => typeof x[k] === 'boolean') ||
    !count(x.bytes) ||
    !count(x.processes) ||
    !object(x.items) ||
    !exact(x.items, ['count', 'lastId']) ||
    !count(x.items.count) ||
    !(x.items.lastId === null || str(x.items.lastId))
  )
    return null
  return structuredClone(x) as unknown as TeleportFacts
}
const kinds: CheckKind[] = [
  'noRepo',
  'newerThere',
  'runningThere',
  'version',
  'disk',
  'noAgent',
  'agentBroken',
  'noCli',
  'signedOut',
  'program',
  'vaultItem',
  'mcpServer',
  'skill',
  'modules',
  'lfs',
  'submodule',
  'nestedRepo',
  'history',
  'filesStay',
  'processes'
]
export function checkReport(x: unknown): TeleportReport | null {
  const lines = (v: unknown): boolean =>
    Array.isArray(v) &&
    v.length <= 1000 &&
    v.every((a) => object(a) && exact(a, ['kind'], ['name']) && kinds.includes(a.kind as CheckKind) && (!('name' in a) || str(a.name)))
  if (
    !object(x) ||
    !exact(x, ['blocks', 'warnings', 'folder', 'bytes'], ['needsFolder']) ||
    !lines(x.blocks) ||
    !lines(x.warnings) ||
    !(x.folder === null || str(x.folder)) ||
    !count(x.bytes) ||
    ('needsFolder' in x && x.needsFolder !== true)
  )
    return null
  return structuredClone(x) as unknown as TeleportReport
}
const ident = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(x)
export interface PackBody {
  v: number
  id: string
  chatId: string
  haves: string[]
  ignored: string[]
}
export function checkPackBody(x: unknown): PackBody | null {
  return object(x) &&
    exact(x, ['v', 'id', 'chatId', 'haves', 'ignored']) &&
    x.v === TELEPORT_V &&
    ident(x.id) &&
    ident(x.chatId) &&
    haves(x.haves) &&
    ignored(x.ignored)
    ? (structuredClone(x) as unknown as PackBody)
    : null
}
export interface CommitBody {
  v: number
  sha256: string
  folder: string | null
}
export function checkCommitBody(x: unknown): CommitBody | null {
  return object(x) &&
    exact(x, ['v', 'sha256', 'folder']) &&
    x.v === TELEPORT_V &&
    typeof x.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(x.sha256) &&
    (x.folder === null || str(x.folder))
    ? { v: x.v, sha256: x.sha256, folder: x.folder }
    : null
}
export interface Offer {
  chatId: string
  at: number
  ignored: string[]
}
export function checkOffers(x: unknown): Offer[] | null {
  return object(x) &&
    exact(x, ['v', 'offers']) &&
    x.v === TELEPORT_V &&
    Array.isArray(x.offers) &&
    x.offers.length <= 1000 &&
    x.offers.every((a) => object(a) && exact(a, ['chatId', 'at', 'ignored']) && ident(a.chatId) && count(a.at) && ignored(a.ignored))
    ? (structuredClone(x.offers) as Offer[])
    : null
}
/** A transfer as the owner tells it. */
export interface TransferState {
  v: number
  state: 'receiving' | 'placing' | 'packing' | 'ready' | 'claimed' | 'done' | 'cancelled'
  size?: number
  sha256?: string
  problem?: TeleportProblem
}
const STATES = ['receiving', 'placing', 'packing', 'ready', 'claimed', 'done', 'cancelled']
export function checkTransferState(x: unknown): TransferState | null {
  return object(x) &&
    exact(x, ['v', 'state'], ['size', 'sha256', 'problem']) &&
    x.v === TELEPORT_V &&
    STATES.includes(x.state as string) &&
    (x.size === undefined || count(x.size)) &&
    (x.sha256 === undefined || (typeof x.sha256 === 'string' && /^[a-f0-9]{64}$/.test(x.sha256))) &&
    (x.problem === undefined || isProblem(x.problem))
    ? (structuredClone(x) as unknown as TransferState)
    : null
}
export interface FactsAnswer {
  facts: TeleportFacts
  ignored: IgnoredFile[]
  more: boolean
}
export function checkFactsAnswer(x: unknown): FactsAnswer | null {
  if (!object(x) || !exact(x, ['v', 'facts', 'ignored', 'more']) || x.v !== TELEPORT_V || typeof x.more !== 'boolean') return null
  const facts = checkFacts(x.facts)
  const list = x.ignored
  if (!facts || !Array.isArray(list) || list.length > TELEPORT_CAPS.ignoredFiles) return null
  if (!list.every((f) => object(f) && exact(f, ['path', 'bytes']) && str(f.path) && safeRelative(f.path) && count(f.bytes))) return null
  return { facts, ignored: structuredClone(list) as IgnoredFile[], more: x.more }
}
export function checkCheckAnswer(x: unknown): { report: TeleportReport; haves: string[] } | null {
  if (!object(x) || !exact(x, ['v', 'report', 'haves']) || x.v !== TELEPORT_V || !haves(x.haves)) return null
  const report = checkReport(x.report)
  return report ? { report, haves: [...x.haves] } : null
}
export function rewriteRoot(items: ChatItem[], from: string, to: string): ChatItem[] {
  const windows = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)
  const cross = windows(from) !== windows(to)
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v !== from && !(v.startsWith(from) && /[\\/]/.test(v.charAt(from.length)))) return v
      const tail = v.slice(from.length)
      return to + (cross ? tail.replace(/[\\/]/g, windows(to) ? '\\' : '/') : tail)
    }
    if (Array.isArray(v)) return v.map(walk)
    if (object(v)) return Object.fromEntries(Object.entries(v).map(([k, a]) => [k, walk(a)]))
    return v
  }
  return items.map((i) =>
    i.type === 'tool'
      ? (walk(i) as ChatItem)
      : i.type === 'notice' && i.changes
        ? { ...i, changes: walk(i.changes) as typeof i.changes }
        : i
  )
}
export function movedNoteText(n: { from: string; to: string }): string {
  const folder =
    n.from === n.to ? `The folder is still ${n.to}.` : `The folder was ${n.from} and is now ${n.to}. Use ${n.to} for every earlier path.`
  return `This chat now runs on another machine. ${folder} Processes started before are not running here.`
}
