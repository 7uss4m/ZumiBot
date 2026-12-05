import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RoutinesSnapshot } from '@zumibot/shared/routines'
import { api } from '../api'
import { errorMessage } from '../errors'
import { chatWatches, endsText, nextText, verdictLabel } from '../state/watches'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'

/**
 * "Watching N" in the pickers row of a chat that quiet routines check on (a watch an agent made, or one set by hand in
 * Routines). Its menu lists each with its next check, end and last verdict; Stop switches that routine off.
 * Hidden at none (docs/architecture/routines.md).
 */
export function WatchChip({
  chatId,
  snapshot,
  onOpenRoutine
}: {
  chatId: string
  snapshot: RoutinesSnapshot
  /** Opens the routine in Routines. */
  onOpenRoutine: (id: string) => void
}) {
  const rows = useMemo(() => chatWatches(snapshot.routines, snapshot.runs, chatId), [snapshot, chatId])
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback(() => {
    setPos(null)
    setError(null)
  }, [])
  useDismiss(pos !== null, close)
  const popRef = useRef<HTMLDivElement>(null)
  useFitInViewport(popRef, pos)

  // Esc closes only this menu: heard first (window, capture) and stopped, as RemindMenu does.
  useEffect(() => {
    if (pos === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pos, close])

  // The last Stop leaves nothing to list: the chip is gone, so the menu goes with it.
  useEffect(() => {
    if (rows.length === 0) close()
  }, [rows.length, close])

  if (rows.length === 0) return null
  const now = Date.now()
  const zoneOf = (id: string): string => snapshot.routines.find((r) => r.id === id)?.timeZone ?? 'UTC'
  const stop = (id: string): void => {
    if (busy !== null) return
    setBusy(id)
    setError(null)
    api.routines.setEnabled(id, false).then(
      () => setBusy(null),
      (e) => {
        setError(errorMessage(e))
        setBusy(null)
      }
    )
  }

  return (
    <>
      <button
        type="button"
        className={pos ? 'picker set watch-chip open' : 'picker set watch-chip'}
        data-testid="watch-chip"
        aria-haspopup="menu"
        aria-expanded={pos !== null}
        data-tip="Quiet checks that run in this chat and speak up only when they find something"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (pos) return close()
          const r = e.currentTarget.getBoundingClientRect()
          setPos({ left: r.left, bottom: window.innerHeight - r.top + 4 })
        }}
      >
        <span className="picker-text">👁 Watching {rows.length}</span>
      </button>
      {pos && (
        <div
          ref={popRef}
          className="menu watch-menu"
          role="menu"
          aria-label="Watching"
          data-testid="watch-menu"
          style={{ left: pos.left, bottom: pos.bottom }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="menu-label">Watching in this chat</div>
          {rows.map((w) => {
            const tz = zoneOf(w.id)
            const facts = [nextText(w.nextRunAt, now), ...(w.endsAt === null ? [] : [endsText(w.endsAt, tz)])]
            return (
              <div key={w.id} className="watch-row" data-testid="watch-row" data-routine-id={w.id}>
                <div className="watch-row-text">
                  <span className="watch-row-name">{w.name}</span>
                  <span className="watch-row-sub">{facts.join(' · ')}</span>
                  {w.last !== null && (
                    <span className="watch-row-last" data-testid="watch-last">
                      Last check: {verdictLabel(w.last)}
                    </span>
                  )}
                </div>
                <div className="watch-row-actions">
                  <button type="button" role="menuitem" data-testid="watch-open" onClick={() => onOpenRoutine(w.id)}>
                    Open in Routines
                  </button>
                  <button type="button" role="menuitem" data-testid="watch-stop" disabled={busy !== null} onClick={() => stop(w.id)}>
                    Stop
                  </button>
                </div>
              </div>
            )
          })}
          {error && (
            <p className="watch-error" role="alert" data-testid="watch-error">
              {error}
            </p>
          )}
        </div>
      )}
    </>
  )
}
