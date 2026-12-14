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
export function useCoach(connected: boolean): { entries: CoachEntry[]; weekDownCount: number; reload: () => void } {
  const [entries, setEntries] = useState<CoachEntry[]>([])
  const [weekDownCount, setWeekDownCount] = useState(0)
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
      api.coach.weekDownCount().then(
        (n) => {
          if (live && mine === seq) setWeekDownCount(n)
        },
        () => {
          /* keep what is shown */
        }
      )
    }
    loadRef.current = load
    load()
    const schedule = (): void => {
      clearTimeout(timer)
      timer = setTimeout(load, DEBOUNCE_MS)
    }
    const offCoach = api.coach.onChanged(schedule)
    const offRatings = api.ratings.onChanged(schedule)
    return () => {
      live = false
      loadRef.current = () => {}
      clearTimeout(timer)
      offCoach()
      offRatings()
    }
  }, [connected])
  const reload = useCallback(() => loadRef.current(), [])
  return { entries, weekDownCount, reload }
}
