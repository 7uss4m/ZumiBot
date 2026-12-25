import { chatOnly } from '@zumibot/shared/givable'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import {
  bridgeRefusal,
  isLocalAgent,
  LOCAL_REFUSALS,
  engineCaps,
  engineOfAgent,
  type Engine,
  type EngineCaps
} from '@zumibot/shared/engine'
import { picksError } from '@zumibot/shared/attempts'
import { peerAssignee } from '@zumibot/shared/hub'
import {
  TODO_FILES,
  TODO_REPLY_MAX,
  agentAssignee,
  statusOf,
  taskMoved,
  type TodoItem,
  type TodoShift,
  type TodoStatus
} from '@zumibot/shared/todos'
import type { AgentSummary, ChatPush, ChatWorktree, TodoCreateInput } from '@zumibot/shared/types'
import type { SentCommand } from '@zumibot/shared/commands'
import type { AttachmentStore } from '../attachments/attachmentStore'
import type { ChatStore } from '../store/chatStore'
import type { TodoService } from './todoService'
import { answersMessage, continueMessage, taskHead, taskMessage } from './taskPrompt'

export interface TaskCardsDeps {
  store: Pick<ChatStore, 'get' | 'create'>
  todos: Pick<
    TodoService,
    | 'card'
    | 'userCreate'
    | 'userAssign'
    | 'userStatus'
    | 'userStartTask'
    | 'userAnswer'
    | 'userReopen'
    | 'userMarkShift'
    | 'userSetNightAttempts'
    | 'userDropTask'
    | 'userOutbox'
    | 'userSetFolder'
  >
  files: Pick<AttachmentStore, 'pathOf' | 'stagePath'>
  /** The user's message into a chat, through the queue (it waits there while the chat runs). Resolves when its turn ends. */
  submit(chatId: string, text: string, stagedIds: string[], via?: SubmitVia, command?: SentCommand): Promise<unknown>
  /**
   * The agent command a task's first message runs, written in the card's title or notes ("Run /card for X"); absent or
   * undefined: the message goes as plain text. `within`: how much of the text may name it.
   */
  commandOf?(chatId: string, text: string, within: number): Promise<SentCommand | undefined>
  /** Whether a chat's turn runs now, and stopping it (as its Stop button does). */
  running(chatId: string): boolean
  stop(chatId: string): void
  agents(): Promise<AgentSummary[]>
  isFolder(path: string): Promise<boolean>
  /** The repo top of a folder whose "Isolate in worktree" toggle is on, else null: night attempts need a worktree each. */
  isolatedTop(dir: string): Promise<string | null>
  /** Where a new chat of `agent` runs for the folder picked: a built-in's own folder, or a worktree when the folder isolates (always with `isolate`, as Night Shift starts do). */
  place(agent: string, cwd: string, o?: { isolate?: boolean }): Promise<{ cwd: string; worktree?: ChatWorktree }>
  /** The next new chat of `agent` starts from the same folder, as chats:create does. */
  rememberFolder(agent: string, cwd: string): Promise<void>
  push(p: ChatPush): void
  now(): number
  /** What each engine can do (default engineCaps): a card goes only to an engine with `bridges` (the to-do tools its task chat relies on). */
  caps?(engine: Engine): EngineCaps
  /**
   * On a hub: whether `name@label` is an agent of a paired server that uses this one as its hub (null: the name is no
   * such handle, an error: it is one, refused). That server's own worker starts the card's chat (docs/architecture/hub.md).
   */
  peerAgent?(assignee: string): Promise<{ label: string } | { error: string } | null>
}

/** Answers and messages held at most per card for a paired server's task chat. */
const OUTBOX_MAX = 50

/** A message sent for a Night Shift start, retry or attempt: unattended (auto, held in a paused chat) and told apart by its id. */
export interface SubmitVia {
  from: 'shift'
  messageId: string
}

/** A start by the shift: the mark the card gets, and the via of each attempt's first message (a task is attempt 1). */
export interface ShiftStart {
  shift: TodoShift
  via: (n: number) => SubmitVia
}

// A shift start needs a worktree per card; a folder outside git cannot give one.
export const NOT_A_REPO = 'Night Shift skipped this card: its folder is not a git repository.'

export const PEER_ONLY = "That card's agent runs on another server: only one agent at a time can take it there."

const TITLE_MAX = 80
// Code points, so the cut never splits an emoji.
export const titleOf = (text: string): string => [...text].slice(0, TITLE_MAX).join('').trim()

