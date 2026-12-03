import { useCallback, useEffect, useRef, useState } from 'react'
import type { Reminder } from '@zumibot/shared/reminders'
import { api } from '../api'

const DEBOUNCE_MS = 300

/**
 * The reminders (open ones, and those done within the last day): fetched when the socket connects and after any
 * `reminders:changed` (debounced, trailing). An older answer never replaces a newer one, and a failed fetch keeps the
 * last list. `reload` fetches at once: a failed Done or Snooze broadcasts nothing, so the row asks for the truth itself.
 */
export function useReminders(connected: boolean): { list: Reminder[]; reload: () => void } {
  const [list, setList] = useState<Reminder[]>([])
  const loadRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (): void => {
      const mine = ++seq
      api.reminders.list().then(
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
    const off = api.reminders.onChanged(() => {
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
  return { list, reload }
}
