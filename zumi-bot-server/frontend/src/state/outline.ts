import type { OutlineRow } from '@zumibot/shared/outline'
import type { ChatItem } from '@zumibot/shared/types'
import { clock, dayKey, monthDay, monthDayYear } from './messageTime'

// The Outline panel's rules (docs/architecture/outline.md). The server's rows cover the items the page has not loaded; the
// loaded ones make their own (outlineRows), so a sent message or a streaming reply asks the server for nothing.

/** Every row of the chat, or null while the ones before the loaded items are not here yet. */
export function joinRows(server: readonly OutlineRow[] | null, loaded: readonly OutlineRow[], start: number): OutlineRow[] | null {
  if (start === 0) return [...loaded]
  return server === null ? null : [...server.filter((r) => r.at < start), ...loaded]
}

/** The server's rows are of another branch: at or past the first loaded row, they name another message. */
export function prefixStale(server: readonly OutlineRow[] | null, loaded: readonly OutlineRow[], start: number): boolean {
  if (server === null || loaded.length === 0) return false
  const next = server.find((r) => r.at >= start)
  return next !== undefined && (next.id !== loaded[0].id || next.at !== loaded[0].at)
}

/** The chat's list was replaced, not added to (another version, a reload): `first`, its first item before, is gone from it. */
export const listReplaced = (first: string | undefined, items: readonly ChatItem[]): boolean =>
  first !== undefined && !items.some((i) => i.id === first)

/**
 * The row for the part of the chat on screen. `reading`: the last user message above the reading line, of any sender; null:
 * the line is in what comes before the first loaded one, so the prompt is the last row before that message.
 */
export function activeRow(rows: readonly OutlineRow[], items: readonly ChatItem[], start: number, reading: string | null): string | null {
  const i = items.findIndex((x) => (reading === null ? x.type === 'user' : x.id === reading))
  const at = start + (i < 0 ? items.length : reading === null ? i - 1 : i)
  let active: OutlineRow | undefined
  for (const r of rows) {
    if (r.at > at) break
    active = r
  }
  return (active ?? rows[0])?.id ?? null
}

/** The last of `count` things, top to bottom, that starts at or above `line`; -1: none. Reads about log2(count) of them. */
export function lastAbove(count: number, top: (i: number) => number, line: number): number {
  let lo = -1
  let hi = count
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (top(mid) <= line) lo = mid
    else hi = mid
  }
  return lo
}

export interface OutlineDay {
  key: string
  label: string
  rows: { row: OutlineRow; time: string }[]
}

const DAY_MS = 86_400_000

/** The rows under their calendar days: `Today`, `Yesterday`, `Mar 4`, or `Mar 4, 2025` from another year. */
export function outlineDays(rows: readonly OutlineRow[], now: number, timeZone: string): OutlineDay[] {
  const today = dayKey(now, timeZone)
  const yesterday = dayKey(now - DAY_MS, timeZone)
  const days: OutlineDay[] = []
  for (const row of rows) {
    const key = dayKey(row.ts, timeZone)
    let day = days[days.length - 1]
    if (day?.key !== key) {
      const sameYear = key.slice(0, 4) === today.slice(0, 4)
      const label = key === today ? 'Today' : key === yesterday ? 'Yesterday' : (sameYear ? monthDay : monthDayYear)(row.ts, timeZone)
      day = { key, label, rows: [] }
      days.push(day)
    }
    day.rows.push({ row, time: clock(row.ts, timeZone) })
  }
  return days
}

/** The row an arrow key, Home or End moves to; null: not such a key, or no rows. */
export function focusAfter(ids: readonly string[], current: string | null, key: string): string | null {
  if (ids.length === 0) return null
  const i = current === null ? -1 : ids.indexOf(current)
  if (key === 'ArrowDown') return ids[Math.min(i + 1, ids.length - 1)]
  if (key === 'ArrowUp') return ids[Math.max(i - 1, 0)]
  if (key === 'Home') return ids[0]
  if (key === 'End') return ids[ids.length - 1]
  return null
}

export interface OutlineState {
  chatId: string | null
  /** The whole chat's rows as the server last gave them; null: not here yet. */
  rows: readonly OutlineRow[] | null
  failed: boolean
  query: string
  /** The rows matching `query`; null: none asked for, or not here yet. */
  hits: readonly OutlineRow[] | null
  /** The last user message above the chat's reading line (see activeRow); undefined: the list has not said yet. */
  reading: string | null | undefined
  /** Why the last jump went nowhere. */
  note: string | null
}

export interface OutlineStore {
  getState(): OutlineState
  subscribe(listener: () => void): () => void
  /** The chat whose outline is wanted (null: none); its rows are asked for once. */
  open(chatId: string | null): void
  reload(): Promise<void>
  setQuery(query: string): void
  setReading(chatId: string, itemId: string | null): void
  /** Whether a message is still in the chat, asked of the server; the rows are refreshed on the way. */
  check(id: string): Promise<'there' | 'gone' | 'failed' | 'left'>
  /** A jump found its message gone after all: say so and read the rows again. */
  missing(): void
  clearNote(): void
}

const closed: OutlineState = { chatId: null, rows: null, failed: false, query: '', hits: null, reading: undefined, note: null }

export const OUTLINE_GONE = 'That message is no longer in this chat.'
export const OUTLINE_FAILED = "Couldn't reach the server to find that message."

export function createOutlineStore(deps: { fetch(chatId: string, query?: string): Promise<OutlineRow[]> }): OutlineStore {
  let state = closed
  let loads = 0
  let searches = 0
  const listeners = new Set<() => void>()
  const set = (patch: Partial<OutlineState>): void => {
    state = { ...state, ...patch }
    for (const l of [...listeners]) l()
  }

  // An answer counts only for the chat still open and the newest request of its kind.
  const load = async (): Promise<'ok' | 'failed' | 'late'> => {
    const chatId = state.chatId
    if (chatId === null) return 'late'
    const mine = ++loads
    try {
      const rows = await deps.fetch(chatId)
      if (mine !== loads) return 'late'
      set({ rows, failed: false })
      return 'ok'
    } catch {
      if (mine !== loads) return 'late'
      set({ failed: true })
      return 'failed'
    }
  }
  const search = async (): Promise<void> => {
    const { chatId, query } = state
    const mine = ++searches
    if (chatId === null || query === '') return
    try {
      const hits = await deps.fetch(chatId, query)
      if (mine === searches) set({ hits, failed: false })
    } catch {
      if (mine === searches) set({ failed: true })
    }
  }

  return {
    getState: () => state,
    subscribe: (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    open: (chatId) => {
      if (chatId === state.chatId) return
      loads++
      searches++
      set({ ...closed, chatId })
      void load()
    },
    reload: async () => {
      await Promise.all([load(), search()])
    },
    setQuery: (raw) => {
      const query = raw.trim()
      if (query === state.query) return
      set({ query, hits: null })
      void search()
    },
    setReading: (chatId, reading) => {
      if (chatId === state.chatId && reading !== state.reading) set({ reading })
    },
    check: async (id) => {
      const chatId = state.chatId
      const got = await load()
      if (state.chatId !== chatId) return 'left'
      const out = got === 'failed' ? 'failed' : (state.rows ?? []).some((r) => r.id === id) ? 'there' : 'gone'
      set({ note: out === 'gone' ? OUTLINE_GONE : out === 'failed' ? OUTLINE_FAILED : null })
      return out
    },
    missing: () => {
      set({ note: OUTLINE_GONE })
      void load()
    },
    clearNote: () => {
      if (state.note !== null) set({ note: null })
    }
  }
}
