import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { TerminalInfo, TerminalState, TerminalsAvailability } from '@zumibot/shared/terminals'
import { api } from './api'
import { refreshesCounts, tabsAfterChanged, tabsAfterClose, tabsFromList, type TerminalTabs } from './state/terminals'

// One store for the page: the header button, the panel's Settings switch and the sidebar all read the same answer.
let availability: TerminalsAvailability | null = null
let loading = false
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const l of [...listeners]) l()
}

function load(): void {
  if (loading) return
  loading = true
  api.terminals.availability().then(
    (a) => {
      loading = false
      availability = a
      emit()
    },
    () => {
      loading = false
    }
  )
}

/** The server's answer on whether shells are possible here and switched on; null until it answers. Asked again after a reconnect. */
export function useTerminalAvailability(connected: boolean): {
  availability: TerminalsAvailability | null
  setEnabled: (on: boolean) => Promise<void>
} {
  const value = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    () => availability
  )
  useEffect(() => {
    if (connected) load()
  }, [connected])
  const setEnabled = useCallback(async (on: boolean): Promise<void> => {
    availability = await api.terminals.setEnabled(on)
    emit()
  }, [])
  return { availability: value, setEnabled }
}

/** Running shells per chat, for the sidebar mark: fetched on connect, refetched when a shell starts or ends (a title change does not). */
export function useTerminalCounts(connected: boolean): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    const seen = new Map<string, TerminalState>()
    const fetchCounts = (): void => {
      const mine = ++seq // a slow older answer must not overwrite a newer one
      api.terminals.counts().then(
        (c) => {
          if (live && mine === seq) setCounts(c)
        },
        () => {}
      )
    }
    // Subscribed before the fetch, so a change between the two is not lost.
    const off = api.terminals.onChanged((e) => {
      if (refreshesCounts(seen, e.info)) fetchCounts()
    })
    fetchCounts()
    return () => {
      live = false
      off()
    }
  }, [connected])
  return counts
}

export interface TerminalTabsHook {
  tabs: TerminalTabs
  loaded: boolean
  failed: boolean
  select(id: string): void
  /** A shell this tab just opened: added and shown. */
  opened(info: TerminalInfo): void
  /** The server's newer record of a shell (title, state), from the attach answer. */
  refresh(info: TerminalInfo): void
  /** The tab is gone: closed, or the server says it is not found. */
  remove(id: string): void
  /** Applies the change events held back during an open. */
  flush(): void
  retry(): void
}

/**
 * One chat's tabs: the list when the chat opens and after each reconnect, then every change event for the chat. `hold` keeps an
 * unknown tab's event back while an open of ours is in flight (it would otherwise become a second view of the same shell); the
 * events held come in through `flush`.
 */
export function useTerminalTabs(chatId: string, connected: boolean, hold: () => boolean): TerminalTabsHook {
  const [tabs, setTabs] = useState<TerminalTabs>({ chatId, tabs: [], activeId: null })
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const held = useRef<TerminalInfo[]>([])
  // The ids the event handler may treat as known, ahead of the render that shows them.
  const known = useRef(new Set<string>())
  const holdRef = useRef(hold)
  holdRef.current = hold
  useEffect(() => {
    known.current = new Set(tabs.tabs.map((t) => t.id))
  }, [tabs])
  useEffect(() => {
    if (!connected) return
    let live = true
    const off = api.terminals.onChanged((e) => {
      if (e.chatId !== chatId) return
      if (!known.current.has(e.info.id) && holdRef.current()) {
        held.current.push(e.info)
        return
      }
      known.current.add(e.info.id)
      setTabs((t) => tabsAfterChanged(t, e.info))
    })
    api.terminals.list(chatId).then(
      (list) => {
        if (!live) return
        known.current = new Set(list.map((t) => t.id))
        setTabs((t) => tabsFromList(chatId, list, t.activeId))
        setLoaded(true)
        setFailed(false)
      },
      () => {
        if (live) setFailed(true)
      }
    )
    return () => {
      live = false
      off()
    }
  }, [chatId, connected, attempt])
  const select = useCallback((id: string): void => setTabs((t) => (t.tabs.some((x) => x.id === id) ? { ...t, activeId: id } : t)), [])
  const opened = useCallback((info: TerminalInfo): void => {
    known.current.add(info.id)
    setTabs((t) => ({ ...tabsAfterChanged(t, info), activeId: info.id }))
  }, [])
  const refresh = useCallback((info: TerminalInfo): void => setTabs((t) => tabsAfterChanged(t, info)), [])
  const remove = useCallback((id: string): void => {
    known.current.delete(id)
    setTabs((t) => tabsAfterClose(t, id))
  }, [])
  const flush = useCallback((): void => {
    const events = held.current.splice(0)
    if (events.length === 0) return
    for (const info of events) known.current.add(info.id)
    setTabs((t) => events.reduce((acc, info) => tabsAfterChanged(acc, info), t))
  }, [])
  const retry = useCallback((): void => {
    setFailed(false)
    setAttempt((n) => n + 1)
  }, [])
  return { tabs, loaded, failed, select, opened, refresh, remove, flush, retry }
}

/** The shown chat's shells, for the Run blocks' status: the list on open and reconnect, then every change event for the chat. */
export function useChatTerminals(chatId: string | null, connected: boolean): TerminalInfo[] | null {
  const [tabs, setTabs] = useState<TerminalTabs | null>(null)
  useEffect(() => {
    setTabs(null)
    if (!connected || chatId === null) return
    let live = true
    const off = api.terminals.onChanged((e) => {
      if (e.chatId === chatId) setTabs((t) => tabsAfterChanged(t ?? { chatId, tabs: [], activeId: null }, e.info))
    })
    api.terminals.list(chatId).then(
      (list) => {
        if (live) setTabs((t) => tabsFromList(chatId, list, t?.activeId ?? null))
      },
      () => {}
    )
    return () => {
      live = false
      off()
    }
  }, [chatId, connected])
  return tabs?.tabs ?? null
}
