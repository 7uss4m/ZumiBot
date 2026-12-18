import { useState } from 'react'
import { ruleProblem, type CoachEntry, type CoachTarget } from '@zumibot/shared/coach'
import { coachRows, defaultTarget, type CoachDraft } from '../state/coach'
import type { InboxAnswer } from '../state/inbox'

interface Props {
  entry: CoachEntry
  onAnswer: (answer: Extract<InboxAnswer, { kind: 'coach' }>) => void
  onDraftChange?: (draft: CoachDraft) => void
}

/** One suggested rule from the Agent Coach: edit the one line, pick where it goes, see the change, Apply or Dismiss. */
export function CoachCard({ entry, onAnswer, onDraftChange }: Props) {
  const { proposal, previews } = entry
  const [rule, setRule] = useState(proposal.rule)
  const [picked, setPicked] = useState<CoachTarget>(() => defaultTarget(entry))
  // A refetch can drop the picked target (its file went away): the card falls back rather than point at nothing.
  const preview = previews.find((p) => p.target === picked) ?? previews.find((p) => p.target === defaultTarget(entry)) ?? previews[0]
  const problem = ruleProblem(rule)
  const rows = problem === null && preview ? coachRows(preview, proposal, rule) : null
  const updateRule = (next: string): void => {
    setRule(next)
    onDraftChange?.({ rule: next, target: preview?.target ?? picked })
  }
  const updateTarget = (next: CoachTarget): void => {
    setPicked(next)
    onDraftChange?.({ rule, target: next })
  }
  const apply = (): void => {
    if (problem !== null || !preview) return
    onAnswer({ kind: 'coach', action: 'apply', target: preview.target, rule: rule.trim(), hash: preview.hash })
  }
  return (
    <div className="coach-card" data-testid="coach-card">
      <p className="coach-quote" data-testid="coach-quote">
        {proposal.rated === 'down' ? 'From 👎: ' : 'You said: '}“{proposal.quote}”
      </p>
      <label className="coach-rule">
        <span>Rule</span>
        <input
          className="field"
          data-testid="coach-rule"
          value={rule}
          aria-invalid={problem !== null}
          onChange={(e) => updateRule(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) apply()
          }}
        />
      </label>
      {problem !== null && (
        <p className="inbox-error" data-testid="coach-rule-error" role="alert">
          {problem}
        </p>
      )}
      <div className="coach-targets" role="group" aria-label="Goes to">
        <span className="coach-goes">Goes to</span>
        {previews.map((p) => (
          <button
            key={p.target}
            type="button"
            className={p.target === preview?.target ? 'inbox-chip coach-chip on' : 'inbox-chip coach-chip'}
            data-testid={`coach-target-${p.target}`}
            aria-pressed={p.target === preview?.target}
            onClick={() => updateTarget(p.target)}
          >
            <span>{p.label}</span>
            <small className="coach-path">{p.path}</small>
          </button>
        ))}
      </div>
      {rows !== null && (
        <div className="file-rows coach-diff" data-testid="coach-diff">
          {rows.map((r, i) =>
            r.kind === 'ctx' || r.kind === 'add' || r.kind === 'del' ? (
              <div key={i} className="diff-row" data-testid="diff-row" data-kind={r.kind}>
                <span className="sign">{r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}</span>
                <span className="code">{r.text.replace(/\r$/, '')}</span>
              </div>
            ) : (
              <div key={i} className="diff-row" data-testid="diff-row" data-kind={r.kind}>
                <span className="code">{r.text}</span>
              </div>
            )
          )}
        </div>
      )}
      <div className="coach-actions">
        <button type="button" className="btn small primary" data-testid="coach-apply" disabled={problem !== null} onClick={apply}>
          Apply
        </button>
        <button
          type="button"
          className="btn small ghost"
          data-testid="coach-dismiss"
          onClick={() => onAnswer({ kind: 'coach', action: 'dismiss' })}
        >
          Dismiss
        </button>
      </div>
    </div>
  )
}
