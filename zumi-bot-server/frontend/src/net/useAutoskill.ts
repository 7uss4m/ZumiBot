import { useCallback, useEffect, useRef, useState } from 'react'
import type { AutoskillSuggestion } from '@zumibot/shared/autoskill'
import { api } from '../api'

/**
 * Autoskill's pending offers: fetched when the socket connects and after each `autoskill:changed`. An older answer never
 * replaces a newer one, and a failed fetch keeps the last list. `reload`: a failed press broadcasts nothing.
 */
export function useAutoskill(connected: boolean): { list: AutoskillSuggestion[]; reload: () => void } {
  const [list, setList] = useState<AutoskillSuggestion[]>([])
  const loadRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    const load = (): void => {
      const mine = ++seq
      api.autoskill.list().then(
        (r) => {
          if (live && mine === seq) setList(r)
        },
        () => {
          /* keep what is shown */
        }
      )
    }
    loadRef.current = load
    load()
    const off = api.autoskill.onChanged(load)
    return () => {
      live = false
      loadRef.current = () => {}
      off()
    }
  }, [connected])
  const reload = useCallback(() => loadRef.current(), [])
  return { list, reload }
}
