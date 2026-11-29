import { useEffect, useState } from 'react'
import type { CoachEntry } from '@zumibot/shared/coach'
import { api } from '../api'
import { errorMessage } from '../errors'
import { decidedExpiry, decidedRows } from '../state/coach'

interface Props {
  entries: readonly CoachEntry[]
  /** A failed undo broadcasts nothing, so the page asks for the fresh list itself. */
  onReload: () => void
  /** The undo went through. */
  onUndone: (id: string) => void
}

/** The Coach suggestions decided lately, each with Undo: an applied one for a day, a dismissed one for a few seconds. */
export function CoachDecided({ entries, onReload, onUndone }: Props) {
  const [tick, setTick] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  // The rows are judged by the clock: wake when the next one is due to leave.
  useEffect(() => {
    const wait = decidedExpiry(entries, Date.now())
    if (wait === null) return
    const t = setTimeout(() => setTick((n) => n + 1), wait)
    return () => clearTimeout(t)
  }, [entries, tick])
  // Judged at this render, not at the last tick, so a refetch never brings back a row that is due.
  const rows = decidedRows(entries, Date.now())
  if (rows.length === 0) return null
  const undo = async (id: string): Promise<void> => {
    setBusy(id)
    setErrors(({ [id]: _old, ...rest }) => rest)
    try {
      await api.coach.undo(id)
      onUndone(id)
    } catch (e) {
      setErrors((prev) => ({ ...prev, [id]: errorMessage(e) }))
      onReload()
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="coach-decided" data-testid="coach-decided">
      {rows.map((r) => (
        <div key={r.id} className="coach-decided-row" data-testid="coach-decided-row">
          <div className="inbox-done" role="status">
            <span>{r.text}</span>
            {r.undo && (
              <button
                type="button"
                className="inbox-link coach-undo"
                data-testid="coach-undo"
                disabled={busy === r.id}
                onClick={() => void undo(r.id)}
              >
                Undo
              </button>
            )}
          </div>
          {errors[r.id] !== undefined && (
            <p className="inbox-error" data-testid="coach-undo-error" role="alert">
              {errors[r.id]}
            </p>
          )}
        </div>
      ))}
    </div>
  )
}
