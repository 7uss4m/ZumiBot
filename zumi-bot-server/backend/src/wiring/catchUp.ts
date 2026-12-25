import { chatSource } from '@zumibot/shared/privateChat'
import { runCatchUp } from '../core/chat/catchUp'
import { CatchUps } from '../core/chat/catchUpService'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface CatchUpNeeds {
  chats: ChatStore
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
}

/** Catch me up: a one-line summary at the New line of a chat opened with a long unread part. */
export function wireCatchUp(ctx: Pick<WiringContext, 'home'>, needs: CatchUpNeeds) {
  const { claude, runEnv } = needs
  const catchUps = new CatchUps({
    store: needs.chats,
    read: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) return null
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runCatchUp({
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
  return { catchUps }
}