// Only the code: a submit error can carry a path, and the message the user typed never goes to a log.
export const logged =
  (what: string) =>
  (e: unknown): void => {
    const code = (e as { code?: unknown } | null)?.code
    if (e instanceof Error && e.message.startsWith('Chat not found')) return // deleted meanwhile: nothing to send to
    console.error(what, typeof code === 'string' ? code : e instanceof Error ? e.message.slice(0, 120) : 'error')
  }

/**
 * The board's cards and the agents that work on them. Assigning starts nothing; To do does: an assigned agent starts at
 * once, in a new chat whose first message is the card, or goes on in the chat it already has. New and Done stop it.
 * What the user writes on the card (answers, a message) goes to that chat as their message.
 */
export class TaskCards {
  constructor(private readonly d: TaskCardsDeps) {}

  /** Validates an agent assignee (exists, not Zumi Bot, loadable, has `bridges`) and the card's folder, remembering it for an agent; null: no folder. */
  private async placeFor(assignee: string | null, folder: string | null): Promise<string | null> {
    const { d } = this
    if (assignee === null || assignee === 'user') {
      if (folder !== null && !(await d.isFolder(folder))) throw new Error('Folder not found')
      return folder
    }
    // `name@label`: an agent of a paired server. Its folder is on that server, so only the server checks it.
    const peer = peerAssignee(assignee) && d.peerAgent ? await d.peerAgent(assignee) : null
    if (peer) {
      if ('error' in peer) throw new Error(peer.error)
      if (!folder) throw new Error('Pick the folder its chat runs in.')
      return folder
    }
    const agent = (await d.agents()).find((a) => a.name === assignee)
    if (!agent) throw new Error(`No agent named ${assignee}`)
    if (agent.name === ZUMI_BOT_NAME) throw new Error('Zumi Bot cannot take a task card')
    if (agent.error !== null) throw new Error(`${assignee} cannot load: fix its file first`)
    this.needsBridges(agent)
    if (!folder) throw new Error('Pick the folder its chat runs in.')
    if (!(await d.isFolder(folder))) throw new Error('Folder not found')
    await d.rememberFolder(agent.name, folder).catch(logged('remembering the task folder failed:'))
    return folder
  }

  /** Creates a New card atomically from the UI (e.g. Send to Board / Night Shift), validating agent and folder as `assign` does. */
  async create(input: TodoCreateInput): Promise<TodoItem> {
    const assignee = input.assignee ?? null
    const place = await this.placeFor(assignee, input.folder ?? null)
    return this.d.todos.userCreate({
      ...input,
      assignee,
      folder: place
    })
  }

  /** Where agents work on the card. Starts nothing: the next start, message or mention goes there. */
  async setFolder(todoId: string, folder: string | null): Promise<void> {
    if (folder !== null && !(await this.d.isFolder(folder))) throw new Error('Folder not found')
    await this.d.todos.userSetFolder(todoId, folder)
  }

  /** Who does the card: the user, an agent, or nobody. A null folder keeps the card's own. */
  async assign(todoId: string, assignee: string | null, folder: string | null): Promise<void> {
    const { d } = this
    const before = await d.todos.card(todoId)
    const isAgent = assignee !== null && assignee !== 'user'
    const place = await this.placeFor(assignee, folder ?? (isAgent ? (before.folder ?? null) : null))
    let item = await d.todos.userAssign(todoId, assignee, place)
    // Giving a card to someone by hand ends the shift's claim on it.
    if (item.shift) item = await d.todos.userMarkShift(todoId, null)
    // The card is no longer the old agent's job: its running turn stops (the chat stays).
    const old = before.task
    if (old && agentAssignee(item) !== old.agent && d.running(old.chatId)) d.stop(old.chatId)
    // Given to an agent while it should be worked on: that agent starts now, as To do would.
    const s = item.done === null ? item.status : 'done'
    if (agentAssignee(item) && (s === 'todo' || s === 'progress')) await this.start(item)
  }

  /**
   * A card moved by hand (a drop, the Move to menu or the card's status) clears its shift mark first. A shift's own start
   * passes `o.shift` instead: the card is marked, then started in a worktree of its own, its message sent as the shift's.
   */
  async move(todoId: string, status: TodoStatus, o?: { shift?: ShiftStart }): Promise<void> {
    const { d } = this
    let item = await d.todos.card(todoId)
    if (o?.shift) item = await d.todos.userMarkShift(todoId, o.shift.shift)
    else if (item.shift) item = await d.todos.userMarkShift(todoId, null)
    if (status === 'todo' || status === 'progress') {
      if (!item.assignee) throw new Error('Assign it to you or an agent first.')
      // An agent's card goes to To do and starts; its first turn moves it to In progress.
      if (agentAssignee(item)) {
        await this.start(item, o?.shift ? { via: o.shift.via(1), fresh: 'unless-worktree' } : {})
        return
      }
    }
    await d.todos.userStatus(todoId, status)
    // Back to New, or Done: whatever its agent was doing stops.
    if ((status === 'new' || status === 'done') && item.task && d.running(item.task.chatId)) d.stop(item.task.chatId)
  }

