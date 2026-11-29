import { useCallback, useEffect, useState } from 'react'
import type { NightShiftView } from '@zumibot/shared/nightShift'
import { api } from '../api'

const DEBOUNCE_MS = 300

/**
 * The Night Shift panel's data: switches, the open shift and tonight's queue. Fetched when the socket connects and after
 * `nightShift:changed` or `todos:changed` (the queue follows the cards), debounced and trailing. null until the first
 * answer; a failed fetch keeps the last view. `reload` fetches now (after a change made here).
 */
export function useNightShift(connected: boolean): { view: NightShiftView | null; reload: () => void } {
  const [view, setView] = useState<NightShiftView | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (): void => {
      const mine = ++seq // a slow older answer must not overwrite a newer one
      api.nightShift.get().then(
        (r) => {
          if (live && mine === seq) setView(r)
        },
        () => {
          /* keep what is shown */
        }
      )
    }
    load()
    const later = (): void => {
      clearTimeout(timer)
      timer = setTimeout(load, DEBOUNCE_MS)
    }
    const offs = [api.nightShift.onChanged(later), api.todos.onChanged(later)]
    return () => {
      live = false
      clearTimeout(timer)
      for (const off of offs) off()
    }
  }, [connected, attempt])
  const reload = useCallback((): void => setAttempt((n) => n + 1), [])
  return { view, reload }
}
