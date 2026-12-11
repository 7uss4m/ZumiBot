import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { engineOfAgent } from '@zumibot/shared/engine'
import { splitTodo } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { AgentStore } from '../core/agents/agentStore'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { ChatService } from '../core/chat/chatService'
import { CommandResolver } from '../core/chat/commandResolver'
import type { GroupService } from '../core/chat/groupService'
import { LaterSends } from '../core/chat/laterSends'
import { LimitResumes } from '../core/chat/limitResumes'
import { TaskQueue } from '../core/chat/taskQueue'
import type { ExtensionsService } from '../core/extensions/extensionsService'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { ChatStore } from '../core/store/chatStore'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'

export interface TaskQueueNeeds {
  chats: ChatStore
  chatService: ChatService
  groupService: GroupService
  files: AttachmentStore
  push: (p: ChatPush) => void
  // Late, like the three below: each is built after the queue and itself sends into it.
  limits: () => LimitResumes
  runner: () => RoutineRunner
  workflowRunner: () => WorkflowRunner
  spendCaps: () => SpendCaps
  // Late too (wireInvites runs before the queue, but a closure keeps the order free): a queued guest message whose invite is over its cap.
  guestCapped: (chat: ChatMeta) => boolean
  // Turbo and the cap that cannot count, read again when a queued guest message starts.
  guestRefusal: (chat: ChatMeta) => Promise<string | null>
}

/** The chat task queue: every message to a chat, from a tab, a channel, a routine, a workflow or a wake, goes through it. */
export function wireTaskQueue(needs: TaskQueueNeeds) {
  const { chats, chatService, groupService, files, push, limits, runner, workflowRunner, spendCaps, guestCapped, guestRefusal } = needs
  const tasks = new TaskQueue({
    store: chats,
    chats: chatService,
    groups: groupService,
    files,
    push,
    now: () => Date.now(),
    newId: () => randomUUID(),
    onNewTurn: (id) => limits().cancel(id),
    limitChecked: (id) => limits().settled(id),
    onResume: (id, messageId) => {
      runner().chatResumed(id, messageId)
      workflowRunner().chatResumed(id, messageId)
    },
    capOverride: (id, cap) => spendCaps().override(id, cap),
    guestCapped,
    guestRefusal
  })
  return { tasks }
}

export interface LimitsAndLaterNeeds {
  agents: AgentStore
  chats: ChatStore
  chatService: ChatService
  extensions: ExtensionsService
  tasks: TaskQueue
  push: (p: ChatPush) => void
}

/** Usage limit waits (docs/architecture/usage-limit-waits.md), `/` command resolving, and `/later` messages: all go in through the queue. */
export function wireLimitsAndLater(needs: LimitsAndLaterNeeds) {
  const { agents, chats, chatService, extensions, tasks, push } = needs
  const limits = new LimitResumes({
    store: chats,
    tasks,
    // True for group rooms too: GroupService claims its chat through ChatService.
    isRunning: (id) => chatService.isRunning(id),
    push,
    now: () => Date.now(),
    newId: () => randomUUID()
  })
  const commands = new CommandResolver({
    store: chats,
    commandsOf: (n) => agents.commandsOf(n),
    agentOf: async (n) => (await agents.list().catch(() => [])).find((a) => a.name === n),
    // An unreadable agents list or a failed probe means no engine rows: the text goes out as typed.
    engineCommandsOf: async (agent, folder, o) => {
      const runOn = o?.engine
      if (o?.cachedOnly) {
        const hit = await extensions.cachedEngineCommands(folder, agent, runOn).catch(() => null)
        if (hit) return hit
        // A cold cache never holds up a send: a Claude command goes out as typed (only its chip is lost); a Codex skill needs the list.
        const found = (await agents.list().catch(() => [])).find((a) => a.name === agent)
        if (!(runOn === 'codex' || (found && engineOfAgent(found) === 'codex'))) return null
      }
      return extensions.engineCommands(folder, agent, runOn).catch(() => null)
    }
  })
  // `/later` messages (agent-commands.md, /later): each goes in at its time as the user's own, resolved as a typed message would be then.
  const laterSends = new LaterSends({
    store: chats,
    send: async (chatId, text, at, messageId) => {
      const { todo, rest } = splitTodo(text)
      const command = await commands.forSend(chatId, rest)
      const asks = todo || command?.todos === true ? (true as const) : undefined
      // Settles once the message is stored or queued, not when its turn ends; `once` under its own id, so one already in
      // the chat (sent just before a crash) is not sent again.
      await new Promise<void>((resolve, reject) => {
        tasks
          .submit(chatId, text, [], undefined, messageId, command, asks, 'later', undefined, {
            once: true,
            later: at,
            committed: () => resolve()
          })
          .catch(reject)
      })
    },
    push,
    now: () => Date.now(),
    newId: () => randomUUID()
  })
  return { limits, commands, laterSends }
}
