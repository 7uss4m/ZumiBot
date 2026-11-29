import { useCallback, useEffect, useRef, useState } from 'react'
import type { CoachEntry } from '@zumibot/shared/coach'
import { api } from '../api'

const DEBOUNCE_MS = 300

/**
 * The Agent Coach's entries (pending, and recently decided ones for Undo): fetched when the socket connects and after
 * any `coach:changed` (debounced, trailing). An older answer never replaces a newer one, and a failed fetch keeps the
 * last list. `reload` fetches at once: a failed apply or undo broadcasts nothing, so the card asks for the fresh
 * preview itself.
 */
export function useCoach(connected: boolean): { entries: CoachEntry[]; reload: () => void } {
  const [entries, setEntries] = useState<CoachEntry[]>([])
  const loadRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (): void => {
      const mine = ++seq
      api.coach.list().then(
        (r) => {
          if (live && mine === seq) setEntries(r)
        },
        () => {
          /* keep what is shown */
        }
      )
    }
    loadRef.current = load
    load()
    const off = api.coach.onChanged(() => {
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
  return { entries, reload }
}
