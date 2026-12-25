import { randomUUID } from 'node:crypto'
import { shiftNoteOpen } from '@zumibot/shared/nightShift'
import { emptyTodos, openTodos } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { WorkflowEvent } from '@zumibot/shared/workflowEvents'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { ChatTmp } from '../core/chat/chatTmp'
import type { NightShiftStore } from '../core/nightShift/nightShiftStore'
import { agentReminders } from '../core/reminders/agentReminders'
import { createCardSweep } from '../core/reminders/cardSweep'
import type { ReminderService } from '../core/reminders/reminderService'
import type { TodoWatches } from '../core/routines/watchService'
import type { ChatStore } from '../core/store/chatStore'
import { migrateToBoard } from '../core/todos/boardMigration'
import { serveTodoIpc } from '../core/todos/todoIpc'
import { cardLink, TodoService, type TodoServiceDeps } from '../core/todos/todoService'
import { scrubbedReminders, scrubbedTodos, scrubbedWatches } from '../core/vault/scrubBridges'
import { todoEvent } from '../core/workflows/workflowEventSources'
import type { WiringContext } from './context'
import { RoutedTodos } from '../core/hub/hubBoard'
import type { HubClient } from '../core/hub/hubClient'
import { PeerChatLinks } from '../core/hub/hubOwner'

// A server wired without a hub client (tests): the board is always the local one.
const noHub = {
  boardOn: () => false,
  routinesOn: () => false,
  workflowsOn: () => false,
  youAre: () => Promise.reject(new Error('No hub is set.')),
  call: () => Promise.reject(new Error('No hub is set.')),
  agent: () => Promise.reject(new Error('No hub is set.')),
  hook: () => Promise.reject(new Error('No hub is set.')),
  stage: () => Promise.reject(new Error('No hub is set.')),
  file: () => Promise.resolve(null),
  assignees: () => Promise.resolve([])
}

export interface TodosNeeds {
  chats: ChatStore
  files: AttachmentStore
  tmp: Pick<ChatTmp, 'ensure'>
  nightShiftStore: Pick<NightShiftStore, 'open' | 'settings'>
  fireChatEvent(chatId: string, build: (meta: ChatMeta | null) => WorkflowEvent | null): void
  scrubOf(agent: string): ReadonlyMap<string, string>
  // Fills push's board slot: a task chat's turn moves its card.
  setTodoPush(fn: (p: ChatPush) => void): void
  // A card done or removed closes its reminders; an agent's `remind` adds one (docs/architecture/reminders.md).
  reminders: Pick<ReminderService, 'closeCardsNotIn' | 'add'>
  // The page's zone, else the server's: an agent's `remind` reads its time words in it.
  timeZone(): Promise<string>
  // Late: the watch service needs the scheduler, which is built after this (see wireWatches).
  watches: () => TodoWatches
  // Hub (docs/architecture/hub.md): chats of paired servers the board's rules read cards from, the board changing for
  // their long-polls, and the client that sends this server's board calls to its hub while that holds the board.
  links?: PeerChatLinks
  boardChanged?(): void
  hubClient?: Pick<
    HubClient,
    'boardOn' | 'routinesOn' | 'workflowsOn' | 'youAre' | 'call' | 'agent' | 'hook' | 'stage' | 'file' | 'assignees'
  >
  // Every chat push, after the board's own (the hub worker reports a hub task chat's turn start).
  alsoPush?(p: ChatPush): void
  // Late: a removed card's clip goes with it (proof-reel.md). Never throws into the board's write.
  cardsChanged?(): void
  // Late: the twin (twin.md) is built after the board; null until then, and its hooks never throw into the board's calls.
  twinBoard?: () => Pick<TodoServiceDeps, 'twinAnswer' | 'onAnswered'> | null
}

