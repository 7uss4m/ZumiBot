import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { hubBoardToLocal, hubItemToLocal, localToHubName, type HubAssignee } from '@zumibot/shared/hub'
import { TODO_FILES, type TodoBoard, type TodoItem, type TodoTouch } from '@zumibot/shared/todos'
import type { ChatMeta, TodoCardEdit, TodoCreateInput } from '@zumibot/shared/types'
import type { AttachmentStore } from '../attachments/attachmentStore'
import type { TodoIpcService } from '../todos/todoIpc'
import type { TodoService, TodoToolResult } from '../todos/todoService'
import type { TodoAgentAdd, TodoAgentEdit } from '../todos/todoTools'
import type { HubClient } from './hubClient'

// This server's board on its hub (docs/architecture/hub.md): the board page's RPC methods, the agents' to-do tools and
// the turn hooks around them, each sent to the hub while its Board switch is on, else to the local board as before.
// Names cross the wire in the hub's terms: our agents are `name@<you>` there, its own are plain.

type Handlers = Record<string, (...args: unknown[]) => Promise<unknown>>
type Client = Pick<
  HubClient,
  'boardOn' | 'routinesOn' | 'workflowsOn' | 'youAre' | 'call' | 'agent' | 'hook' | 'stage' | 'file' | 'assignees'
>

/** Board methods with no hub counterpart yet: refused while the hub holds the board, so nothing runs on a stale copy. */
const LOCAL_ONLY = ['todos:setNightAttempts', 'attempts:start', 'attempts:keep', 'attempts:cancel']
export const runsOnHub = (label: string): string => `That runs on the hub (${label}): open it there.`

export interface HubBoardDeps {
  client: Client
  files: Pick<AttachmentStore, 'stagedFile' | 'pathOf'>
}

/**
 * The RPC handlers with the board's methods sent to the hub while it holds the board. Arguments go through the hub's own
 * validators there; names are mapped both ways.
 */
export function hubRoutedHandlers(handlers: Handlers, d: HubBoardDeps): Handlers {
  const out: Handlers = { ...handlers }
  const on = (): boolean => d.client.boardOn()
  const names = async () => d.client.youAre()
  const toHub = async (name: string | null | undefined): Promise<string | null | undefined> => {
    if (typeof name !== 'string') return name
    const { label, you } = await names()
    return localToHubName(name, label, you)
  }
  const item = async (i: unknown): Promise<TodoItem> => {
    const { label, you } = await names()
    return hubItemToLocal(i as TodoItem, label, you)
  }
  const route = (method: string, viaHub: (...args: unknown[]) => Promise<unknown>): void => {
    const local = handlers[method]
    out[method] = (...args: unknown[]) => (on() ? viaHub(...args) : local ? local(...args) : Promise.reject(new Error('Unknown method')))
  }
  const call = (method: string) => (args: unknown[]) => d.client.call(method, args)
  for (const m of [
    'add',
    'check',
    'remove',
    'restore',
    'answer',
    'reply',
    'move',
    'setPriority',
    'comment',
    'editComment',
    'deleteComment'
  ])
    route(`todos:${m}`, (...args) => call(m)(args))
  route('todos:board', async () => {
    const { label, you } = await names()
    return hubBoardToLocal((await d.client.call('board', [])) as TodoBoard, label, you)
  })
  route('todos:list', async (chatId) => {
    const r = (await d.client.call('list', [chatId])) as { rev: number; items: TodoItem[] }
    return { rev: r.rev, items: await Promise.all(r.items.map(item)) }
  })
  route('todos:create', async (input) => {
    const i = (input ?? {}) as TodoCreateInput
    const next = i.assignee === undefined ? i : { ...i, assignee: await toHub(i.assignee) }
    return item(await d.client.call('create', [next]))
  })
  route('todos:assign', async (id, assignee, folder) => d.client.call('assign', [id, await toHub(assignee as string | null), folder]))
  // Images staged here go up to the hub first; the edit then names the hub's own staged ids.
  route('todos:edit', async (id, patch) => {
    const p = (patch ?? {}) as TodoCardEdit
    if (!Array.isArray(p.addFiles) || p.addFiles.length === 0) return d.client.call('edit', [id, p])
    const ids: string[] = []
    for (const staged of p.addFiles) {
      const file = await d.files.stagedFile(String(staged))
      if (!file) throw new Error('A file to add is gone. Add it again.')
      const name = file.split(/[\\/]/).pop() || 'file'
      ids.push((await d.client.stage(name, await fs.readFile(file))).id)
    }
    return d.client.call('edit', [id, { ...p, addFiles: ids }])
  })
  for (const m of LOCAL_ONLY)
    route(m, async () => {
      throw new Error(runsOnHub((await names()).label))
    })
  return out
}

