import type { ChatPush } from '@zumibot/shared/types'
import type { TaskQueue } from '../core/chat/taskQueue'
import { GoalLoop } from '../core/goals/goalLoop'
import type { ChatStore } from '../core/store/chatStore'

export interface GoalsNeeds {
  chats: ChatStore
  push(p: ChatPush): void
  // Late: built after this. No nudge can go before the server listens (no turn has ended yet).
  tasks: () => Pick<TaskQueue, 'submit'>
}

/** `/reach-goal` (docs/architecture/reach-goal.md): the loop that sends the agent back to work until it says the goal is met. */
export function wireGoals(needs: GoalsNeeds) {
  const { chats } = needs
  const goals = new GoalLoop({
    get: (id) => chats.get(id),
    items: (id) => chats.loadItems(id),
    patch: async (id, fn) => {
      const meta = await chats.patchInPlace(id, fn)
      if (meta) needs.push({ chatId: id, kind: 'meta', meta })
    },
    submit: (chatId, text, run) =>
      needs.tasks().submit(chatId, text, [], undefined, undefined, undefined, undefined, 'run', undefined, { run }),
    now: () => Date.now()
  })
  return { goals }
}
