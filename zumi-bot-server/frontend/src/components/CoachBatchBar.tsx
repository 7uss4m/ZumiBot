import type { CoachEntry } from '@zumibot/shared/coach'
import { mentionLabel } from '../state/agentNames'
import { coachAgents, isDownThisWeek, type CoachBatchFilter } from '../state/coach'

interface Props {
  /** All pending Coach entries (unfiltered). */
  pending: readonly CoachEntry[]
  /** Pending Coach entries matching the active filter + agent. */
  filtered: readonly CoachEntry[]
  /** How many of `filtered` have valid rules and can be applied in batch. */
  readyCount: number
  /** How many 👎 ratings exist in the last 7 days on the server. */
  weekDownCount: number
  filter: CoachBatchFilter
  onFilter: (f: CoachBatchFilter) => void
  agent: string | null
  onAgent: (agent: string | null) => void
  now: number
  reviewing: boolean
  batchBusy: boolean
  status: string | null
  error: string | null
  onReviewWeek: () => void
  onApplyAll: () => void
  onDismissAll: () => void
}

/** Batch controls for the Agent Coach Inbox view: sub-filters, "Review all 👎 this week", and one-click Apply/Dismiss all. */
export function CoachBatchBar({
  pending,
  filtered,
  readyCount,
  weekDownCount,
  filter,
  onFilter,
  agent,
  onAgent,
  now,
  reviewing,
  batchBusy,
  status,
  error,
  onReviewWeek,
  onApplyAll,
  onDismissAll
}: Props) {
  const downWeekCount = pending.filter((e) => isDownThisWeek(e.proposal, now)).length
  const agents = coachAgents(pending)
  const disabled = reviewing || batchBusy

  return (
    <div className="coach-batch-bar" data-testid="coach-batch-bar">
      <div className="coach-batch-row">
        <div className="inbox-chips" role="group" aria-label="Coach filter">
          <button
            type="button"
            className={filter === 'all' ? 'inbox-chip on' : 'inbox-chip'}
            data-testid="coach-filter-all"
            aria-pressed={filter === 'all'}
            onClick={() => onFilter('all')}
          >
            All{pending.length > 0 ? ` ${pending.length}` : ''}
          </button>
          <button
            type="button"
            className={filter === 'down-week' ? 'inbox-chip on' : 'inbox-chip'}
            data-testid="coach-filter-down-week"
            aria-pressed={filter === 'down-week'}
            onClick={() => onFilter('down-week')}
          >
            👎 This week{downWeekCount > 0 ? ` ${downWeekCount}` : ''}
          </button>
          {agents.length > 1 &&
            agents.map((a) => (
              <button
                key={a.name}
                type="button"
                className={agent === a.name ? 'inbox-chip on' : 'inbox-chip'}
                data-testid={`coach-filter-agent-${a.name}`}
                aria-pressed={agent === a.name}
                onClick={() => onAgent(agent === a.name ? null : a.name)}
              >
                {mentionLabel(a.name)} {a.count}
              </button>
            ))}
        </div>
        <div className="coach-batch-actions">
          <button type="button" className="btn small ghost" data-testid="coach-review-week" disabled={disabled} onClick={onReviewWeek}>
            {reviewing ? 'Reviewing 👎…' : `Review all 👎 this week${weekDownCount > 0 ? ` (${weekDownCount})` : ''}`}
          </button>
          {filtered.length > 0 && (
            <>
              <button
                type="button"
                className="btn small primary"
                data-testid="coach-apply-all"
                disabled={disabled || readyCount === 0}
                onClick={onApplyAll}
              >
                Apply all ({readyCount})
              </button>
              <button type="button" className="btn small ghost" data-testid="coach-dismiss-all" disabled={disabled} onClick={onDismissAll}>
                Dismiss all ({filtered.length})
              </button>
            </>
          )}
        </div>
      </div>
      {status && (
        <p className="coach-batch-status" data-testid="coach-batch-status" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="inbox-error" data-testid="coach-batch-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
