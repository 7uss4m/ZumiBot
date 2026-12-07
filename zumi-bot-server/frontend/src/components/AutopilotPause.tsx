import { useState } from 'react'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { api } from '../api'
import { errorMessage } from '../errors'
import { pauseControl } from '../state/autopilot'

/** The whole run's Pause or Resume, shared by the spec, plan and run cards (autopilot.md). */
export function AutopilotPause({ run, disabled, onChanged }: { run: AutopilotRun; disabled: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const view = pauseControl(run)
  if (!view) return null
  const act = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.autopilot.control(run.id, view.action)
    } catch (e) {
      setError(errorMessage(e))
      onChanged()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {view.note && (
        <div className="autopilot-note" data-testid="autopilot-paused">
          {view.note}
        </div>
      )}
      {error && (
        <div className="autopilot-error" role="alert">
          {error}
        </div>
      )}
      <div className="approval-actions">
        <button
          type="button"
          className="btn"
          data-testid={`autopilot-${view.action}`}
          disabled={disabled || busy}
          onClick={() => void act()}
        >
          {view.label}
        </button>
      </div>
    </>
  )
}