/** The hub's agents a card here may go to, as this server names them (`name@<hub label>`). */
export async function hubAssignees(client: Client): Promise<HubAssignee[]> {
  if (!client.boardOn() && !client.routinesOn() && !client.workflowsOn()) return []
  const { label } = await client.youAre()
  return (await client.assignees()).map((a) => ({ ...a, name: `${a.name}@${label}` }))
}

export type TurnHooks = Pick<TodoService, 'note' | 'markSeen' | 'touch' | 'settle' | 'endTurn'>

export interface RoutedTodosDeps {
  local: TodoIpcService & TurnHooks
  client: Client
  /** The meta of a chat here: which card it works on or comments for, which the hub cannot read. */
  chat(chatId: string): Promise<ChatMeta | null>
  files: Pick<AttachmentStore, 'pathOf'>
  /** The local service's get_files, given the hub's card once its files are fetched into the same folder. */
  getFiles(chatId: string, id: string, fileId: string | undefined, item: TodoItem): Promise<TodoToolResult>
}

/**
 * The agents' to-do tools and the turn hooks around them: the local board, or the hub's while it holds the board. A turn
 * keeps the side it started on, so a switch flipped mid-turn does not split its touch between two boards.
 */
export class RoutedTodos implements TodoIpcService, TurnHooks {
  private readonly remoteTurns = new Map<string, TodoTouch | null>()

  constructor(private readonly d: RoutedTodosDeps) {}

  private remote(turn?: string): boolean {
    if (turn !== undefined && this.remoteTurns.has(turn)) return true
    return this.d.client.boardOn()
  }

  private async link(chatId: string): Promise<{ task?: string; comments?: string }> {
    const m = await this.d.chat(chatId)
    return { ...(m?.task ? { task: m.task.todoId } : {}), ...(m?.cardComments ? { comments: m.cardComments.todoId } : {}) }
  }

  private async tool(chatId: string, agent: string, turn: string, call: Record<string, unknown>, label = ''): Promise<string> {
    if (turn !== '' && !this.remoteTurns.has(turn)) this.remoteTurns.set(turn, null)
    const a = await this.d.client.agent({ op: 'tool', chatId, agent, turn, link: await this.link(chatId), args: { call, label } })
    if (turn !== '') this.remoteTurns.set(turn, (a.touch as TodoTouch | null | undefined) ?? null)
    return a.text ?? ''
  }

  /**
   * An assignee in the hub's terms, as list shows the board: `name@<hub label>` (how this server names the hub's agents)
   * drops its label; a plain name and any other `name@label` are already the hub's.
   */
  private async hubNames<T extends { assignee?: string | null }>(items: T[]): Promise<T[]> {
    if (!items.some((i) => typeof i.assignee === 'string' && i.assignee.includes('@'))) return items
    const { label } = await this.d.client.youAre()
    const suffix = `@${label}`
    return items.map((i) =>
      typeof i.assignee === 'string' && i.assignee.endsWith(suffix) && i.assignee.length > suffix.length
        ? { ...i, assignee: i.assignee.slice(0, -suffix.length) }
        : i
    )
  }

  agentList(chatId: string, agent: string): Promise<string> {
    return this.remote() ? this.tool(chatId, agent, '', { op: 'list' }) : this.d.local.agentList(chatId, agent)
  }
  agentAdd(chatId: string, agent: string, turn: string, label: string, items: TodoAgentAdd[]): Promise<string> {
    return this.remote(turn)
      ? this.hubNames(items).then((hubItems) => this.tool(chatId, agent, turn, { op: 'add', items: hubItems }, label))
      : this.d.local.agentAdd(chatId, agent, turn, label, items)
  }
  agentCheck(chatId: string, agent: string, turn: string, ids: string[], done: boolean): Promise<string> {
    return this.remote(turn)
      ? this.tool(chatId, agent, turn, { op: 'check', ids, done })
      : this.d.local.agentCheck(chatId, agent, turn, ids, done)
  }
  agentRemove(chatId: string, agent: string, turn: string, ids: string[]): Promise<string> {
    return this.remote(turn) ? this.tool(chatId, agent, turn, { op: 'remove', ids }) : this.d.local.agentRemove(chatId, agent, turn, ids)
  }
  agentEdit(chatId: string, agent: string, turn: string, items: TodoAgentEdit[]): Promise<string> {
    return this.remote(turn)
      ? this.hubNames(items).then((hubItems) => this.tool(chatId, agent, turn, { op: 'edit', items: hubItems }))
      : this.d.local.agentEdit(chatId, agent, turn, items)
  }
  agentAskUser(
    chatId: string,
    agent: string,
    turn: string,
    questions: { text: string; options?: string[] }[],
    id?: string
  ): Promise<string> {
    if (!this.remote(turn)) return this.d.local.agentAskUser(chatId, agent, turn, questions, id)
    const call = {
      op: 'ask_user',
      questions: questions.map((q) => ({ question: q.text, options: q.options ?? [] })),
      ...(id ? { id } : {})
    }
    return this.tool(chatId, agent, turn, call)
  }
  agentReview(chatId: string, agent: string, turn: string, summary: string, id?: string): Promise<string> {
    return this.remote(turn)
      ? this.tool(chatId, agent, turn, { op: 'ready_for_review', summary, ...(id ? { id } : {}) })
      : this.d.local.agentReview(chatId, agent, turn, summary, id)
  }
  agentComment(chatId: string, agent: string, turn: string, id: string, text: string): Promise<string> {
    return this.remote(turn)
      ? this.tool(chatId, agent, turn, { op: 'comment', id, text })
      : this.d.local.agentComment(chatId, agent, turn, id, text)
  }

