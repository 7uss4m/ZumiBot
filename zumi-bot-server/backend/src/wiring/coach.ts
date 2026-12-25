import { chatSource } from '@zumibot/shared/privateChat'
import { readFile as readFileText } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentStore } from '../core/agents/agentStore'
import type { ChatService } from '../core/chat/chatService'
import { AgentCoach } from '../core/coach/agentCoach'
import { CoachActions } from '../core/coach/coachActions'
import { runCoach } from '../core/coach/coachCall'
import { CoachStore } from '../core/coach/coachStore'
import type { MemoryStore } from '../core/memory/memoryStore'
import type { RatingStore } from '../core/ratings/ratingStore'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface CoachNeeds {
  agents: Pick<AgentStore, 'list' | 'read'>
  chats: ChatStore
  memoryStore: MemoryStore
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordCoach'>
  ratings: Pick<RatingStore, 'read'>
  // Late: built further down; only ever called from a sweep, by which time it exists.
  chatService: () => Pick<ChatService, 'isRunning'>
}

/** Agent Coach (docs/architecture/agent-coach.md): after a chat goes quiet, Haiku reads the user's corrections and proposes rules. */
export function wireCoach(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home' | 'claudeDir' | 'broadcast'>, needs: CoachNeeds) {
  const { agents, chats, memoryStore, claude, runEnv } = needs
  const { home, claudeDir } = ctx
  const coachStore = new CoachStore(join(ctx.dataDir, 'coach.json'))
  // An empty payload: a proposal's text never rides an event, the tab asks coach:list.
  const coachChanged = (): void => ctx.broadcast({ event: 'coach:changed', payload: {} })
  const coachActions = new CoachActions({
    store: coachStore,
    chats,
    agents: () => agents.list(),
    memory: memoryStore,
    agentsDir: ctx.config.agentsDir,
    home,
    claudeDir,
    changed: coachChanged,
    now: () => Date.now()
  })
  const agentCoach = new AgentCoach({
    store: coachStore,
    ratings: needs.ratings,
    chats,
    agents: () => agents.list(),
    readAgent: (filePath) => agents.read(filePath),
    memoryIndex: async (agent) => {
      try {
        return await readFileText(join(memoryStore.dirOf(agent), 'MEMORY.md'), 'utf8')
      } catch {
        return null // none yet, or an agent name the store refuses
      }
    },
    running: (chatId) => needs.chatService().isRunning(chatId),
    read: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) return null
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runCoach({
        source: chatSource(await needs.chats.get(chatId)),
        bin,
        cwd: home,
        env: runEnv.env(),
        input,
        signal,
        onCost: (c, id) => needs.usage.recordCoach(chatId, c, id, Date.now())
      })
    },
    changed: coachChanged,
    home,
    claudeDir,
    now: () => Date.now()
  })
  return { coachStore, coachChanged, coachActions, agentCoach }
}
