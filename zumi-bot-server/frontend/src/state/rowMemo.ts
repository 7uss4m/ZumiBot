// What a chat's drawn rows depend on, so a key typed or a word streamed redraws only the rows it changes
// (docs/architecture/ui.md, long chats). A prop these do not know is compared strictly: forgetting one costs a redraw, never
// a stale row.
import type { AgentItem } from './messageGroups'

type AnyFn = (...args: never[]) => unknown

/**
 * Gives each function in an object one lasting identity that calls the latest one, so a parent's fresh closures do not redraw
 * what they are passed to. For event handlers only: a function whose answer is drawn must keep its own identity.
 * One per component (a ref), called on each render.
 */
export function stableHandlers(): <T extends object>(next: T) => T {
  let latest: Record<string, unknown> = {}
  const kept = new Map<string, AnyFn>()
  return <T extends object>(next: T): T => {
    latest = next as object as Record<string, unknown>
    const out = { ...latest }
    for (const key of Object.keys(out)) {
      if (typeof out[key] !== 'function') continue
      let fn = kept.get(key)
      if (!fn) {
        fn = (...args) => {
          const now = latest[key]
          return typeof now === 'function' ? (now as AnyFn)(...args) : undefined
        }
        kept.set(key, fn)
      }
      out[key] = fn
    }
    return out as T
  }
}

const isPlain = (v: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** Whether two values are the same, looking `depth` levels into lists, sets, maps and plain objects. */
export function same(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true
  if (depth <= 0 || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i], depth - 1))
  if (a instanceof Set || b instanceof Set)
    return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every((v) => b.has(v))
  if (a instanceof Map || b instanceof Map)
    return a instanceof Map && b instanceof Map && a.size === b.size && [...a].every(([k, v]) => b.has(k) && same(v, b.get(k), depth - 1))
  if (!isPlain(a) || !isPlain(b)) return false
  return sameKeys(a, b, (_, x, y) => same(x, y, depth - 1))
}

function sameKeys(a: object, b: object, eq: (key: string, x: unknown, y: unknown) => boolean): boolean {
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  const keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && eq(k, x[k], y[k]))
}

/** Props that hold the same: enough depth for a meta copied with one field set, or a list or set built again on each render. */
export const sameProps = (a: object, b: object): boolean => sameKeys(a, b, (_, x, y) => same(x, y, 2))

/** The parts of MessageHandlers whose answers are drawn; every other key is an action, compared by identity. */
interface DrawnHandlers {
  reactions: Record<string, string[]>
  resendOf: (itemId: string) => string | null
  revertOf?: (itemId: string) => unknown
  busy: ReadonlySet<string>
  rate?: { byItem: ReadonlyMap<string, unknown>; onRate: unknown }
  remind?: { chatId: string; byItem: ReadonlyMap<string, unknown>; onOpen?: unknown }
  onReply?: unknown
  onFork?: unknown
  readOnly?: boolean
}

type ByItem = { byItem: ReadonlyMap<string, unknown> }

/** Whether a row holding these items draws the same buttons, reactions and chips with either set of handlers. */
export function sameHandlers(a: DrawnHandlers | undefined, b: DrawnHandlers | undefined, items: readonly AgentItem[]): boolean {
  if (a === b) return true
  if (!a || !b) return false
  // Only a reply has any of these.
  const ids = items.filter((i) => i.type === 'assistant').map((i) => i.id)
  return sameKeys(a, b, (key, x, y) => {
    switch (key) {
      case 'reactions':
        return ids.every((id) => same(a.reactions[id], b.reactions[id], 1))
      case 'resendOf':
        return ids.every((id) => a.resendOf(id) === b.resendOf(id))
      case 'revertOf':
        return ids.every((id) => same(a.revertOf?.(id), b.revertOf?.(id), 1))
      case 'busy':
        return ids.every((id) => [`fork:${id}`, `resend:${b.resendOf(id) ?? ''}`].every((mark) => a.busy.has(mark) === b.busy.has(mark)))
      case 'rate':
      case 'remind':
        if (!x || !y) return x === y
        return sameKeys(x, y, (k, p, q) =>
          k === 'byItem' ? ids.every((id) => same((x as ByItem).byItem.get(id), (y as ByItem).byItem.get(id), 2)) : p === q
        )
      default:
        return x === y
    }
  })
}

interface DrawnGroup {
  items: AgentItem[]
  handlers?: DrawnHandlers
}

/** Cards that read the chat itself: whether it runs, and what a refused command's Allow card or a suggested rule needs. */
const readsChat = (i: AgentItem): boolean => i.type === 'approval' || (i.type === 'tool' && i.blockedBy === 'classifier')

/** Whether an agent group (or a lone item of one) draws the same with either props. */
export function sameGroup(a: DrawnGroup, b: DrawnGroup): boolean {
  if (!same(a.items, b.items, 1)) return false
  const cards = b.items.some(readsChat)
  return sameKeys(a, b, (key, x, y) => {
    switch (key) {
      case 'items':
        return true
      case 'handlers':
        return sameHandlers(a.handlers, b.handlers, b.items)
      case 'chatRunning':
      case 'allow':
        return !cards || x === y
      default:
        // miniApp and whiteboard are small objects of plain values.
        return same(x, y, 1)
    }
  })
}
