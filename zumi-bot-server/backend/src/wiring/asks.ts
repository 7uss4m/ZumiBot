import { randomUUID } from 'node:crypto'
import type { ChatPush } from '@zumibot/shared/types'
import type { AgentStore } from '../core/agents/agentStore'
import { askRoster } from '../core/asks/askPrompt'
import { serveAskIpc } from '../core/asks/askIpc'
import { AgentAsks, type AgentAsksDeps } from '../core/asks/askService'
import type { SideQuestions } from '../core/btw/sideQuestions'
import type { ChatService } from '../core/chat/chatService'
import type { PeerClient } from '../core/peers/peerClient'
import { PeerReplies } from '../core/peers/peerReplies'
import type { PeerStore } from '../core/peers/peerStore'
import type { ChatStore } from '../core/store/chatStore'
import { scrubbedAsks } from '../core/vault/scrubBridges'
import type { WiringContext } from './context'

export interface AsksNeeds {
  agents: Pick<AgentStore, 'list'>
  chats: ChatStore
  push(p: ChatPush): void
  scrubOf(agent: string): ReadonlyMap<string, string>
  // Late: B's turn runs through ChatService, and a side ask through SideQuestions, both built further down.
  chatService: () => Pick<ChatService, 'runAsked' | 'setRemotePending' | 'claimWhenFree' | 'release'>
  side: () => Pick<SideQuestions, 'askFrom'>
  // Only a server that can be an owner has one (wiring/peers.ts); absent: no peer can ask.
  peerOwner?: AgentAsksDeps['peerOwner']
  // Late, like the services above: the paired servers this one may ask, and the client that asks them.
  peers: () => { store: Pick<PeerStore, 'outbound' | 'serverId'>; client: Pick<PeerClient, 'ask' | 'side'> }
}

/** Agent asks (docs/architecture/agent-asks.md): one agent asking another, and the agents' socket for it. */
export async function wireAsks(ctx: Pick<WiringContext, 'undo' | 'now' | 'bridgeHttp'>, needs: AsksNeeds) {
  const { agents } = needs
  // A not-mine peer's reply waits here for the owner's OK (peer-asks.md). It takes the chat while it waits, so no turn rewrites its card.
  const peerReplies = new PeerReplies({
    store: needs.chats,
    push: needs.push,
    claim: async (chatId, signal, onStop) => {
      const r = await needs.chatService().claimWhenFree(chatId, signal, onStop)
      return r && (() => needs.chatService().release(chatId, r))
    },
    pending: (chatId, key, n, agent) => needs.chatService().setRemotePending(chatId, key, n, agent),
    now: ctx.now,
    newId: randomUUID
  })
  const asks = new AgentAsks({
    agents: () => agents.list(),
    chats: needs.chats,
    run: (id, o) => needs.chatService().runAsked(id, o),
    peers: {
      outbound: () => needs.peers().store.outbound(),
      serverId: () => needs.peers().store.serverId(),
      client: {
        ask: (...a) => needs.peers().client.ask(...a),
        side: (...a) => needs.peers().client.side(...a)
      }
    },
    remotePending: (chatId, key, n, agent) => needs.chatService().setRemotePending(chatId, key, n, agent),
    holdReply: (chatId, o) => peerReplies.hold(chatId, o),
    side: (id, o) => needs.side().askFrom(id, o),
    push: needs.push,
    ...(needs.peerOwner ? { peerOwner: needs.peerOwner } : {})
  })
  const askIpc = await serveAskIpc({ service: scrubbedAsks(asks, needs.scrubOf), http: ctx.bridgeHttp })
  ctx.undo.push('askIpc', () => askIpc.close())
  // Who an agent may ask: its main runs and its side runs list the same agents.
  // A paired server's agents (their last list) join it, as `name@label`.
  const askRosterOf = async (agent: string): Promise<{ name: string; description: string }[]> =>
    askRoster(
      await agents.list(),
      agent,
      await needs
        .peers()
        .store.outbound()
        .catch(() => [])
    )
  return { asks, askIpc, askRosterOf, peerReplies }
}
