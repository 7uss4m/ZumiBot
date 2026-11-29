import { useEffect, useRef, useState } from 'react'
import type { FleetBridge, FleetOpenTarget, FleetReport, FleetWaiting } from '@zumibot/shared/fleet'
import { errorMessage } from './errors'
import { ownerAnswer, REPORT_DEBOUNCE_MS } from './state/fleet'
import type { InboxAnswer, WaitingEntry } from './state/inbox'

/**
 * This page's side of the fleet view: it reports its waiting items to the shell, answers and opens what home's page sends
 * it, and (home only) receives every other server's items. Without a `fleet` bridge (a browser, an older shell) it does
 * nothing: no others, one server.
 */
export function useFleet(o: {
  fleet: FleetBridge | undefined
  /** null until the first chat list has arrived. */
  report: FleetReport | null
  ownEntries: readonly WaitingEntry[]
  send: (entry: WaitingEntry, a: InboxAnswer) => Promise<void>
  open: (t: FleetOpenTarget) => void
}): { others: FleetWaiting[]; serverCount: number } {
  const { fleet, report } = o
  const [others, setOthers] = useState<FleetWaiting[]>([])
  const [serverCount, setServerCount] = useState(1)

  // Refs, so the subscriptions are made once and still answer against this render's entries.
  const entries = useRef(o.ownEntries)
  entries.current = o.ownEntries
  const send = useRef(o.send)
  send.current = o.send
  const open = useRef(o.open)
  open.current = o.open

  useEffect(() => {
    if (!fleet) return
    const offs = [
      fleet.onWaiting(setOthers),
      fleet.onServerCount(setServerCount),
      fleet.onOpen((t) => open.current(t)),
      // Checked against this page's own entries now: the card may have been answered here a second ago.
      fleet.onAnswer(async (key, raw) => {
        const r = ownerAnswer(entries.current, key, raw)
        if ('error' in r) return { ok: false, error: r.error }
        try {
          await send.current(r.entry, r.answer)
          return { ok: true }
        } catch (e) {
          return { ok: false, error: errorMessage(e) }
        }
      })
    ]
    return () => offs.forEach((off) => off())
  }, [fleet])

  const latest = useRef(report)
  latest.current = report
  const lastSent = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!fleet || report === null) return
    const flush = (): void => {
      timer.current = null
      if (latest.current === null) return
      const text = JSON.stringify(latest.current)
      if (text === lastSent.current) return
      lastSent.current = text
      // A parsed copy of the same text: no shared references or undefined fields, which the shell refuses.
      fleet.report(JSON.parse(text) as FleetReport)
    }
    if (lastSent.current === null) {
      flush()
      return
    }
    // Not restarted by each change: a reply streaming without pause must not hold a new card back until it ends.
    if (timer.current === null) timer.current = setTimeout(flush, REPORT_DEBOUNCE_MS)
  }, [fleet, report])
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
      // Cleared too: a remount (StrictMode) must be able to start a new wait.
      timer.current = null
    },
    []
  )

  return { others, serverCount }
}