  /** The hub's card, its files fetched into this server's card folder, then read as a local card's are. */
  async agentGetFiles(chatId: string, id: string, fileId?: string): Promise<TodoToolResult> {
    if (!this.remote()) return this.d.local.agentGetFiles(chatId, id, fileId)
    const a = await this.d.client.agent({ op: 'card', chatId, agent: 'user', turn: '', link: {}, args: { id } })
    const card = a.item
    if (!card) throw new Error('This to-do was removed.')
    for (const f of card.files ?? []) {
      if (fileId !== undefined && f.id !== fileId) continue
      const dest = this.d.files.pathOf(TODO_FILES, f)
      if (
        await fs.stat(dest).then(
          (s) => s.isFile(),
          () => false
        )
      )
        continue
      const got = await this.d.client.file(f.id).catch(() => null)
      if (!got) continue
      await fs.mkdir(dirname(dest), { recursive: true })
      await fs.writeFile(dest, got.bytes, { flag: 'wx' }).catch(() => undefined)
    }
    return this.d.getFiles(chatId, id, fileId, card)
  }

  // ---- Turn hooks: never fail a turn; a hub that does not answer only costs the note.

  async note(chatId: string, agent: string, o: { force: boolean; asked: boolean }): Promise<{ text: string | null; rev: number }> {
    if (!this.d.client.boardOn()) return this.d.local.note(chatId, agent, o)
    try {
      const a = await this.d.client.hook({ op: 'note', chatId, agent, turn: '', link: await this.link(chatId), args: { ...o } })
      return { text: typeof a.text === 'string' ? a.text : null, rev: typeof a.rev === 'number' ? a.rev : -1 }
    } catch {
      return { text: null, rev: -1 }
    }
  }

  async markSeen(chatId: string, agent: string, rev: number): Promise<void> {
    if (rev < 0) return
    if (!this.d.client.boardOn()) return this.d.local.markSeen(chatId, agent, rev)
    await this.d.client.hook({ op: 'markSeen', chatId, agent, turn: '', link: {}, args: { rev } }).catch(() => undefined)
  }

  /** Reminders are this server's own (agentReminders), so they stay in the local touch even on a hub turn. */
  noteReminder(turn: string, r: { text: string; at: number }): void {
    this.d.local.noteReminder(turn, r)
  }

  touch(turn: string): TodoTouch | null {
    if (this.remoteTurns.has(turn)) {
      const hub = this.remoteTurns.get(turn) ?? null
      const reminded = this.d.local.touch(turn)?.reminded
      if (!reminded?.length) return hub
      return { ...(hub ?? { added: 0, ticked: [], unticked: [], removed: [] }), reminded }
    }
    return this.d.local.touch(turn)
  }

  async settle(chatId: string, turn: string, itemId: string | null): Promise<void> {
    if (!this.remoteTurns.has(turn)) return this.d.local.settle(chatId, turn, itemId)
    await this.d.client.hook({ op: 'settle', chatId, agent: 'user', turn, link: {}, args: { itemId } }).catch(() => undefined)
  }

  endTurn(turn: string): void {
    if (!this.remoteTurns.has(turn)) return this.d.local.endTurn(turn)
    this.remoteTurns.delete(turn)
    void this.d.client.hook({ op: 'endTurn', chatId: 'none', agent: 'user', turn, link: {}, args: {} }).catch(() => undefined)
  }
}
