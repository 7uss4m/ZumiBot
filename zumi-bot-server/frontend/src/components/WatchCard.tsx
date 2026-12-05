import type { RoutineDraft } from '../state/routineDraft'
import { dayToEndsAt, endsAtToDay } from '../state/watches'
import { CardHead } from './RoutineIcons'

interface Props {
  draft: RoutineDraft
  edit: (fn: (d: RoutineDraft) => RoutineDraft) => void
  /** Today in the routine's zone (`YYYY-MM-DD`): the earliest end a save accepts. */
  today: string
}

/** An existing-chat target only: run each check hidden (Quiet), and stop the schedule on a day (Ends). */
export function WatchCard({ draft, edit, today }: Props) {
  return (
    <section className="rt-card" data-testid="routine-watch-card">
      <CardHead icon="bulb" title="Watch" subtitle="Check without interrupting the chat" />
      <div className="rt-grid">
        <div className="rt-fieldset">
          <span className="rt-label" id="routine-quiet-label">
            Quiet
          </span>
          <button
            type="button"
            role="switch"
            className="rt-switch"
            data-testid="routine-quiet"
            aria-checked={draft.quiet}
            aria-labelledby="routine-quiet-label"
            onClick={() => edit((d) => ({ ...d, quiet: !d.quiet }))}
          >
            <span className="rt-switch-dot" />
            <span className="rt-switch-text">{draft.quiet ? 'On' : 'Off'}</span>
          </button>
          <span className="rt-hint">
            {draft.quiet
              ? 'Each run is a hidden check. The chat hears about it only when something changed or the goal is met.'
              : 'Each run is a normal turn: its prompt and reply show in the chat.'}
          </span>
        </div>
        <div className="rt-fieldset">
          <label className="rt-label" htmlFor="routine-ends">
            Ends
          </label>
          <span className="rt-watch-ends">
            <input
              id="routine-ends"
              type="date"
              className="field"
              data-testid="routine-ends"
              min={today}
              value={endsAtToDay(draft.endsAt, draft.timeZone)}
              onChange={(e) => {
                // Only a touched input moves the end: a saved end at another time of day stays as it is.
                const endsAt = dayToEndsAt(e.target.value, draft.timeZone)
                edit((d) => ({ ...d, endsAt }))
              }}
            />
            {draft.endsAt !== null && (
              <button
                type="button"
                className="btn ghost small"
                data-testid="routine-ends-clear"
                onClick={() => edit((d) => ({ ...d, endsAt: null }))}
              >
                Never
              </button>
            )}
          </span>
          <span className="rt-hint">
            {draft.endsAt === null
              ? 'The schedule keeps running until you switch it off.'
              : 'The last check runs on this day, then the routine switches itself off.'}
          </span>
        </div>
      </div>
    </section>
  )
}
