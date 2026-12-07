import { useCallback, useEffect, useRef, useState } from 'react'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { api } from '../api'

const DEBOUNCE_MS = 300

/**
 * Autopilot runs (newest first): fetched when the socket connects and after any `autopilot:changed` (debounced, trailing).
 * An older answer never replaces a newer one, and a failed fetch keeps the last list. `reload` fetches at once.
 */
export function useAutopilotRuns(connected: boolean): { list: AutopilotRun[]; reload: () => void } {
  const [list, setList] = useState<AutopilotRun[]>([])
  const loadRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!connected) return
    let live = true
    let seq = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (): void => {
      const mine = ++seq
      api.autopilot.list().then(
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
    const off = api.autopilot.onChanged(() => {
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
