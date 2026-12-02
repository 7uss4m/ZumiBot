// Fleet view rail: what each icon shows and where the views sit. Pure and Electron-free; the wiring lives elsewhere.
import type { FleetCounts } from '@zumibot/shared/fleet'
import { isSameOrigin } from './navigation'
import { isLoginUrl, QUIET_RETRY_MS } from './quietStart'

export const RAIL_WIDTH = 56
/** On an app page this long with no report: an older server (it has no `fleet` member), so its counts stay unknown. */
export const OLDER_AFTER_MS = 5_000

export type ViewState = 'connecting' | 'app' | 'signin' | 'unreachable'

/** Where a server view's main frame landed; null for a page that is not the server's (a blocked redirect reports itself). */
export function viewStateAt(url: string, origin: string, serverError: boolean): ViewState | null {
  // The only file: page a server view ever loads is the shell's error page.
  if (serverError || url.startsWith('file:')) return 'unreachable'
  if (isLoginUrl(url, origin)) return 'signin'
  return isSameOrigin(url, origin) ? 'app' : null
}

export interface RailIcon {
  id: string
  label: string
  origin: string
  letters: string
  selected: boolean
  home: boolean
  state: ViewState | 'older'
  waiting: string | null
  unread: boolean
  newMessages: boolean
  running: boolean
}

const upperFirst = (cp: string) => cp.toUpperCase()

/** One or two letters for the icon: initials of the first two words, or the first two letters of a single word. */
export function railLetters(label: string): string {
  const words = label.split(/[\s\-_.]+/).filter(Boolean)
  const chars = words.length >= 2 ? words.slice(0, 2).map((w) => upperFirst(Array.from(w)[0])) : Array.from(words[0] ?? '').slice(0, 2)
  if (chars.length) chars[0] = upperFirst(chars[0])
  return chars.join('')
}

/** Same rule as the frontend's `countText`: nothing at 0, `99+` past 99. */
export function badgeText(n: number): string | null {
  return n <= 0 ? null : n > 99 ? '99+' : String(n)
}

const NO_BADGES = { waiting: null, unread: false, newMessages: false, running: false }

export function railIcons(o: {
  servers: readonly { id: string; label: string; origin: string }[]
  selected: string | null
  views: ReadonlyMap<string, { state: ViewState; appSince: number | null }>
  counts: (id: string) => FleetCounts | null
  now: number
}): RailIcon[] {
  return o.servers.map((s, i) => {
    const view = o.views.get(s.id)
    let state: RailIcon['state'] = view?.state ?? 'connecting'
    let badges: Pick<RailIcon, 'waiting' | 'unread' | 'newMessages' | 'running'> = NO_BADGES
    if (view?.state === 'app') {
      const c = o.counts(s.id)
      if (c) badges = { waiting: badgeText(c.waiting), unread: c.unread, newMessages: c.newMessages, running: c.running }
      else state = view.appSince !== null && o.now - view.appSince >= OLDER_AFTER_MS ? 'older' : 'connecting'
    }
    return {
      id: s.id,
      label: s.label,
      origin: s.origin,
      letters: railLetters(s.label),
      selected: s.id === o.selected,
      home: i === 0,
      state,
      ...badges
    }
  })
}

/** Where the selected view sits: right of the rail when it shows, else the whole window. */
export function contentBounds(
  size: { width: number; height: number },
  rail: boolean
): { x: number; y: number; width: number; height: number } {
  const x = rail ? RAIL_WIDTH : 0
  return { x, y: 0, width: Math.max(0, size.width - x), height: size.height }
}

/** Milliseconds between retries of a view on its error page: 10 s, doubling, capped at 5 min. */
export function retryDelay(attempt: number): number {
  return Math.min(300_000, 10_000 * 2 ** Math.max(0, attempt))
}

/**
 * The next error-page retry: its wait, and the attempt count to keep once it runs. Home during a quiet start keeps the
 * fixed quiet step and counts nothing, so when the quiet start gives up the backoff starts at its first step.
 */
export function retryPlan(attempt: number, quietHome: boolean): { delay: number; next: number } {
  return quietHome ? { delay: QUIET_RETRY_MS, next: attempt } : { delay: retryDelay(attempt), next: attempt + 1 }
}
