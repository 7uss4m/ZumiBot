import { chatSource } from '@zumibot/shared/privateChat'
import type { GitChangesService } from '../core/git/changes'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { ChatStore } from '../core/store/chatStore'
import { runTour } from '../core/tour/tourCall'
import { DiffTours, TOUR_NO_CLAUDE, TourError } from '../core/tour/tourService'
import type { UsageService } from '../core/usage/usageService'
import type { VaultStore } from '../core/vault/vaultStore'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface TourNeeds {
  chats: ChatStore
  feed: Pick<ItemsFeed, 'peek'>
  gitChanges: Pick<GitChangesService, 'snapshot' | 'fingerprint'>
  vault: Pick<VaultStore, 'secrets'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
}

/** The Changes panel's Tour: one Sonnet call that orders a diff for its reviewer. */
export function wireTour(ctx: Pick<WiringContext, 'home' | 'broadcast' | 'now'>, needs: TourNeeds) {
  const { chats, claude, runEnv } = needs
  const tours = new DiffTours({
    chat: (id) => chats.get(id),
    items: async (id) => needs.feed.peek(id) ?? (await chats.loadItems(id)),
    git: needs.gitChanges,
    secrets: () => needs.vault.secrets(),
    call: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) throw new TourError(TOUR_NO_CLAUDE)
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runTour({
        source: chatSource(await needs.chats.get(chatId)),
        bin,
        cwd: ctx.home,
        env: runEnv.env(),
        input,
        signal,
        onCost: (c, id) => needs.usage.recordModerator(chatId, c, id, ctx.now())
      })
    },
    changed: (chatId) => ctx.broadcast({ event: 'chats:tour', payload: { chatId } }),
    now: ctx.now
  })
  return { tours }
}
