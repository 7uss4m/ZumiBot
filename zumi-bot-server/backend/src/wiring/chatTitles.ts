import { chatSource } from '@zumibot/shared/privateChat'
import type { ChatPush } from '@zumibot/shared/types'
import { runChatTitle } from '../core/chat/chatTitle'
import { ChatTitles } from '../core/chat/chatTitleService'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface ChatTitlesNeeds {
  chats: ChatStore
  settings: Pick<SettingsStore, 'get'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
  push(p: ChatPush): void
}

/** AI chat titles: a chat is named by Haiku after its first reply, and on Rename with AI. */
export function wireChatTitles(ctx: Pick<WiringContext, 'home'>, needs: ChatTitlesNeeds) {
  const { claude, runEnv } = needs
  const chatTitles = new ChatTitles({
    store: needs.chats,
    push: needs.push,
    enabled: async () => (await needs.settings.get()).aiTitles,
    name: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) return null
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runChatTitle({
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
  return { chatTitles }
}
