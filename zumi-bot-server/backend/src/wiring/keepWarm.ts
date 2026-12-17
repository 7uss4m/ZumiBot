import { chatEngine, engineCaps, markEngine } from '@zumibot/shared/engine'
import { isArchived } from '@zumibot/shared/archive'
import type { ChatPush } from '@zumibot/shared/types'
import type { AgentStore } from '../core/agents/agentStore'
import { KeepWarm } from '../core/btw/keepWarm'
import type { SideQuestions } from '../core/btw/sideQuestions'
import type { ChatService } from '../core/chat/chatService'
import { RoomSummaries } from '../core/chat/roomSummary'
import type { WorktreeService } from '../core/git/worktrees'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { UsageService } from '../core/usage/usageService'
import { devEnv } from '../devEnv'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface KeepWarmNeeds {
  agents: AgentStore
  chats: ChatStore
  settings: SettingsStore
  chatService: ChatService
  side: SideQuestions
  push: (p: ChatPush) => void
  claude: ClaudeLocator
  runEnv: RunEnv
  worktrees: WorktreeService
  usage: UsageService
}

/** Keep warm (docs/architecture/context-and-compact.md), whose pings are side runs, and room summaries for Room clone. */
export function wireKeepWarm(ctx: Pick<WiringContext, 'home'>, needs: KeepWarmNeeds) {
  const { home } = ctx
  const { agents, chats, settings, chatService, side, push, claude, runEnv, worktrees, usage } = needs
  // After side: its pings are side runs. In memory only, for sessions run here (see keepWarm.ts).
  const keepWarm: KeepWarm = new KeepWarm({
    settings: async () => (await settings.get()).keepWarm,
    chat: async (id) => {
      const meta = await chats.get(id)
      // A slot armed by a Claude-era context must not ping the abandoned Claude session once the agent is on Codex (null drops it).
      if (!meta || !engineCaps(markEngine(meta.sessionEngine)).keepWarm || !engineCaps(chatEngine(meta, await agents.list())).keepWarm)
        return null
      return { room: meta.group !== undefined, archived: isArchived(meta), asked: meta.asked !== undefined }
    },
    isRunning: (id) => chatService.isRunning(id),
    warm: (chatId, agent) => side.warm(chatId, agent),
    // The cache was read at `at`, so the cold notice measures from there. In place: the sidebar order stays.
    warmed: (chatId, agent, at) => {
      void chats
        .patchInPlace(chatId, (cur) => {
          if (cur.group) {
            const c = cur.group.context?.[agent]
            return c ? { group: { ...cur.group, context: { ...cur.group.context, [agent]: { ...c, at } } } } : null
          }
          return cur.context ? { context: { ...cur.context, at } } : null
        })
        .then((meta) => {
          if (meta) push({ chatId, kind: 'meta', meta })
        })
        .catch(() => {
          /* a ping's stamp never matters enough to fail */
        })
    },
    now: () => Date.now(),
    // Dev hook (ignored in production): pings seconds apart, so the e2e can watch one.
    ...(Number(devEnv('ZUMIBOT_TEST_KEEPWARM_MS')) > 0 ? { everyMs: Number(devEnv('ZUMIBOT_TEST_KEEPWARM_MS')) } : {}),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return { clear: () => clearTimeout(t) }
    }
  })
  const summaries = new RoomSummaries({
    store: chats,
    agents: () => agents.list(),
    bin: () => claude.locate(),
    env: async () => {
      await runEnv.ready()
      return runEnv.env()
    },
    ensureFolder: (id) => worktrees.ensureChat(id),
    home,
    claudeDir: process.env['CLAUDE_CONFIG_DIR'] || undefined,
    onCost: (chatId, c, id) => usage.recordSummary(chatId, c, id, Date.now())
  })
  return { keepWarm, summaries }
}