/** The to-do board (docs/architecture/todos.md): the old per-chat lists moved onto it once, its service and the agents' socket. */
export async function wireTodos(ctx: Pick<WiringContext, 'config' | 'out' | 'broadcast' | 'undo' | 'bridgeHttp'>, needs: TodosNeeds) {
  const { chats, files } = needs
  const links = needs.links ?? new PeerChatLinks()
  // Once, before the hub serves any call: every chat's own to-do list from before the board moves onto it.
  try {
    const moved = await migrateToBoard({
      store: chats,
      copyFiles: (from, to, list) => files.copyFiles(from, to, list),
      removeFolder: (key) => files.removeChat(key),
      log: (l) => console.error(l)
    })
    if (moved > 0) ctx.out(`todo board: moved ${moved} to-dos from chats onto the board`)
  } catch (err) {
    // Only the code: an fs error names the data folder. The old lists stay where they were for the next start.
    const code = (err as { code?: unknown } | null)?.code
    console.error('todo board: migration failed', typeof code === 'string' ? code : 'error')
  }
  // Declared first: onChanged runs inside the service, which the sweep reads. Called only after todos exists.
  let sweepCards!: ReturnType<typeof createCardSweep>
  // Sent on every call, never deduped by rev: an agent turn's settle fires it again at the same rev.
  const todos = new TodoService({
    // A chat of a paired server is not in this store: its card link comes with each of its calls (hubOwner.ts).
    store: {
      get: async (id) => (await chats.get(id)) ?? links.meta(id),
      loadBoard: () => chats.loadBoard(),
      updateBoard: (fn) => chats.updateBoard(fn)
    },
    files,
    tmp: needs.tmp,
    now: () => Date.now(),
    newId: () => randomUUID(),
    onChanged: (rev) => {
      ctx.broadcast({ event: 'todos:changed', payload: { rev } })
      needs.boardChanged?.()
      // After the broadcast, and never throws into the board's write: an agent's tick or a removal reaches this too.
      sweepCards()
      needs.cardsChanged?.()
    },
    onAdded: (chatId, items, by) => needs.fireChatEvent(chatId, (meta) => todoEvent(meta, items, by)),
    // Lazy: reads the store per call, so a shift opened (or Night Shift turned off) after startup counts at once.
    shiftOpen: (item) => shiftNoteOpen(item, needs.nightShiftStore.open(), needs.nightShiftStore.settings()),
    cardUrl: (id) => cardLink(ctx.config, id),
    twinAnswer: async (o) => (await needs.twinBoard?.()?.twinAnswer?.(o)) ?? null,
    onAnswered: (item, answered) => needs.twinBoard?.()?.onAnswered?.(item, answered)
  })
  const openCardIds = async () => new Set(openTodos({ ...emptyTodos(), items: (await todos.list(null)).items }).map((i) => i.id))
  sweepCards = createCardSweep({
    openCardIds,
    close: (readOpen) => needs.reminders.closeCardsNotIn(readOpen),
    log: (l) => console.error(l)
  })
  // A comment whose routing call a stop cut short would show it is picking for ever: it asks nobody.
  await todos.clearRouting().catch((err) => {
    const code = (err as { code?: unknown } | null)?.code
    console.error('todo board: clearing routing comments failed', typeof code === 'string' ? code : 'error')
  })
  // A task chat's turn moves its card: In progress when it starts, then Blocked, In review or back to New as it ends.
  needs.setTodoPush((p) => {
    todos.chatPush(p)
    needs.alsoPush?.(p)
  })
  // The agents' to-do tools reach the same service through this socket; ChatService hands out a capability per turn.
  // Text that arrives over a bridge is scrubbed with the owner agent's grants before it is stored.
  const watches: TodoWatches = {
    create: (chatId, agent, call) => needs.watches().create(chatId, agent, call),
    edit: (chatId, agent, id, call) => needs.watches().edit(chatId, agent, id, call),
    list: (chatId) => needs.watches().list(chatId),
    stop: (chatId, id) => needs.watches().stop(chatId, id)
  }
  // The local board, or the hub's while it holds this server's board; agents' text is scrubbed before it leaves either way.
  const routed = new RoutedTodos({
    local: todos,
    client: needs.hubClient ?? noHub,
    chat: (id) => chats.get(id),
    files,
    getFiles: (chatId, id, fileId, item) => todos.agentGetFiles(chatId, id, fileId, item)
  })
  const todoIpc = await serveTodoIpc({
    service: scrubbedTodos(routed, needs.scrubOf),
    watches: scrubbedWatches(watches, needs.scrubOf),
    reminders: scrubbedReminders(
      agentReminders({ reminders: needs.reminders, timeZone: needs.timeZone, openCardIds, now: () => Date.now() }),
      needs.scrubOf
    ),
    http: ctx.bridgeHttp
  })
  ctx.undo.push('todoIpc', () => todoIpc.close())
  return { todos, routed, todoIpc, sweepCards }
}
