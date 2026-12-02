import { coachOn } from '@zumibot/shared/coach'
import type { AgentFields } from '@zumibot/shared/frontmatter'

interface Props {
  /** null when the raw text does not parse: the switch is disabled then. */
  fields: AgentFields | null
  onFields(patch: Partial<AgentFields>): void
}

/** Agent Studio's Agent Coach section: on by default, so only Off writes `coach: false`. */
export function AgentCoachCard({ fields, onFields }: Props) {
  const isOn = coachOn(fields ?? {})
  return (
    <div className="browser-settings" data-testid="coach-settings">
      <div>
        <strong>Agent Coach</strong>
        <p>
          After a chat goes quiet, suggest changes to this agent's instructions from the times you corrected it. You approve each one in the
          Inbox. Uses a small Haiku call.
        </p>
      </div>
      <button
        type="button"
        role="switch"
        className="rt-switch"
        data-testid="coach-switch"
        aria-checked={isOn}
        aria-label="Agent Coach"
        disabled={fields === null}
        // On removes the key: absent is on, so the file never says `coach: true`.
        onClick={() => onFields({ coach: isOn ? false : null })}
      >
        <span className="rt-switch-dot" />
        <span className="rt-switch-text">{isOn ? 'On' : 'Off'}</span>
      </button>
    </div>
  )
}
