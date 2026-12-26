/**
 * Where this tab stands in its own history, so Back and Forward (HistoryButtons.tsx) know when they lead somewhere. The browser
 * does not say, so each entry carries its place (`history.state`) and the tab keeps the furthest place it reached.
 */
export interface HistoryState {
  canBack: boolean
  canForward: boolean
}

interface Tab {
  history: Pick<History, 'state' | 'back' | 'forward'> & {
    pushState(state: unknown, unused: string, path?: string): void
    replaceState(state: unknown, unused: string): void
  }
  storage: Pick<Storage, 'getItem' | 'setItem'>
  onPop(f: () => void): () => void
}

/** Session storage, so the furthest place survives a reload but is not shared with another tab. */
const TOP_KEY = 'zumibot.historyTop'

const placeOf = (state: unknown): number | null => {
  const at = (state as { zumiAt?: unknown } | null)?.zumiAt
  return typeof at === 'number' ? at : null
}

export function createAppHistory(tab: () => Tab) {
  let at = 0
  let top = 0
  let state: HistoryState = { canBack: false, canForward: false }
  const listeners = new Set<() => void>()

  const readTop = (): number => {
    try {
      return Number(tab().storage.getItem(TOP_KEY)) || 0
    } catch {
      return 0 // storage is blocked: Forward is only unknown after a reload
    }
  }
  const settle = (nextAt: number, nextTop: number): void => {
    at = nextAt
    top = nextTop
    try {
      tab().storage.setItem(TOP_KEY, String(top))
    } catch {
      // as in readTop
    }
    const next = { canBack: at > 0, canForward: at < top }
    if (next.canBack === state.canBack && next.canForward === state.canForward) return
    state = next
    listeners.forEach((f) => f())
  }
  const onPop = (): void => {
    const { history } = tab()
    const place = placeOf(history.state)
    if (place !== null) return settle(place, Math.max(place, top))
    // Every entry of ours has its place, so this is one the browser just added (a #heading link).
    history.replaceState({ zumiAt: at + 1 }, '')
    settle(at + 1, at + 1)
  }

  return {
    getState: (): HistoryState => state,
    subscribe(f: () => void): () => void {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    /** Reads the place a reload left the tab in, then follows Back and Forward until stopped. */
    start(): () => void {
      const { history, onPop: listen } = tab()
      const place = placeOf(history.state)
      if (place === null) history.replaceState({ zumiAt: 0 }, '')
      settle(place ?? 0, place === null ? 0 : Math.max(place, readTop()))
      return listen(onPop)
    },
    /** Adds an entry. A `replaceState` elsewhere must pass `history.state` on, or the entry loses its place. */
    push(path: string): void {
      tab().history.pushState({ zumiAt: at + 1 }, '', path)
      settle(at + 1, at + 1)
    },
    back(): void {
      if (state.canBack) tab().history.back()
    },
    forward(): void {
      if (state.canForward) tab().history.forward()
    }
  }
}

export const appHistory = createAppHistory(() => ({
  history: window.history,
  // A getter: reading the property itself throws where storage is blocked.
  get storage() {
    return window.sessionStorage
  },
  onPop: (f) => {
    window.addEventListener('popstate', f)
    return () => window.removeEventListener('popstate', f)
  }
}))

/** The browsers' own keys, for the desktop app, which has none. Option+arrow moves by a word on a Mac. */
export function historyKey(
  e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
  mac: boolean
): 'back' | 'forward' | null {
  if (e.ctrlKey || e.shiftKey) return null
  if (mac ? !e.metaKey || e.altKey : !e.altKey || e.metaKey) return null
  if (e.key === (mac ? '[' : 'ArrowLeft')) return 'back'
  if (e.key === (mac ? ']' : 'ArrowRight')) return 'forward'
  return null
}
