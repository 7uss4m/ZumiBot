import type { AgentStore } from '../core/agents/agentStore'
import { serveRecallIpc } from '../core/recall/recallIpc'
import { RecallService } from '../core/recall/recallService'
import type { SearchIndex } from '../core/search/searchIndex'
import type { ChatStore } from '../core/store/chatStore'
import type { WiringContext } from './context'

/** Hive recall (docs/architecture/recall.md): the agents' socket onto the message index. */
export async function wireRecall(
  ctx: Pick<WiringContext, 'undo' | 'bridgeHttp'>,
  needs: { agents: Pick<AgentStore, 'list'>; search: SearchIndex; chats: ChatStore }
) {
  // An agent's `recall:` read fresh on every turn and every call, so turning it off stops a running turn's next call.
  const recallScopeOf = async (agent: string) =>
    (await needs.agents.list()).find((a) => a.name === agent && a.error === null)?.recall ?? null
  const recallIpc = await serveRecallIpc({
    service: new RecallService({ index: needs.search, store: needs.chats, scopeOf: recallScopeOf }),
    http: ctx.bridgeHttp
  })
  ctx.undo.push('recallIpc', () => recallIpc.close())
  return { recallScopeOf, recallIpc }
}
