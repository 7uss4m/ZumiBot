import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary } from '@zumibot/shared/types'
import { GUIDE_URL, STARTERS } from '../state/starters'
import { BotIcon } from './BotIcon'

/**
 * Things to try with Zumi Bot, as pills: on a first run's home screen (with the guide link) and on Zumi Bot's empty
 * chat. A tap hands the starter's text to the caller, which writes it into the box; nothing is sent.
 */
export function StarterPills({
  guide = false,
  agents = [],
  picked = null,
  onPick,
  onAgent
}: {
  guide?: boolean
  /** The user's own agents, offered as "start with" pills under the ideas: they were found, and one tap picks one. */
  agents?: readonly AgentSummary[]
  /** The agent picked now: its pill shows as on. */
  picked?: string | null
  onPick: (text: string) => void
  onAgent?: (name: string) => void
}) {
  return (
    <div className="starters" role="group" aria-label="Things to try" data-testid="new-chat-starters">
      {/* In pairs, so a narrow pane wraps them two and two, never three and an orphan. */}
      {[STARTERS.slice(0, 2), STARTERS.slice(2)].map((pair) => (
        <span key={pair[0].label} className="starter-pair">
          {pair.map((s) => (
            <button
              key={s.label}
              type="button"
              className="starter"
              data-testid="new-chat-starter"
              data-tip={s.text}
              onClick={() => onPick(s.text)}
            >
              {s.label}
            </button>
          ))}
        </span>
      ))}
      {agents.length > 0 && onAgent && (
        <div className="starter-agents" role="group" aria-label="Start with one of your agents" data-testid="new-chat-own-agents">
          <span className="starter-agents-label">Your agents</span>
          {agents.map((a) => (
            <button
              key={a.name}
              type="button"
              className={picked === a.name ? 'starter starter-agent on' : 'starter starter-agent'}
              aria-pressed={picked === a.name}
              data-testid="new-chat-own-agent"
              data-agent-name={a.name}
              // The full name too: a long one is cut in the pill.
              data-tip={a.description ? `${displayName(a.name)}: ${a.description}` : displayName(a.name)}
              onClick={() => onAgent(a.name)}
            >
              <BotIcon icon={a.icon} color={a.color} builtIn={a.builtIn} working={false} size={16} />
              <span className="starter-agent-name">{displayName(a.name)}</span>
            </button>
          ))}
        </div>
      )}
      {guide && (
        <a className="starter-guide" href={GUIDE_URL} target="_blank" rel="noreferrer" data-testid="new-chat-guide">
          New here? Read the guide
        </a>
      )}
    </div>
  )
}
