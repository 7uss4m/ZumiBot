import { chatSource } from '@zumibot/shared/privateChat'
import type { ChatPush } from '@zumibot/shared/types'
import type { ChatService } from '../core/chat/chatService'
import { runReplyOptions } from '../core/chat/replyOptions'
import { ReplyOptions } from '../core/chat/replyOptionsService'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface ReplyOptionsNeeds {
  chats: ChatStore
  settings: Pick<SettingsStore, 'get'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
  push(p: ChatPush): void
  // Late: built further down; only ever called once a chat goes idle, by which time it exists.
  chatService: () => Pick<ChatService, 'isRunning'>
}

/** Suggested replies: a chat gone idle on a reply that asks the user gets their likely next messages. */
export function wireReplyOptions(ctx: Pick<WiringContext, 'home'>, needs: ReplyOptionsNeeds) {
  const { claude, runEnv } = needs
  const replyOptions = new ReplyOptions({
    store: needs.chats,
    push: needs.push,
    enabled: async () => (await needs.settings.get()).suggestedReplies,
    running: (chatId) => needs.chatService().isRunning(chatId),
    read: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) return null
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runReplyOptions({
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
  return { replyOptions }
}
