import type { PeerOutboundView } from '@zumibot/shared/peers'
import type { AgentSummary, AskedFrom } from '@zumibot/shared/types'
import { askedBarText, askedPeerBar } from '../state/agentAsk'

interface Props {
  asked: AskedFrom
  /** The agent that was asked: the chat's own. */
  agentName: string
  /** Every agent, so names and the source title read as display names. */
  agents: readonly AgentSummary[]
  /** The chat it was asked from is still listed: its title opens it. */
  sourceExists: boolean
  onOpenSource: () => void
  /** The servers this one may ask: a peer asker's chat links only when it is one of them and mine. */
  peers?: readonly PeerOutboundView[]
}

/** Takes the composer's place in a chat another agent started: the user can read it but not write in it. */
export function AskedBar({ asked, agentName, agents, sourceExists, onOpenSource, peers = [] }: Props) {
  if (asked.peer) {
    // The asker is on another server: its chat is not in this list, so there is no local chat to open.
    const bar = askedPeerBar(asked, peers, agents)
    return (
      <div className="asked-bar" role="status" data-testid="asked-bar">
        <span className="asked-bar-text">
          {bar.lead}
          {bar.href !== null && bar.source !== null && (
            <>
              {' '}
              <a className="asked-source" data-testid="asked-source" href={bar.href} target="_blank" rel="noopener noreferrer">
                {bar.source}
              </a>
            </>
          )}
        </span>
      </div>
    )
  }
  const { lead, source } = askedBarText(asked, agentName, sourceExists, agents)
  return (
    <div className="asked-bar" role="status" data-testid="asked-bar">
      <span className="asked-bar-text">
        {lead}{' '}
        {source !== null ? (
          <button type="button" className="asked-source" data-testid="asked-source" data-tip="Open that chat" onClick={onOpenSource}>
            {source}
          </button>
        ) : (
          <span className="asked-source-gone">(deleted chat)</span>
        )}
      </span>
    </div>
  )
}
