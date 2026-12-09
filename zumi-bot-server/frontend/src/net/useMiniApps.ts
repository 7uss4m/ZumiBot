import { useCallback, useEffect, useRef, useState } from 'react'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import { api } from '../api'

const DEBOUNCE_MS = 300

export interface MiniAppsState {
  apps: PinnedMiniApp[]
  loaded: boolean
  reload: () => void
}

/**
 * Pinned Mini-Apps: fetched when connected and refreshed on `miniapps:changed` (debounced, trailing).
 * Stale responses are dropped, and `reload` triggers an immediate refresh after a local mutation.
 */
export function useMiniApps(connected = true): MiniAppsState {
  const [apps, setApps] = useState<PinnedMiniApp[]>([])
  const [loaded, setLoaded] = useState(false)
  const loadRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const load = (): void => {
      const mine = ++seq
      api.miniapps.list().then(
        (list) => {
          if (!live || mine !== seq) return
          setApps(list)
          setLoaded(true)
        },
        () => {
          /* keep existing list; next broadcast or reconnect tries again */
        }
      )
    }

    loadRef.current = load
    load()
    const off = api.miniapps.onChanged(() => {
      clearTimeout(timer)
      timer = setTimeout(load, DEBOUNCE_MS)
    })

    return () => {
      live = false
      loadRef.current = () => {}
      clearTimeout(timer)
      off()
    }
  }, [connected])

  const reload = useCallback(() => loadRef.current(), [])
  return { apps, loaded, reload }
}
