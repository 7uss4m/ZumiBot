import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RoutinesSnapshot } from '@zumibot/shared/routines'
import type { WorkflowsSnapshot } from '@zumibot/shared/workflows'
import { api } from '../api'
import { errorMessage } from '../errors'
import { runStatusLabel } from '../state/workflowEditor'
import { allChatWatches, endsText, nextText, rememberedFacts, verdictLabel, type WatchRow } from '../state/watches'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'

/**
 * "Watching N" in the pickers row of a chat that quiet routines check on (a watch an agent made, or one set by hand in
 * Routines), or that watch workflows were made in. Its menu lists each with its next check, end and last result; Stop
 * deletes an agent's watch (a hand-made quiet routine is only switched off). Hidden at none (docs/architecture/routines.md).
 */
export function WatchChip({
  chatId,
  snapshot,
  workflows,
  onOpenRoutine,
  onOpenWorkflow
}: {
  chatId: string
  snapshot: RoutinesSnapshot
  workflows: WorkflowsSnapshot | null
  /** Opens the routine in Routines. */
  onOpenRoutine: (id: string) => void
  /** Opens the watch workflow in Workflows. */
  onOpenWorkflow: (id: string) => void
}) {
  const rows = useMemo(() => allChatWatches(snapshot.routines, snapshot.runs, workflows, chatId), [snapshot, workflows, chatId])
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback(() => {
    setPos(null)
    setError(null)
  }, [])
  const popRef = useRef<HTMLDivElement>(null)
  useDismiss(pos !== null, close, popRef)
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
  // An agent's watch is deleted (it would only clutter the lists switched off); a quiet routine made by hand is the
  // user's own, so it is only switched off.
  const stopping = (w: WatchRow): Promise<unknown> =>
    w.kind === 'workflow'
      ? api.workflows.remove(w.id)
      : w.remembered
        ? api.remembering.forget(w.id)
        : snapshot.routines.find((r) => r.id === w.id)?.watch
          ? api.routines.remove(w.id)
          : api.routines.setEnabled(w.id, false)
  const stop = (w: WatchRow): void => {
    if (busy !== null) return
    setBusy(w.id)
    setError(null)
    stopping(w).then(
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
            const tz = w.timeZone
            const facts = w.remembered
              ? [rememberedFacts(w)]
              : [nextText(w.nextRunAt, now), ...(w.endsAt === null ? [] : [endsText(w.endsAt, tz)])]
            return (
              <div key={w.id} className="watch-row" data-testid="watch-row" data-routine-id={w.id} data-kind={w.kind}>
                <div className="watch-row-text">
                  <span className="watch-row-name">{w.remembered ? `Remembered: ${w.remembered.subject}` : w.name}</span>
                  <span className="watch-row-sub">{facts.join(' · ')}</span>
                  {w.last !== null && (
                    <span className="watch-row-last" data-testid="watch-last">
                      Last check: {verdictLabel(w.last)}
                    </span>
                  )}
                  {w.lastRun !== null && (
                    <span className="watch-row-last" data-testid="watch-last">
                      Last run: {runStatusLabel(w.lastRun)}
                    </span>
                  )}
                </div>
                <div className="watch-row-actions">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="watch-open"
                    onClick={() => (w.kind === 'workflow' ? onOpenWorkflow(w.id) : onOpenRoutine(w.id))}
                  >
                    {w.kind === 'workflow' ? 'Open in Workflows' : 'Open in Routines'}
                  </button>
                  <button type="button" role="menuitem" data-testid="watch-stop" disabled={busy !== null} onClick={() => stop(w)}>
                    {w.remembered ? 'Forget' : 'Stop'}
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
