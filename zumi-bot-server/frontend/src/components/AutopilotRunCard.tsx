import { useState } from 'react'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { AutopilotPause } from './AutopilotPause'
import { api } from '../api'
import { errorMessage } from '../errors'
import { costLines, runHeadline, runRows } from '../state/autopilotRun'

interface Props {
  run: AutopilotRun
  disabled: boolean
  onChanged: () => void
  onOpenChat: (chatId: string) => void
}

/** The run card of a chat's Autopilot run (autopilot.md): each card's place while it runs, then the report until dismissed. */
export function AutopilotRunCard({ run, disabled, onChanged, onOpenChat }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(errorMessage(e))
      onChanged()
    } finally {
      setBusy(false)
    }
  }
  const reported = run.stage === 'reported'
  const rows = runRows(run)
  const costs = costLines(run)
  const undelivered = run.report?.undelivered ?? []
  const behavior = new Map((run.behavior ?? []).map((b) => [b.id, b.text]))

  return (
    <div className="autopilot-card" data-testid="autopilot-run" data-stage={run.stage}>
      <div className="autopilot-head">
        <span className="autopilot-title">{reported ? 'Autopilot report' : 'Autopilot run'}</span>
        {run.epicBranch && (
          <span className="autopilot-meta">
            PRs target <code>{run.epicBranch}</code>
          </span>
        )}
      </div>
      <div className="autopilot-status" data-testid="autopilot-status">
        {runHeadline(run)}
      </div>
      <ul className="autopilot-run-rows">
        {rows.map((r) => (
          <li key={r.key} className="autopilot-run-row" data-testid="autopilot-run-row" data-key={r.key} data-tone={r.tone}>
            <span className={`autopilot-run-status ${r.tone}`}>{r.status}</span>
            <span className="autopilot-plan-title">{r.title}</span>
            {r.pr && (
              <a href={r.pr.url} target="_blank" rel="noreferrer" data-testid="autopilot-pr">
                #{r.pr.number}
              </a>
            )}
            {r.chatId && (
              <button type="button" className="btn small" data-testid="autopilot-open-chat" onClick={() => onOpenChat(r.chatId!)}>
                Open chat
              </button>
            )}
            {r.detail && <div className="autopilot-run-detail">{r.detail}</div>}
          </li>
        ))}
      </ul>
      {reported && undelivered.length > 0 && (
        <div className="autopilot-undelivered" data-testid="autopilot-undelivered">
          <div className="autopilot-subhead">Not delivered</div>
          <ul>
            {undelivered.map((id) => (
              <li key={id}>
                {id}: {behavior.get(id) ?? ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {reported && costs.length > 0 && (
        <table className="autopilot-costs" data-testid="autopilot-costs">
          <tbody>
            {costs.map((c, i) => (
              <tr key={`${c.label}-${i}`} className={i === costs.length - 1 ? 'total' : undefined}>
                <td>{c.label}</td>
                <td>{c.usd}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error !== null && (
        <div className="autopilot-error" role="alert">
          {error}
        </div>
      )}
      <div className="approval-actions">
        {run.stage === 'ready' && (
          <button
            type="button"
            className="btn primary"
            data-testid="autopilot-start-now"
            disabled={disabled || busy}
            onClick={() => void act(() => api.autopilot.control(run.id, 'start'))}
          >
            Start now
          </button>
        )}
        {reported ? (
          <button
            type="button"
            className="btn"
            data-testid="autopilot-dismiss"
            disabled={disabled || busy}
            onClick={() => void act(() => api.autopilot.dismissReport(run.id))}
          >
            Dismiss
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            data-testid="autopilot-cancel"
            disabled={disabled || busy}
            onClick={() => void act(() => api.autopilot.answerPlan(run.id, { kind: 'cancel' }))}
          >
            Cancel run
          </button>
        )}
      </div>
      <AutopilotPause run={run} disabled={disabled} onChanged={onChanged} />
    </div>
  )
}
