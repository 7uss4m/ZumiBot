import type { ChatPush } from '@zumibot/shared/types'
import type { AgentStore } from '../core/agents/agentStore'
import { askRoster } from '../core/asks/askPrompt'
import { serveAskIpc } from '../core/asks/askIpc'
import { AgentAsks } from '../core/asks/askService'
import type { SideQuestions } from '../core/btw/sideQuestions'
import type { ChatService } from '../core/chat/chatService'
import type { ChatStore } from '../core/store/chatStore'
import { scrubbedAsks } from '../core/vault/scrubBridges'
import type { WiringContext } from './context'

export interface AsksNeeds {
  agents: Pick<AgentStore, 'list'>
  chats: ChatStore
  push(p: ChatPush): void
  scrubOf(agent: string): ReadonlyMap<string, string>
  // Late: B's turn runs through ChatService, and a side ask through SideQuestions, both built further down.
  chatService: () => Pick<ChatService, 'runAsked'>
  side: () => Pick<SideQuestions, 'askFrom'>
}

/** Agent asks (docs/architecture/agent-asks.md): one agent asking another, and the agents' socket for it. */
export async function wireAsks(ctx: Pick<WiringContext, 'undo'>, needs: AsksNeeds) {
  const { agents } = needs
  const asks = new AgentAsks({
    agents: () => agents.list(),
    chats: needs.chats,
    run: (id, o) => needs.chatService().runAsked(id, o),
    side: (id, o) => needs.side().askFrom(id, o),
    push: needs.push
  })
  const askIpc = await serveAskIpc({ service: scrubbedAsks(asks, needs.scrubOf) })
  ctx.undo.push('askIpc', () => askIpc.close())
  // Who an agent may ask: its main runs and its side runs list the same agents.
  const askRosterOf = async (agent: string): Promise<{ name: string; description: string }[]> => askRoster(await agents.list(), agent)
  return { asks, askIpc, askRosterOf }
}
