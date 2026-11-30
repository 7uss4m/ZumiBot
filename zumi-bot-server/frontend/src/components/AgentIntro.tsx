import type { ReactNode } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import { agentBlurb } from '@zumibot/shared/zumiBot'
import type { AgentSummary } from '@zumibot/shared/types'
import { useBrowser } from '../useAgentBrowser'
import { BotIcon } from './BotIcon'

/**
 * What an empty chat shows in place of messages: the agent's icon, name and description, centered in the pane; then
 * anything to try (Zumi Bot's starters), above its own Open Browser.
 */
export function AgentIntro({ agent, children }: { agent: AgentSummary; children?: ReactNode }) {
  const browser = useBrowser()
  const ok = agent.error === null
  return (
    <div className="chat-intro" data-testid="chat-intro">
      <BotIcon icon={agent.icon} color={ok ? agent.color : null} builtIn={agent.builtIn} working={false} size={96} />
      <h2 className="chat-intro-name">{displayName(agent.name)}</h2>
      {ok && agentBlurb(agent) !== '' && <p className="chat-intro-desc">{agentBlurb(agent)}</p>}
      {children}
      {ok && browser && (
        <button type="button" className="btn intro-browser" onClick={() => browser.open({ agent: agent.name })}>
          Open Browser
        </button>
      )}
    </div>
  )
}
