import { randomBytes } from 'node:crypto'
import type { ChatPush } from '@zumibot/shared/types'
import type { TaskQueue } from '../core/chat/taskQueue'
import { GitChangesService } from '../core/git/changes'
import { ConflictRadar } from '../core/git/conflictRadar'
import { type Git, makeGit } from '../core/git/git'
import { WorktreeService } from '../core/git/worktrees'
import { createGhLocator } from '../core/github/gh'
import { PrWatcher } from '../core/github/prWatcher'
import { PullRequests } from '../core/github/pullRequests'
import type { NightShift } from '../core/nightShift/nightShift'
import type { ChatStore } from '../core/store/chatStore'
import type { TodoService } from '../core/todos/todoService'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'
import type { RunEnv } from './engines'

/** Git and each chat's worktree (docs/architecture/worktrees.md). */
export function wireWorktrees(needs: { runEnv: Pick<RunEnv, 'env'>; chats: ChatStore; push(p: ChatPush): void }) {
  // Reads the run env lazily and never awaits ready(): that spawns a login shell (seconds), and a plain chat create
  // asks git (topOf) before any turn. Until a turn readies it, git runs on the service's own PATH, which has git.
  const git: Git = makeGit(() => needs.runEnv.env())
  // Built before chatService, which will call ensure.
  const worktrees = new WorktreeService({
    git,
    store: needs.chats,
    push: (meta) => needs.push({ chatId: meta.id, kind: 'meta', meta }),
    hex: () => randomBytes(3).toString('hex'),
    log: (line) => console.error(line)
  })
  return { git, worktrees }
}

/**
 * Conflict radar and the shared git-changes reader (docs/architecture/conflict-radar.md): watches live chats
 * (worktree, agent-own worktree, and recent plain checkouts) for overlapping file edits and broadcasts
 * `chats:conflicts` only when the set changes.
 */
export function wireConflictRadar(
  ctx: Pick<WiringContext, 'broadcast' | 'now'>,
  needs: {
    chats: ChatStore
    git: Git
    feed: ItemsFeed
    onPush(fn: (p: ChatPush) => void): () => void
  }
) {
  const gitChanges = new GitChangesService(needs.git)
  const conflictRadar = new ConflictRadar({
    chats: needs.chats,
    changes: gitChanges,
    itemsOf: (id) => async () => needs.feed.peek(id) ?? (await needs.chats.loadItems(id)),
    broadcast: (payload) => ctx.broadcast({ event: 'chats:conflicts', payload }),
    log: (line) => console.error(line),
    now: ctx.now
  })
  const off = needs.onPush((p) => {
    if (p.kind === 'meta') conflictRadar.metaChanged(p.meta)
  })
  return {
    gitChanges,
    conflictRadar,
    stop: () => {
      off()
      conflictRadar.stop()
    }
  }
}

export interface PullRequestsNeeds {
  chats: ChatStore
  git: Git
  todos: TodoService
  tasks: TaskQueue
  push: (p: ChatPush) => void
  // Late: built further down; a PR's change only reaches it once a shift is open.
  nightShift: () => NightShift
}

/** Pull requests from a chat's worktree branch, through the gh CLI (docs/architecture/review-loop.md); ZumiBot stores no GitHub token. */
export async function wirePullRequests(needs: PullRequestsNeeds) {
  const { chats, git, todos, tasks, push, nightShift } = needs
  // Pull requests from a chat's worktree branch, through the gh CLI. ZumiBot stores no GitHub token.
  const ghLocator = createGhLocator()
  const pullRequests = new PullRequests({
    git,
    gh: ghLocator.gh,
    ghState: () => ghLocator.state(),
    forgetAuth: () => ghLocator.forgetAuth(),
    store: chats,
    card: (todoId) => todos.card(todoId).catch(() => null),
    mirror: (todoId, pr) => todos.setCardPr(todoId, pr),
    submit: (chatId, text, via) =>
      via ? tasks.submit(chatId, text, [], undefined, via.messageId, undefined, undefined, 'shift') : tasks.submit(chatId, text, []),
    push,
    now: () => Date.now()
  })
  const prWatcher = new PrWatcher({
    read: (chatId) => pullRequests.refreshPr(chatId),
    chat: (chatId) => chats.get(chatId),
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    now: () => Date.now(),
    log: (line) => console.error(line),
    onChange: (chatId, pr) => nightShift().prChanged(chatId, pr)
  })
  // A PR whose checks were still running when the server stopped is picked up again, and nothing else is polled.
  for (const meta of await chats.list()) prWatcher.watch(meta)
  return { ghLocator, pullRequests, prWatcher }
}