  /**
   * Starts the card over now: the agent's chat link and questions go and a new chat and worktree take the card (a worktree
   * always when the card has a shift mark, which stays). The old chat is left as it is.
   */
  async restart(todoId: string, o?: { via?: SubmitVia }): Promise<void> {
    const item = await this.d.todos.card(todoId)
    // A done card is ticked: dropping its task would leave it New while `done` is set.
    if (item.done !== null) throw new Error('Already done')
    const agent = agentAssignee(item)
    if (!agent) throw new Error('Assign it to an agent first.')
    if (item.task?.peer) throw new Error(PEER_ONLY)
    // Before anything is dropped: the agent may have changed engine since it was assigned.
    const known = (await this.d.agents()).find((a) => a.name === agent)
    if (known) this.needsBridges(known)
    await this.start(await this.d.todos.userDropTask(todoId), { ...(o?.via ? { via: o.via } : {}) })
  }

  /** The agents (and folder) the card's attempts run as in the shift. Checked as `AttemptSets.start` checks picks. */
  async setNightAttempts(todoId: string, agents: string[] | null, folder: string | null): Promise<TodoItem> {
    const { d } = this
    if (agents === null) return d.todos.userSetNightAttempts(todoId, null)
    if (agents.some((a) => peerAssignee(a))) throw new Error(PEER_ONLY)
    const known = await d.agents()
    const bad = picksError(
      agents.map((agent) => ({ agent })),
      known
    )
    if (bad) throw new Error(bad)
    if (new Set(agents).size !== agents.length) throw new Error('Pick each agent once.')
    for (const name of agents) {
      if (name === ZUMI_BOT_NAME) throw new Error('Zumi Bot cannot take a task card')
      const agent = known.find((a) => a.name === name)!
      this.needsBridges(agent)
      if (isLocalAgent(agent)) throw new Error(LOCAL_REFUSALS.userOnly(name))
    }
    if (!folder) throw new Error('Pick the folder its chats run in first.')
    if (!(await d.isFolder(folder))) throw new Error('Folder not found')
    if (!(await d.isolatedTop(folder))) {
      throw new Error('Attempts need a worktree each. Turn "Isolate in worktree" on for this folder, then run them again.')
    }
    return d.todos.userSetNightAttempts(todoId, { agents: [...agents], folder })
  }

  /** Stores the answers on the card, then sends them to the task's chat as one message. */
  async answer(todoId: string, answers: { id: string; text: string }[]): Promise<void> {
    if ((await this.d.todos.card(todoId)).task?.peer) {
      const r = await this.d.todos.userAnswer(todoId, answers)
      return this.d.todos.userOutbox(todoId, answersMessage(r.answered), OUTBOX_MAX)
    }
    const chatId = await this.taskChat(todoId)
    const r = await this.d.todos.userAnswer(todoId, answers)
    void this.d.submit(chatId, answersMessage(r.answered), []).catch(logged('sending card answers failed:'))
  }

  /** A message from the card to the task's agent; it ends a review, since the user wants more. */
  async reply(todoId: string, text: string, stagedIds: string[] = []): Promise<void> {
    const body = text.trim()
    if (body === '') throw new Error('Message is empty')
    if (body.length > TODO_REPLY_MAX) throw new Error(`A message from the card is at most ${TODO_REPLY_MAX} characters`)
    if ((await this.d.todos.card(todoId)).task?.peer) {
      await this.d.todos.userReopen(todoId)
      return this.d.todos.userOutbox(todoId, body, OUTBOX_MAX)
    }
    const chatId = await this.taskChat(todoId)
    // The card has another folder now: the message starts a chat there. One with files (a clip's frame) is about the old
    // chat's own work, so it stays with that chat.
    const item = await this.d.todos.card(todoId)
    if (stagedIds.length === 0 && item.done === null && agentAssignee(item) && taskMoved(item) && !this.d.running(chatId)) {
      await this.start(item, { note: body })
      return
    }
    await this.d.todos.userReopen(todoId)
    void this.d.submit(chatId, body, stagedIds).catch(logged('sending a card message failed:'))
  }

