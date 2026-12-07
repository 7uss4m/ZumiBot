import { useEffect, useState } from 'react'
import { SPEC_FEEDBACK_MAX, type AutopilotRun, type PlanAnswer, type PlanCard } from '@zumibot/shared/autopilot'
import { AutopilotPause } from './AutopilotPause'
import { api } from '../api'
import { errorMessage } from '../errors'
import { draftProblems, dropCard, dropTool, editCard, listOf, moveCard, planCardView, type PlanDraft } from '../state/autopilotPlan'

interface Props {
  run: AutopilotRun
  disabled: boolean
  onChanged: () => void
}

/**
 * The plan card of a chat's Autopilot run (autopilot.md): the cards and the tools the run will be allowed. The user edits,
 * drops and reorders, then approves; only then are the cards put on the board. Never auto-approved or remembered.
 */
export function AutopilotPlanCard({ run, disabled, onChanged }: Props) {
  const view = planCardView(run)
  const [draft, setDraft] = useState<PlanDraft | null>(run.plan ?? null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A new plan from the planner replaces the working copy; the user's edits live only until then.
  const planKey = JSON.stringify(run.plan ?? null)
  useEffect(() => setDraft(run.plan ?? null), [planKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const answer = async (a: PlanAnswer): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.autopilot.answerPlan(run.id, a)
      setFeedback(null)
    } catch (e) {
      setError(errorMessage(e))
      onChanged()
    } finally {
      setBusy(false)
    }
  }
  const off = disabled || busy
  const problems = draft && view.editable ? draftProblems(draft, run) : []
  const behavior = new Map((run.behavior ?? []).map((b) => [b.id, b.text]))
  const shown = run.stage === 'ready' ? (run.plan ?? null) : draft

  return (
    <div className="autopilot-card" data-testid="autopilot-plan" data-stage={run.stage}>
      <div className="autopilot-head">
        <span className="autopilot-title">Autopilot plan</span>
        {shown && <span className="autopilot-meta">{shown.cards.length} cards</span>}
      </div>
      <div className="autopilot-status" data-testid="autopilot-status">
        {view.status}
      </div>
      {view.note !== null && <div className="autopilot-note">{view.note}</div>}
      {shown && run.stage !== 'planning' && (
        <>
          <ol className="autopilot-plan-cards" key={planKey}>
            {shown.cards.map((c, i) => (
              <PlanRow
                key={c.key}
                card={c}
                first={i === 0}
                last={i === shown.cards.length - 1}
                editable={view.editable && !off}
                behavior={behavior}
                onEdit={(patch) => draft && setDraft(editCard(draft, c.key, patch))}
                onMove={(by) => draft && setDraft(moveCard(draft, c.key, by))}
                onDrop={() => draft && setDraft(dropCard(draft, c.key))}
              />
            ))}
          </ol>
          <div className="autopilot-tools" data-testid="autopilot-tools">
            <div className="autopilot-subhead">Allowed for this run only</div>
            {shown.tools.length === 0 ? (
              <div className="autopilot-meta">Reading and editing files in each card&apos;s worktree only.</div>
            ) : (
              <ul>
                {shown.tools.map((t) => (
                  <li key={t}>
                    <code>{t}</code>
                    {view.editable && (
                      <button
                        type="button"
                        className="btn small"
                        aria-label={`Remove ${t}`}
                        disabled={off}
                        onClick={() => draft && setDraft(dropTool(draft, t))}
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="autopilot-meta">A card that asks for anything else is blocked with the request as its question.</div>
          </div>
        </>
      )}
      {problems.length > 0 && (
        <ul className="autopilot-problems" data-testid="autopilot-plan-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {run.planProblems && run.planProblems.length > 0 && !view.editable && (
        <div className="autopilot-note">The planner&apos;s last plan breaks the rules.</div>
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
            data-testid="autopilot-replan-feedback"
            rows={3}
            maxLength={SPEC_FEEDBACK_MAX}
            autoFocus
            placeholder="What should the planner change? (optional)"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
          <div className="approval-actions">
            <button
              type="button"
              className="btn primary"
              data-testid="autopilot-replan-send"
              disabled={off}
              onClick={() => void answer({ kind: 'replan', feedback })}
            >
              Plan again
            </button>
            <button type="button" className="btn" onClick={() => setFeedback(null)}>
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="approval-actions">
          {view.editable && draft && (
            <button
              type="button"
              className="btn primary"
              data-testid="autopilot-plan-approve"
              disabled={off || problems.length > 0}
              onClick={() => void answer({ kind: 'approve', plan: draft })}
            >
              Approve plan
            </button>
          )}
          {view.replan && (
            <button type="button" className="btn" data-testid="autopilot-replan" disabled={off} onClick={() => setFeedback('')}>
              Plan again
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
      <AutopilotPause run={run} disabled={disabled} onChanged={onChanged} />
    </div>
  )
}

interface RowProps {
  card: PlanCard
  first: boolean
  last: boolean
  editable: boolean
  behavior: Map<string, string>
  onEdit: (patch: Partial<Pick<PlanCard, 'title' | 'goal' | 'check' | 'files' | 'dependsOn'>>) => void
  onMove: (by: -1 | 1) => void
  onDrop: () => void
}

function PlanRow({ card, first, last, editable, behavior, onEdit, onMove, onDrop }: RowProps) {
  // Typed as text, kept as lists: the box follows the card whenever the list changes from elsewhere (a dropped card takes
  // itself out of every "after" list), so a blur never writes back a stale value.
  const files = card.files.join('\n')
  const deps = card.dependsOn.join(', ')
  const [filesText, setFilesText] = useState(files)
  const [depsText, setDepsText] = useState(deps)
  useEffect(() => setFilesText(files), [files])
  useEffect(() => setDepsText(deps), [deps])
  return (
    <li className="autopilot-plan-card" data-testid="autopilot-plan-card" data-key={card.key}>
      <details>
        <summary>
          <span className="autopilot-plan-title">{card.title}</span>
          <span className="autopilot-meta">
            {card.covers.join(', ')}
            {card.dependsOn.length > 0 ? ` · after ${card.dependsOn.join(', ')}` : ''}
          </span>
          {/* The check runs as a process, outside the tool gate: shown folded too, so Approve never hides it. */}
          <code className="autopilot-plan-check" data-testid="autopilot-plan-check">
            {card.check}
          </code>
        </summary>
        <div className="autopilot-plan-fields">
          <label>
            Title
            <input type="text" value={card.title} disabled={!editable} onChange={(e) => onEdit({ title: e.target.value })} />
          </label>
          <label>
            Goal
            <textarea rows={3} value={card.goal} disabled={!editable} onChange={(e) => onEdit({ goal: e.target.value })} />
          </label>
          <label>
            Check command
            <input
              type="text"
              className="mono"
              value={card.check}
              disabled={!editable}
              onChange={(e) => onEdit({ check: e.target.value })}
            />
          </label>
          <label>
            Files (one per line)
            <textarea
              rows={2}
              className="mono"
              value={filesText}
              disabled={!editable}
              onChange={(e) => setFilesText(e.target.value)}
              onBlur={() => onEdit({ files: listOf(filesText, true) })}
            />
          </label>
          <label>
            After cards (keys)
            <input
              type="text"
              value={depsText}
              disabled={!editable}
              onChange={(e) => setDepsText(e.target.value)}
              onBlur={() => onEdit({ dependsOn: listOf(depsText) })}
            />
          </label>
          <div className="autopilot-meta">
            Key <code>{card.key}</code>. Covers: {card.covers.map((id) => `${id} ${behavior.get(id) ?? ''}`.trim()).join('; ')}
          </div>
        </div>
      </details>
      {editable && (
        <div className="autopilot-plan-actions">
          <button type="button" className="btn small" aria-label={`Move ${card.title} up`} disabled={first} onClick={() => onMove(-1)}>
            Up
          </button>
          <button type="button" className="btn small" aria-label={`Move ${card.title} down`} disabled={last} onClick={() => onMove(1)}>
            Down
          </button>
          <button type="button" className="btn small" aria-label={`Drop ${card.title}`} onClick={onDrop}>
            Drop
          </button>
        </div>
      )}
    </li>
  )
}
