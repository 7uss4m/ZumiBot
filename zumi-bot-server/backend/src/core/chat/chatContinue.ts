import type { ChatMeta } from '@zumibot/shared/types'
import { UNTITLED_CHAT } from '@zumibot/shared/roomClone'
import type { ChatStore } from '../store/chatStore'

export interface ContinueDeps {
  store: Pick<ChatStore, 'get' | 'create'>
  /** An agent bound to its own folder (Zumi Bot): it continues there, not in the chat's. */
  builtInCwd(agentName: string): string | null
  now(): number
}

/**
 * Continue with…: a new single chat with another agent (or the same one) in the same folder, with no history. The
 * handoff the user accepted is the only thing it starts from. "Allow for this chat" keys stay behind: they were granted
 * to the earlier agent, and copying them would hand that trust to a different one. The source chat is never changed.
 * `engine` 'codex' is Continue on Codex: the same Claude agent, run on Codex in the new chat (usage-limit-waits.md).
 */
export async function continueChat(
  d: ContinueDeps,
  chatId: string,
  agentName: string,
  title: string,
  handoff: string | null,
  engine?: 'codex'
): Promise<ChatMeta> {
  const src = await d.store.get(chatId)
  if (!src) throw new Error(`Chat not found: ${chatId}`)
  if (src.group) throw new Error('Not a single chat')
  const fixed = d.builtInCwd(agentName)
  // The worktree is shared, as Fork and Clone room share it; a fixed folder has none.
  const keep = fixed === null && src.worktree !== undefined
  return d.store.create(agentName, fixed ?? src.cwd, {
    title,
    ...(keep ? { worktree: src.worktree } : {}),
    ...(engine ? { engine } : {}),
    ...(handoff !== null
      ? { handoff: { text: handoff, from: { chatId: src.id, title: src.title.trim() || UNTITLED_CHAT }, at: d.now() } }
      : {})
  })
}
