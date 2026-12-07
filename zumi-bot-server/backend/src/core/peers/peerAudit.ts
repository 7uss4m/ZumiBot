import type { AgentAsks } from '../asks/askService'
import type { InboundPeer } from './peerStore'
import type { PeerAskDeps } from './peerAsks'

export interface PeerAuditEvent {
  peer: InboundPeer
  kind: 'ask' | 'side'
  /** The agent the peer named; it passed the exposure check, so it is one of this server's own names. */
  agent: string
  chatId: string
}

/**
 * The run functions of a `PeerAskRegistry`, writing one audit event per ask that really runs: after the owner's checks
 * (exposed, loadable, not in the chain, the daily cap) and never for a refusal or a retried POST. The events carry
 * who and which agent, never the message.
 */
export function auditedPeerRuns(
  asks: Pick<AgentAsks, 'runForPeer' | 'sideForPeer'>,
  record: (e: PeerAuditEvent) => void
): Pick<PeerAskDeps, 'run' | 'side'> {
  return {
    run: (peer, body, signal, onState) => {
      let seen = false
      // The first state report is made once the chat exists, which is after every refusal.
      return asks.runForPeer(peer, body, signal, (s) => {
        if (!seen) {
          seen = true
          record({ peer, kind: 'ask', agent: body.agent, chatId: s.chatId ?? '' })
        }
        onState(s)
      })
    },
    side: (peer, body, signal, onState) =>
      asks.sideForPeer(peer, body, signal, (chatId) => record({ peer, kind: 'side', agent: body.agent, chatId }), onState)
  }
}
