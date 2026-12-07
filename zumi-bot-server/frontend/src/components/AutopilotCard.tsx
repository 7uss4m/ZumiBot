import { useEffect, useState } from 'react'
import { SPEC_FEEDBACK_MAX, SPEC_TEXT_MAX, type AutopilotRun, type SpecAnswer } from '@zumibot/shared/autopilot'
import { capUsd } from '@zumibot/shared/spendCaps'
import { AutopilotPause } from './AutopilotPause'
import { api } from '../api'
import { errorMessage } from '../errors'
import { specCardView, specShownPath } from '../state/autopilot'

interface Props {
  run: AutopilotRun
  disabled: boolean // offline
  onChanged: () => void // a refused call broadcasts nothing: ask for the truth
}

/** The spec card of a chat's Autopilot run (autopilot.md): Approve, Edit, Request changes, Cancel. Never auto-approved. */
export function AutopilotCard({ run, disabled, onChanged }: Props) {
  const view = specCardView(run)
  const [feedback, setFeedback] = useState<string | null>(null) // null: the form is closed
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const answer = async (a: SpecAnswer): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.autopilot.answerSpec(run.id, a)
      setFeedback(null)
    } catch (e) {
      setError(errorMessage(e))
      onChanged()
    } finally {
      setBusy(false)
    }
  }
  const off = disabled || busy

  return (
    <div className="autopilot-card" data-testid="autopilot-card" data-stage={run.stage}>
      <div className="autopilot-head">
        <span className="autopilot-title">Autopilot</span>
        <span className="autopilot-meta">
          cap {capUsd(run.capUsd)} · {run.parallel} at once{run.night ? ' · night' : ''}
        </span>
      </div>
      <div className="autopilot-input" data-tip={run.input}>
        {run.input.split('\n')[0]}
      </div>
      <div className="autopilot-status" data-testid="autopilot-status">
        {view.status}
      </div>
      <div className="autopilot-path">
        Spec: <code>{specShownPath(run)}</code>
      </div>
      {view.note !== null && (
        <div className="autopilot-note" data-testid="autopilot-note">
          {view.note}
        </div>
      )}
      {view.problems.length > 0 && (
        <ul className="autopilot-problems" data-testid="autopilot-problems">
          {view.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {error !== null && (
        <div className="autopilot-error" role="alert" data-testid="autopilot-error">
          {error}
        </div>
      )}
      {feedback !== null ? (
        <div className="autopilot-feedback">
          <textarea
            className="question-other-input"
            data-testid="autopilot-feedback"
            rows={3}
            maxLength={SPEC_FEEDBACK_MAX}
            autoFocus
            placeholder="What should change in the spec?"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
          <div className="approval-actions">
            <button
              type="button"
              className="btn primary"
              data-testid="autopilot-send-changes"
              disabled={off || feedback.trim() === ''}
              onClick={() => void answer({ kind: 'changes', feedback })}
            >
              Send
            </button>
            <button type="button" className="btn" onClick={() => setFeedback(null)}>
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="approval-actions">
          {view.approve && (
            <button
              type="button"
              className="btn primary"
              data-testid="autopilot-approve"
              disabled={off}
              onClick={() => void answer({ kind: 'approve' })}
            >
              Approve
            </button>
          )}
          {view.edit && (
            <button type="button" className="btn" data-testid="autopilot-edit" disabled={off} onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {view.changes && (
            <button type="button" className="btn" data-testid="autopilot-changes" disabled={off} onClick={() => setFeedback('')}>
              Request changes
            </button>
          )}
          {view.cancel && (
            <button
              type="button"
              className="btn"
              data-testid="autopilot-cancel"
              disabled={off}
              onClick={() => void answer({ kind: 'cancel' })}
            >
              Cancel run
            </button>
          )}
        </div>
      )}
      {editing && <SpecEditor runId={run.id} onClose={() => setEditing(false)} />}
      <AutopilotPause run={run} disabled={disabled} onChanged={onChanged} />
    </div>
  )
}

/** The run's spec file in a plain text box. Saves only that file; the card rechecks it on save and again on Approve. */
function SpecEditor({ runId, onClose }: { runId: string; onClose: () => void }) {
  const [path, setPath] = useState('')
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    api.autopilot.readSpec(runId).then(
      (r) => {
        if (!live) return
        setPath(r.path)
        setText(r.text)
      },
      (e: unknown) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [runId])

  const save = async (): Promise<void> => {
    if (text === null) return
    setSaving(true)
    setError(null)
    try {
      await api.autopilot.saveSpec(runId, text)
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="modal autopilot-editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby="autopilot-editor-title"
        data-testid="autopilot-editor"
      >
        <h2 id="autopilot-editor-title" className="modal-title">
          Edit spec <code>{path}</code>
        </h2>
        {text === null && error === null && <div className="autopilot-status">Loading…</div>}
        {text !== null && (
          <textarea
            className="autopilot-editor-text"
            data-testid="autopilot-editor-text"
            spellCheck={false}
            maxLength={SPEC_TEXT_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        )}
        {error !== null && (
          <div className="autopilot-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-buttons">
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn primary"
            data-testid="autopilot-editor-save"
            disabled={text === null || saving}
            onClick={() => void save()}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
