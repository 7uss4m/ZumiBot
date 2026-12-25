import { chatSource } from '@zumibot/shared/privateChat'
import { runRewrite } from '../core/chat/rewrite'
import { Rewrites } from '../core/chat/rewriteService'
import type { AgentStore } from '../core/agents/agentStore'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface RewriteNeeds {
  chats: ChatStore
  agents: Pick<AgentStore, 'list'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
}

/** The composer's Rewrite: Haiku turns the draft into a clear task, using the agent's description and the last reply. */
export function wireRewrite(ctx: Pick<WiringContext, 'home'>, needs: RewriteNeeds) {
  const { claude, runEnv } = needs
  const rewrites = new Rewrites({
    store: needs.chats,
    description: async (agent) => (await needs.agents.list()).find((a) => a.name === agent)?.description ?? '',
    read: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) return null
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runRewrite({
        source: chatSource(await needs.chats.get(chatId)),
        bin,
        cwd: ctx.home,
        env: runEnv.env(),
        input,
        signal,
        onCost: (c, id) => needs.usage.recordModerator(chatId, c, id, Date.now())
      })
    }
  })
  return { rewrites }
}
