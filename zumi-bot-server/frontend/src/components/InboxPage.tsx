import { useEffect, useRef, type ReactNode } from 'react'
import type { InboxFilter } from '../state/inbox'
import { HistoryButtons } from './HistoryButtons'

interface Props {
  filter: InboxFilter
  onFilter: (f: InboxFilter) => void
  /** The Waiting section's content, empty state included. */
  waiting: ReactNode
  /** The Reminders section's content: the New reminder box and the upcoming ones. */
  reminders: ReactNode
  /** The upcoming reminders: the chip is hidden at 0 (it stays while its own section shows). */
  reminderCount: number
  /** Pending Agent Coach suggestions: the Coach chip shows when > 0, weekDownCount > 0, or active. */
  coachCount: number
  /** Coachable 👎 ratings from the last 7 days. */
  weekDownCount: number
  /** Runs the weekly 👎 Coach review and switches to the Coach filter. */
  onReviewWeek?: () => void
  reviewingWeek?: boolean
  /** The Messages section's content. */
  messages: ReactNode
  waitingCount: number
  newCount: number
  /**
   * A request to show a chip while the page is open: each new `n` is applied once (the page opened with one has taken it
   * already, through `filterOnOpen`). `focusNew` asks for the New reminder box's focus: App passes it to `InboxReminders`, which takes it once.
   */
  openFilter?: { filter: InboxFilter; n: number; focusNew?: boolean }
}

const CHIPS: Array<{ id: InboxFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'coach', label: 'Coach' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'messages', label: 'Messages' }
]

/** The Inbox: what waits on the user and the messages workflows left, one stream with a filter. */
export function InboxPage(p: Props) {
  const handled = useRef(p.openFilter?.n ?? 0)
  const { onFilter } = p
  const want = p.openFilter
  useEffect(() => {
    if (!want || want.n === handled.current) return
    handled.current = want.n
    onFilter(want.filter)
  }, [want?.n, want?.filter, onFilter])
  const chipText = (id: InboxFilter, label: string): string =>
    id === 'waiting' && p.waitingCount > 0
      ? `${label} ${p.waitingCount}`
      : id === 'coach' && p.coachCount > 0
        ? `${label} ${p.coachCount}`
        : id === 'reminders' && p.reminderCount > 0
          ? `${label} ${p.reminderCount}`
          : id === 'messages' && p.newCount > 0
            ? `${label} · ${p.newCount} new`
            : label
  const visibleChips = CHIPS.filter(({ id }) => {
    if (id === 'reminders') return p.reminderCount > 0 || p.filter === 'reminders'
    if (id === 'coach') return p.coachCount > 0 || p.weekDownCount > 0 || p.filter === 'coach'
    return true
  })
  return (
    <section className="inbox-page" data-testid="inbox-page" aria-label="Inbox">
      <header className="inbox-head">
        <HistoryButtons />
        <h2>Inbox</h2>
        <div className="inbox-chips" role="group" aria-label="Filter">
          {visibleChips.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={p.filter === id ? 'inbox-chip on' : 'inbox-chip'}
              data-testid={`inbox-chip-${id}`}
              aria-pressed={p.filter === id}
              onClick={() => p.onFilter(id)}
            >
              {chipText(id, label)}
            </button>
          ))}
        </div>
        {p.weekDownCount > 0 && p.filter !== 'coach' && p.onReviewWeek && (
          <button
            type="button"
            className="inbox-chip coach-week-pill"
            data-testid="inbox-review-week"
            disabled={p.reviewingWeek}
            onClick={p.onReviewWeek}
          >
            {p.reviewingWeek ? 'Reviewing 👎…' : `Review all 👎 this week (${p.weekDownCount})`}
          </button>
        )}
      </header>
      <div className="inbox-body">
        <div className="inbox-inner">
          {/* Each section is hidden, not removed, under the other chip: a card keeps what was typed in it, a delete its
              Undo and the archived list its fold. */}
          <section
            className="inbox-section"
            data-testid="inbox-waiting"
            aria-label={p.filter === 'coach' ? 'Agent Coach' : 'Waiting for you'}
            hidden={p.filter === 'messages' || p.filter === 'reminders'}
          >
            <div className="inbox-group">
              {p.filter === 'coach'
                ? `Agent Coach${p.coachCount > 0 ? ` · ${p.coachCount}` : ''}`
                : `Waiting for you${p.waitingCount > 0 ? ` · ${p.waitingCount}` : ''}`}
            </div>
            {p.waiting}
          </section>
          {/* Under All too, so the New reminder box can be reached while the chip is hidden at 0. */}
          <section
            className="inbox-section"
            data-testid="inbox-reminders"
            aria-label="Reminders"
            hidden={p.filter === 'waiting' || p.filter === 'coach' || p.filter === 'messages'}
          >
            <div className="inbox-group">Reminders{p.reminderCount > 0 ? ` · ${p.reminderCount}` : ''}</div>
            {p.reminders}
          </section>
          <section
            className="inbox-section"
            data-testid="inbox-messages"
            aria-label="Messages"
            hidden={p.filter === 'waiting' || p.filter === 'coach' || p.filter === 'reminders'}
          >
            <div className="inbox-group">Messages</div>
            {p.messages}
          </section>
        </div>
      </div>
    </section>
  )
}
