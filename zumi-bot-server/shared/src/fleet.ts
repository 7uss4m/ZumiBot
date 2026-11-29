// Fleet view: what each server's page reports to the desktop shell, and what the shell relays to the home server's page.
// The shell checks only the envelope; entries, chats and agents stay opaque JSON so versions can differ page to page.
import { parseIslandOpenTarget, type IslandOpenTarget } from './island'

export const FLEET_V = 1
export const FLEET_CAPS = { entries: 100, reportBytes: 2_000_000, entryBytes: 256_000, answerBytes: 64_000, keyChars: 300 } as const

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

export interface FleetCounts {
  waiting: number
  unread: boolean
  running: boolean
  newMessages: boolean
}
export interface FleetReport {
  v: number
  counts: FleetCounts
  waiting: Json[]
  chats: Json[]
  agents: Json[]
}
export interface FleetServerItems {
  serverId: string
  label: string
  v: number
  count: number
  entries: Json[]
  chats: Json[]
  agents: Json[]
}
/** A report past a cap: only the count travels, and the page shows an "Open on <label>" line. */
export interface FleetServerUnusable {
  serverId: string
  label: string
  v: number
  count: number
  unusable: 'size'
}
export type FleetWaiting = FleetServerItems | FleetServerUnusable
export type FleetAnswerResult = { ok: true } | { ok: false; error: string }
export type FleetOpenTarget =
  | { kind: 'chat'; target: IslandOpenTarget }
  | { kind: 'run'; workflowId: string; runId: string }
  | { kind: 'todo'; todoId: string }
  | { kind: 'inbox' } // an "Open on <label> →" line: the owner opens its own Inbox

/** What the page gets from the shell, as an optional member of `DesktopBridge`. */
export interface FleetBridge {
  report(r: FleetReport): void
  onWaiting(cb: (others: FleetWaiting[]) => void): () => void
  answer(serverId: string, key: string, answer: Json): Promise<FleetAnswerResult>
  onAnswer(cb: (key: string, answer: unknown) => Promise<FleetAnswerResult>): () => void
  open(serverId: string, target: FleetOpenTarget): void
  onOpen(cb: (target: FleetOpenTarget) => void): () => void
  /** The page needs it for the Settings label rule; not in the spec's list, added for it. */
  onServerCount(cb: (n: number) => void): () => void
}

const ID_MAX = 200
const CONTROL = /[\u0000-\u001f\u007f]/

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: string[]): boolean => {
  const own = Object.keys(o)
  return own.length === keys.length && keys.every((k) => k in o)
}
const id = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= ID_MAX

// Bounds on the walk, since the value comes from a page and the walk runs on the shell's main thread. 2M nodes is twice
// what a report at the 2 MB cap can hold (about 2 bytes per scalar); 64 levels is far deeper than any entry is.
const WALK_MAX_NODES = 2_000_000
const WALK_MAX_DEPTH = 64

/**
 * Plain JSON, each object visited once. A repeated reference is refused, not just a cycle: structured clone keeps shared
 * references, and a DAG of them is a tiny message that expands exponentially in this walk and in JSON.stringify.
 */
function isPlain(v: unknown, seen: Set<object>, budget: { left: number }, depth: number): boolean {
  if (--budget.left < 0 || depth > WALK_MAX_DEPTH) return false
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (typeof v !== 'object' || seen.has(v)) return false
  seen.add(v)
  if (Array.isArray(v)) {
    // Checked before the loop: a sparse array keeps its huge length through structured clone.
    if (v.length > budget.left) return false
    for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i) || !isPlain(v[i], seen, budget, depth + 1)) return false
    return true
  }
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return false
  for (const x of Object.values(v)) if (!isPlain(x, seen, budget, depth + 1)) return false
  return true
}

/** Bytes of JSON.stringify, or null when the value is not plain JSON (non-finite number, cycle, shared reference, Date, Map, class instance, function, too big or deep). Never throws. */
export function jsonBytes(v: unknown): number | null {
  try {
    if (!isPlain(v, new Set(), { left: WALK_MAX_NODES }, 0)) return null
    const s = JSON.stringify(v)
    // TextEncoder, not Buffer: this runs in the browser too.
    return s === undefined ? null : new TextEncoder().encode(s).length
  } catch {
    // A getter that throws, say.
    return null
  }
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function checkCounts(v: unknown): FleetCounts | null {
  if (!isObject(v) || !exactKeys(v, ['waiting', 'unread', 'running', 'newMessages'])) return null
  const { waiting, unread, running, newMessages } = v
  if (!count(waiting) || typeof unread !== 'boolean' || typeof running !== 'boolean' || typeof newMessages !== 'boolean') return null
  return { waiting, unread, running, newMessages }
}

/** Envelope only: entries, chats and agents stay opaque. oversize: past any cap, relayed as `unusable: 'size'`. */
export function checkFleetReport(raw: unknown): { report: FleetReport; oversize: boolean } | null {
  if (!isObject(raw) || !exactKeys(raw, ['v', 'counts', 'waiting', 'chats', 'agents'])) return null
  const { v, waiting, chats, agents } = raw
  if (typeof v !== 'number' || !Number.isInteger(v)) return null
  const counts = checkCounts(raw.counts)
  if (!counts || !Array.isArray(waiting) || !Array.isArray(chats) || !Array.isArray(agents)) return null
  const report: FleetReport = { v, counts, waiting: waiting as Json[], chats: chats as Json[], agents: agents as Json[] }
  // Plain JSON is not a cap: a Date or NaN anywhere refuses the whole report.
  const total = jsonBytes(report)
  if (total === null) return null
  let oversize = total > FLEET_CAPS.reportBytes || waiting.length > FLEET_CAPS.entries
  if (!oversize) oversize = waiting.some((e) => (jsonBytes(e) ?? 0) > FLEET_CAPS.entryBytes)
  return { report, oversize }
}

export function checkFleetKey(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length >= 1 && raw.length <= FLEET_CAPS.keyChars && !CONTROL.test(raw) ? raw : null
}

export function checkFleetAnswer(raw: unknown): Json | null {
  const n = jsonBytes(raw)
  return n !== null && n <= FLEET_CAPS.answerBytes ? (raw as Json) : null
}

export function parseFleetOpenTarget(raw: unknown): FleetOpenTarget | null {
  if (!isObject(raw)) return null
  switch (raw.kind) {
    case 'inbox':
      return exactKeys(raw, ['kind']) ? { kind: 'inbox' } : null
    case 'todo':
      return exactKeys(raw, ['kind', 'todoId']) && id(raw.todoId) ? { kind: 'todo', todoId: raw.todoId } : null
    case 'run':
      return exactKeys(raw, ['kind', 'workflowId', 'runId']) && id(raw.workflowId) && id(raw.runId)
        ? { kind: 'run', workflowId: raw.workflowId, runId: raw.runId }
        : null
    case 'chat': {
      if (!exactKeys(raw, ['kind', 'target'])) return null
      const target = parseIslandOpenTarget(raw.target)
      return target ? { kind: 'chat', target } : null
    }
    default:
      return null
  }
}