  /**
   * The assigned agent works on the card: To do now, then a new chat with the card as its first message, or the chat it
   * already has told to go on (nothing is sent while its turn still runs). The turn moves the card on from there.
   */
  private async start(item: TodoItem, o: { via?: SubmitVia; fresh?: 'unless-worktree'; note?: string } = {}): Promise<void> {
    const { d } = this
    const via = o.via ? [o.via] : []
    const agent = agentAssignee(item)!
    // A paired server's agent: the card waits in To do (In progress while its turn runs) until that server pulls it.
    if (peerAssignee(agent) && d.peerAgent) {
      if (item.done !== null) await d.todos.userStatus(item.id, 'new')
      await d.todos.userStatus(item.id, item.task?.peer && statusOf(item) === 'progress' ? 'progress' : 'todo')
      return
    }
    // Before anything moves: the agent may have changed engine since it was assigned.
    const known = (await d.agents()).find((a) => a.name === agent)
    if (known) this.needsBridges(known)
    if (item.done !== null) await d.todos.userStatus(item.id, 'new') // out of Done first
    let chat = item.task && item.task.agent === agent ? await d.store.get(item.task.chatId) : null
    // A shift's PR needs a worktree: a chat that works in the source checkout is not continued but replaced, as Retry does.
    if (chat && o.fresh === 'unless-worktree' && !chat.worktree) {
      item = await d.todos.userDropTask(item.id)
      chat = null
    }
    // The card's folder changed since: a chat cannot move, so a new one takes the card once no turn runs in the old one.
    if (chat && taskMoved(item) && !d.running(chat.id)) {
      item = await d.todos.userDropTask(item.id)
      chat = null
    }
    if (chat) {
      // A turn still running is the work going on: no message, and the card shows it as In progress.
      const running = d.running(chat.id)
      await d.todos.userStatus(item.id, running ? 'progress' : 'todo')
      if (!running)
        void d
          .submit(chat.id, continueMessage(item, agent, chat.replyAt ?? item.task!.at), [], ...via)
          .catch(logged('resuming a task failed:'))
      return
    }
    if (!item.folder) throw new Error('Pick the folder its chat runs in.')
    // To do now: adding a worktree can take a while on a big repo, and the card must not sit in its old column meanwhile.
    // A card out of Done was already put in New above, so that is where a failure leaves it.
    const was = item.done !== null ? 'new' : statusOf(item)
    await d.todos.userStatus(item.id, 'todo')
    let meta
    try {
      const place = await d.place(agent, item.folder, item.shift ? { isolate: true } : undefined)
      meta = await d.store.create(agent, place.cwd, {
        title: titleOf(item.text),
        task: { todoId: item.id },
        ...(place.worktree ? { worktree: place.worktree } : {})
      })
    } catch (e) {
      await d.todos.userStatus(item.id, was).catch(logged('putting the card back failed:'))
      throw e
    }
    d.push({ chatId: meta.id, kind: 'meta', meta })
    await d.todos.userStartTask(item.id, { agent, chatId: meta.id, at: d.now() })
    // Copies, so the card and the chat each keep their own; a file gone from the card is skipped.
    const staged: string[] = []
    for (const f of item.files ?? []) {
      const r = await d.files.stagePath(d.files.pathOf(TODO_FILES, f))
      if (r.ok) staged.push(r.attachment.id)
    }
    // Not awaited: it resolves when the turn ends. The card follows the chat from here.
    const message = o.note ? `${taskMessage(item)}\n\n${o.note}` : taskMessage(item)
    // A command that cannot be read (agent file broken) just leaves the message plain: the task still starts.
    const command = await d.commandOf?.(meta.id, message, taskHead(item).length).catch(() => undefined)
    void d.submit(meta.id, message, staged, via[0], command).catch(logged('starting a task failed:'))
  }

  private needsBridges(agent: AgentSummary): void {
    const engine = engineOfAgent(agent)
    if (!(this.d.caps ?? engineCaps)(engine).bridges) throw new Error(bridgeRefusal(engine, agent.name))
    if (chatOnly(agent)) throw new Error(LOCAL_REFUSALS.card)
  }

  /** The chat the card's agent works in; refused before anything is stored when there is none or it is gone. */
  private async taskChat(todoId: string): Promise<string> {
    const item = await this.d.todos.card(todoId)
    if (!item.task) throw new Error('No agent has worked on this to-do yet.')
    if (!(await this.d.store.get(item.task.chatId))) throw new Error("The task's chat was deleted. Move the card to To do to start again.")
    return item.task.chatId
  }
}
