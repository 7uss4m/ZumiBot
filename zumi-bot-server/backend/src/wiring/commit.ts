import { chatSource } from '@zumibot/shared/privateChat'
import type { GitChangesService } from '../core/git/changes'
import { CommitMessages, NO_COMMIT_CLAUDE, runCommitMessage } from '../core/git/commitMessages'
import type { Git } from '../core/git/git'
import { GitStaging } from '../core/git/staging'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageService } from '../core/usage/usageService'
import type { VaultStore } from '../core/vault/vaultStore'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface CommitNeeds {
  chats: ChatStore
  feed: Pick<ItemsFeed, 'peek'>
  git: Git
  gitChanges: GitChangesService
  vault: Pick<VaultStore, 'secrets'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
}

/** The Changes panel's stage, discard and commit, and its written commit message (docs/architecture/git-commit.md). */
export function wireCommit(ctx: Pick<WiringContext, 'home' | 'now'>, needs: CommitNeeds) {
  const { chats, claude, runEnv } = needs
  const gitStaging = new GitStaging(needs.git, needs.gitChanges)
  const commitMessages = new CommitMessages({
    chat: (id) => chats.get(id),
    items: async (id) => needs.feed.peek(id) ?? (await chats.loadItems(id)),
    git: needs.gitChanges,
    secrets: () => needs.vault.secrets(),
    call: async (chatId, input, signal) => {
      const bin = await claude.locate()
      if (!bin) throw new Error(NO_COMMIT_CLAUDE)
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runCommitMessage({
        source: chatSource(await chats.get(chatId)),
        bin,
        cwd: ctx.home,
        env: runEnv.env(),
        input,
        signal,
        onCost: (c, id) => needs.usage.recordModerator(chatId, c, id, ctx.now())
      })
    }
  })
  return { gitStaging, commitMessages }
}
