import type { TodoProof } from '@zumibot/shared/proof'
import type { TwinAnswerMark } from '@zumibot/shared/twin'
import { constants as fsConstants, promises as fs } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { todosPath } from '@zumibot/shared/appPaths'
import { formatSize, INLINE_IMAGE_MAX_BYTES, INLINE_IMAGE_TYPES } from '@zumibot/shared/attachments'
import {
  TODO_ADD_MAX,
  addTodos,
  addTaskWithSubtasks,
  moveTodo,
  setParent,
  createTodoCard,
  answerTodo,
  askTodo,
  askTodoAnswered,
  dropAttempts,
  keepAttempt,
  setCardPr,
  startAttempts,
  boardOf,
  changesSince,
  checkTodos,
  clearRouting,
  commentTodo,
  deleteComment,
  editComment,
  liveComments,
  assignTodo,
  dropTask,
  markShift,
  setNightAttempts,
  setFolder,
  setPriority,
  setRecordProof,
  setProof,
  editTodo,
  liveTodos,
  openTodos,
  removeTodos,
  reopenTodo,
  restoreTodos,
  postToCard,
  reviewTodo,
  stepCard,
  routedComment,
  seenKey,
  setStatus,
  startTask,
  statusOf,
  agentAssignee,
  normalizeTodoText,
  taskTurnEnded,
  taskTurnStarted,
  ackOutbox,
  peerCardOfChat,
  peerCards,
  queueOutbox,
  renameTodoItem,
  type TodoStatus,
  type NightAttempts,
  type TodoPriority,
  type TodoShift,
  type TodoAsk,
  type TodoComment,
  type TodoAttempt,
  type TodoAttempts,
  type TodoPr,
  type TodoBoard,
  type TodoFile,
  type TodoItem,
  type TodoQuestion,
  type TodoTask,
  type TodoTouch,
  TODO_FILES,
  TODO_FILES_MAX,
  TODO_COMMENT_FILES_MAX,
  cardFiles,
  commentFilesNote,
  TODO_USER_LABEL,
  TODO_USER_TURN
} from '@zumibot/shared/todos'
import type { Attachment, ChatPush, TodoCardEdit } from '@zumibot/shared/types'
import { ID_RE, type AttachmentStore } from '../attachments/attachmentStore'
import type { ChatTmp } from '../chat/chatTmp'
import type { ChatStore } from '../store/chatStore'
import { taskNote } from './taskPrompt'
import type { TodoAgentAdd, TodoAgentEdit, TodoAgentStatus } from './todoTools'

/**
 * The board's assign and move, as the UI runs them (TaskCards), for the agents' add and edit: late-bound, since TaskCards
 * is built on this service. Absent (a test, a server without handlers): those fields are refused.
 */
export interface AgentCardOps {
  assign(id: string, assignee: string | null, folder: string | null): Promise<void>
  move(id: string, status: TodoStatus): Promise<void>
  /** The folder an agent's chat runs in when the call names none: its own (last used, or what its server offered). */
  folderOf(assignee: string): Promise<string | null>
  /** Every handle a card here may go to, for the refusal of an unknown one. */
  handles(): Promise<string[]>
}

const UNKNOWN_HANDLE = /^No agent named |has no agent named |is not marked as your own server|has not said which agents/

export interface TodoToolImage {
  mimeType: string
  data: string
}

export interface TodoToolResult {
  text: string
  images?: TodoToolImage[]
}

export interface TodoServiceDeps {
  store: Pick<ChatStore, 'get' | 'loadBoard' | 'updateBoard'>
  /** Where a card's files go (attachments/<TODO_FILES>); absent: file edits and get_files refuse. */
  files?: Pick<AttachmentStore, 'commit' | 'removeFiles' | 'pathOf'>
  /** Per-chat temp folder: get_files copies card files here so sandboxed agents can read or upload them. */
  tmp?: Pick<ChatTmp, 'ensure'>
  now(): number
  newId(): string
  /** The board changed: told to every tab (also at an unchanged rev, for a task's own change). */
  onChanged(rev: number): void
  /** After an add made in a chat that added at least one item: the new items, and who added them ('user' or the agent). */
  onAdded?(chatId: string, items: TodoItem[], by: string): void
  /** The card's shift is this machine's open one (Night Shift on): its task chat hears nobody is watching. */
  shiftOpen?(item: TodoItem): boolean
  /** The link an agent receives for a card in `list` (defaults to the relative `/todos/<id>` path). */
  cardUrl?(id: string): string
  /**
   * The user's twin (twin.md) weighs a task agent's questions before they go on its card: answers in order, or null to ask the
   * user as before. Never throws (a failure is null).
   */
  twinAnswer?(o: {
    chatId: string
    agent: string
    todoId: string
    context: string
    questions: { text: string; options: string[] }[]
  }): Promise<{ answers: string[]; mark: TwinAnswerMark } | null>
  /** Questions on a card were answered, by the user or (with `answer.twin`) by the twin. */
  onAnswered?(item: TodoItem, answered: TodoQuestion[]): void
}

const NOTE_MAX = 4000
const ENDED_KEPT = 200
const MORE = 'More items: call list.'
const NOTE_HEAD = "The user's task board (ids are for the zumibot_todos tools only; call list for card links):"
const WHOLE_BOARD = 'Call list to see the whole board.'

/** The URL an agent receives for a card: full origin in VPS mode (works in channels and when copied), relative path in Local mode (survives port changes). */
export const cardLink = (config: { mode: 'local' | 'vps'; origin: string }, id: string): string =>
  config.mode === 'vps' && config.origin ? `${config.origin}${todosPath(id)}` : todosPath(id)

const who = (by: string): string => (by === 'user' ? 'the user' : by)
const STATUS_TEXT: Record<TodoStatus, string> = {
  new: 'New',
  todo: 'To do',
  blocked: 'Blocked',
  progress: 'In progress',
  review: 'In review',
  done: 'Done'
}
// Its priority (when set), who made it, who does it and where it stands, so an agent reading the board knows whose an item is.
const owner = (i: TodoItem): string =>
  `${i.priority ? `priority ${i.priority}; ` : ''}by ${who(i.addedBy)}; ${i.assignee ? `for ${who(i.assignee)}` : 'nobody assigned'}; ${STATUS_TEXT[statusOf(i)]}${i.parentId !== undefined ? `; subtask of [${i.parentId}]` : ''}`
const short = (i: TodoItem): string => `- [${i.id}] ${i.group ? `(${i.group}) ` : ''}${i.text} (${owner(i)})`
const NOTES_SHOWN = 300
// Fits one max-size inline image (3.75 MiB raw -> 5 MiB base64) inside the 8 MiB IPC response limit.
const INLINE_BUDGET_B64 = 5 * 1024 * 1024
const safeFileName = (name: string): string => {
  const base = basename(name)
  return base && base !== '.' && base !== '..' ? base : 'file'
}
/** Creates a directory or verifies an existing one is a real folder (never a symlink) so server writes cannot escape tmpDir. */
async function ensureRealDir(dir: string): Promise<void> {
  try {
    await fs.mkdir(dir, { mode: 0o700 })
  } catch (err) {
    if ((err as { code?: string }).code !== 'EEXIST') throw err
    const st = await fs.lstat(dir)
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('unsafe_path')
  }
}
/** Copies one card file into a fresh mkdtemp folder inside tmpDir/card-files without following symlinks or buffering the file in RAM. */
async function copyCardFileToTmp(tmpDir: string, safeCardId: string, fileId: string, safeName: string, src: string): Promise<string> {
  const cardFilesDir = join(tmpDir, 'card-files')
  await ensureRealDir(cardFilesDir)
  const [rootReal, dirReal] = await Promise.all([fs.realpath(tmpDir), fs.realpath(cardFilesDir)])
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`
  if (!dirReal.startsWith(prefix)) throw new Error('unsafe_path')
  const destDir = await fs.mkdtemp(join(cardFilesDir, `${safeCardId}-${fileId}-`))
  const dest = join(destDir, safeName)
  await fs.copyFile(src, dest, fsConstants.COPYFILE_EXCL)
  await fs.chmod(dest, 0o600)
  return dest
}
const fileLines = (i: TodoItem): string[] => {
  const files = i.files ?? []
  if (files.length === 0) return []
  return [`  Files: ${files.map((f) => `[${f.id}] ${f.name} (${f.mime}, ${formatSize(f.size)})`).join(', ')}`]
}
// The list call shows a card's link, notes, files and comments too; the note before a turn keeps to the short form.
const full = (i: TodoItem, link: (id: string) => string): string => {
  const d = i.description?.replace(/\s+/g, ' ')
  const notes = d ? [`  Notes: ${d.length > NOTES_SHOWN ? `${d.slice(0, NOTES_SHOWN)}…` : d}`] : []
  return [short(i), `  Link: ${link(i.id)}`, ...notes, ...fileLines(i), ...commentLines(i)].join('\n')
}
const NO_CARD = 'This chat is not opened on a card. Pass the card id (see list), or ask in your reply instead.'

/** Questions from outside the card's task chat, as one comment: numbered, each with its choices. */
function questionsComment(questions: readonly TodoAsk[]): string {
  const lines = questions
    .map((q) => ({ text: q.text.trim(), options: (q.options ?? []).map((o) => o.trim()).filter((o) => o !== '') }))
    .filter((q) => q.text !== '')
    .map((q, n) => `${n + 1}. ${q.text}${q.options.length > 0 ? `\n   Options: ${q.options.join(' · ')}` : ''}`)
  return lines.length > 0 ? `Questions:\n\n${lines.join('\n')}` : ''
}
const COMMENT_SHOWN = 300
const COMMENTS_LISTED = 5
const oneLineCut = (t: string, max: number): string => {
  const s = t.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}
/** After a `commented` change: the newest comment its author has on the card, so the note carries what was said. */
const commentOf = (i: TodoItem): string => {
  if (i.last.action !== 'commented') return ''
  const c = [...liveComments(i)].reverse().find((x) => x.by === i.last.by)
  if (!c) return ''
  const files = commentFilesNote(c)
  return ` — "${oneLineCut(c.text, COMMENT_SHOWN)}"${files ? ` ${files}` : ''}`
}
/** The newest comments of a card, for list: who and what, each cut. */
const commentLines = (i: TodoItem): string[] => {
  const live = liveComments(i)
  if (live.length === 0) return []
  const shown = live.slice(-COMMENTS_LISTED)
  const head = live.length > shown.length ? `  Comments (newest ${shown.length} of ${live.length}):` : '  Comments:'
  return [
    head,
    ...shown.map((c) => `  - ${who(c.by)}: ${[oneLineCut(c.text, COMMENT_SHOWN), commentFilesNote(c)].filter(Boolean).join(' ')}`)
  ]
}

/** Keeps whole lines while they fit with the cut notice; the notice is added only when something was cut. */
function cut(lines: string[], max: number): string {
  const all = lines.join('\n')
  if (all.length <= max) return all
  const out: string[] = []
  let len = MORE.length
  for (const l of lines) {
    len += l.length + 1
    if (len > max) break
    out.push(l)
  }
  return [...out, MORE].join('\n')
}

/**
 * The user's one task board, for the board page, the chats' panels and every agent's tools; the file and its queue are
 * the store's. An item's chat is the one it was made in (null: on the board); `addedBy` names who made it.
 */
export class TodoService {
  // In memory only: it feeds the reply's `todos` touch, which the turn runner stores on the item itself.
  private readonly touches = new Map<string, TodoTouch>()
  // The turns endTurn closed, oldest first: a call still in flight at the end must not leave a record nobody drops.
  private readonly ended = new Set<string>()
  // Task chats whose turn is running, as their meta pushes said: only the start of a turn moves a card.
  private readonly runningTasks = new Set<string>()

  private cardOps: AgentCardOps | null = null

  constructor(private readonly deps: TodoServiceDeps) {}

  setAgentCards(ops: AgentCardOps): void {
    this.cardOps = ops
  }

  /**
   * An agent's assignee and status change on one card, through the same assign and move as the board's UI (so To do starts
   * the agent). A move to where the card already is, or to To do while its agent already started, does nothing.
   */
  private async agentCardOps(id: string, e: { assignee?: string | null; folder?: string; status?: TodoAgentStatus }): Promise<boolean> {
    const ops = this.cardOps
    if (!ops) throw new Error('Assigning and moving cards is not available here.')
    let changed = false
    if (e.assignee !== undefined) {
      const assignee = e.assignee
      let folder: string | null = null
      if (assignee !== null && assignee !== 'user') {
        const cur = await this.card(id)
        folder = e.folder ?? (cur.assignee === assignee && cur.folder ? cur.folder : await ops.folderOf(assignee).catch(() => null))
      }
      try {
        await ops.assign(id, assignee, folder)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'refused'
        if (UNKNOWN_HANDLE.test(msg)) {
          const valid = await ops.handles().catch(() => [] as string[])
          throw new Error(`${msg}. Valid assignees: user${valid.length > 0 ? `, ${valid.join(', ')}` : ''}`)
        }
        if (msg === 'Pick the folder its chat runs in.') throw new Error(`${assignee} has no folder of its own yet: pass folder`)
        throw err
      }
      changed = true
    }
    if (e.status !== undefined) {
      const cur = await this.card(id)
      const s = statusOf(cur)
      const going = (x: TodoStatus) => x === 'todo' || x === 'progress'
      if (s !== e.status && !(going(e.status) && going(s) && agentAssignee(cur) !== null)) {
        await ops.move(id, e.status)
        changed = true
      }
    }
    return changed
  }

  /** The live items: all of them (null), or those made in one chat (its side panel). */
  async list(chatId: string | null): Promise<{ rev: number; items: TodoItem[] }> {
    const f = await this.deps.store.loadBoard()
    const live = liveTodos(f)
    return { rev: f.rev, items: chatId === null ? live : live.filter((i) => i.from.chatId === chatId) }
  }

  /** The board page's read: every open item and the newest done ones. */
  async board(): Promise<TodoBoard> {
    return boardOf(await this.deps.store.loadBoard())
  }

  /**
   * By hand, on the board (chatId null) or in a chat's panel. Blank text or a repeat of an open item adds nothing
   * (`added` false, no rev, no event); the caps throw as for an agent.
   */
  async userAdd(text: string, chatId: string | null = null): Promise<{ added: boolean }> {
    if (chatId !== null && !(await this.deps.store.get(chatId))) throw new Error(`Chat not found: ${chatId}`)
    const at = this.deps.now()
    const from = { chatId, turn: TODO_USER_TURN, itemId: null, label: TODO_USER_LABEL, at }
    const r = await this.mutate((f) => {
      const { file, added } = addTodos(f, [{ text }], 'user', from, at, () => this.deps.newId())
      return { file, changed: added }
    })
    // An item made on the board has no chat for a workflow's chat event to name.
    if (chatId !== null) this.added(chatId, r.changed, 'user')
    return { added: r.changed.length > 0 }
  }

  /**
   * Creates a single New card atomically with optional notes, assignee, folder, priority and source message link
   * (e.g. "Send to Board / Night Shift" on a message). Caller (TaskCards.create) validates agent and folder first.
   */
  async userCreate(input: {
    text: string
    description?: string
    chatId?: string | null
    itemId?: string | null
    assignee?: string | null
    folder?: string | null
    priority?: TodoPriority | null
    parentId?: string
  }): Promise<TodoItem> {
    const chatId = input.chatId ?? null
    if (chatId !== null && !(await this.deps.store.get(chatId))) throw new Error(`Chat not found: ${chatId}`)
    const at = this.deps.now()
    const from = { chatId, turn: TODO_USER_TURN, itemId: input.itemId ?? null, label: TODO_USER_LABEL, at }
    const r = await this.mutate((f) => {
      const { file, item } = createTodoCard(
        f,
        {
          text: input.text,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.assignee !== undefined ? { assignee: input.assignee } : {}),
          ...(input.folder !== undefined ? { folder: input.folder } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {})
        },
        { by: 'user', from, now: at, newId: () => this.deps.newId() }
      )
      if (input.parentId === undefined) return { file, changed: [item], item }
      // Linked in the same change, so a refused parent leaves no stray card behind.
      const linked = setParent(file, item.id, input.parentId, at)
      return { file: linked.file, changed: [linked.item], item: linked.item }
    })
    if (chatId !== null) this.added(chatId, r.changed, 'user')
    return r.item
  }

  /** Autopilot's approved plan as a main task and its subtasks, all in New with no assignee (autopilot.md). */
  async addPlanCards(
    chatId: string,
    main: { text: string; description?: string },
    subs: { text: string; description?: string; after: number[] }[],
    folder: string
  ): Promise<{ mainId: string; ids: string[] }> {
    const at = this.deps.now()
    const from = { chatId, turn: TODO_USER_TURN, itemId: null, label: 'Autopilot', at }
    let out = { mainId: '', ids: [] as string[] }
    await this.mutate((f) => {
      const r = addTaskWithSubtasks(f, main, subs, {
        by: 'user',
        from,
        folder,
        group: 'Autopilot',
        now: at,
        newId: () => this.deps.newId()
      })
      out = { mainId: r.mainId, ids: r.ids }
      return { file: r.file, changed: r.file.items.filter((i) => i.id === r.mainId || r.ids.includes(i.id)) }
    })
    return out
  }

  async userCheck(ids: string[], done: boolean): Promise<void> {
    await this.mutate((f) => {
      const r = checkTodos(f, ids, done, 'user', this.deps.now())
      if (!done) return r
      // The user took the card over by ticking it: Night Shift's claim (and its PR fence) goes with the tick.
      const marked = new Set(r.changed.filter((i) => i.shift).map((i) => i.id))
      if (marked.size === 0) return r
      const strip = (i: TodoItem): TodoItem => {
        if (!marked.has(i.id)) return i
        const { shift: _s, ...rest } = i
        return rest
      }
      return { file: { ...r.file, items: r.file.items.map(strip) }, changed: r.changed.map(strip) }
    })
  }

  async userRemove(ids: string[]): Promise<void> {
    await this.mutate((f) => removeTodos(f, ids, 'user', this.deps.now()))
  }

  async userRestore(ids: string[]): Promise<void> {
    await this.mutate((f) => restoreTodos(f, ids, 'user', this.deps.now()))
  }

  /** One live card, for a step that must look before it changes anything (giving it starts a chat). */
  async card(id: string): Promise<TodoItem> {
    const item = (await this.deps.store.loadBoard()).items.find((i) => i.id === id)
    if (!item || item.removed !== null) throw new Error('This to-do was removed.')
    return item
  }

  /**
   * The user's edit of a card: title, notes, and files (staged ids moved into the board's folder; removed ones deleted
   * once the edit is stored). A failed edit takes back the files it moved.
   */
  async userEdit(id: string, edit: TodoCardEdit): Promise<void> {
    const add = edit.addFiles ?? [],
      drop = new Set(edit.removeFiles ?? [])
    const files = this.deps.files
    const touchesFiles = add.length > 0 || drop.size > 0
    if (touchesFiles && !files) throw new Error('Card files are unavailable')
    // Before any file moves: a full card must not leave a folder behind.
    const cur = await this.card(id)
    const kept = (cur.files ?? []).filter((a) => !drop.has(a.id)).length
    if (kept + add.length > TODO_FILES_MAX) throw new Error(`A to-do holds at most ${TODO_FILES_MAX} files.`)
    const moved: Attachment[] = add.length > 0 ? await files!.commit(TODO_FILES, add) : []
    let gone: Attachment[] = []
    try {
      await this.mutate((f) => {
        const current = f.items.find((i) => i.id === id)?.files ?? []
        gone = current.filter((a) => drop.has(a.id))
        return editTodo(
          f,
          id,
          {
            ...(edit.text !== undefined ? { text: edit.text } : {}),
            ...(edit.description !== undefined ? { description: edit.description } : {}),
            ...(touchesFiles ? { files: [...current.filter((a) => !drop.has(a.id)), ...moved] } : {})
          },
          'user',
          this.deps.now()
        )
      })
    } catch (e) {
      if (moved.length > 0)
        await files!
          .removeFiles(
            TODO_FILES,
            moved.map((a) => a.id)
          )
          .catch(() => undefined)
      throw e
    }
    // After the store: a crash in between leaves a file no card names, never a card naming a missing file.
    if (gone.length > 0)
      await files!
        .removeFiles(
          TODO_FILES,
          gone.map((a) => a.id)
        )
        .catch(() => console.error('removing a card file failed'))
  }

  /**
   * The user's comment on a card; agents hear of it as of an edit, the card's task agent on its next turn. `asked`: the
   * agents it mentions, which answer under it (`CommentAsks`); `routing`: who it asks is still being picked (`commentRouted`).
   */
  async userComment(
    id: string,
    text: string,
    o: { replyTo?: string; asked?: string[]; routing?: boolean; addFiles?: string[] } = {}
  ): Promise<{ item: TodoItem; comment: TodoComment }> {
    const { addFiles = [], ...rest } = o
    const files = this.deps.files
    if (addFiles.length > 0 && !files) throw new Error('Card files are unavailable')
    // Checked before any file moves, so a refused comment leaves no folder behind.
    if (addFiles.length > TODO_COMMENT_FILES_MAX) throw new Error(`A comment holds at most ${TODO_COMMENT_FILES_MAX} images.`)
    const moved: Attachment[] = addFiles.length > 0 ? await files!.commit(TODO_FILES, addFiles) : []
    let out!: { item: TodoItem; comment: TodoComment }
    try {
      await this.mutate((f) => {
        const r = commentTodo(f, id, text, 'user', this.deps.now(), () => this.deps.newId(), { ...rest, files: moved })
        out = { item: r.file.items.find((i) => i.id === id)!, comment: r.comment }
        return { file: r.file, changed: [] }
      })
    } catch (e) {
      if (moved.length > 0)
        await files!
          .removeFiles(
            TODO_FILES,
            moved.map((a) => a.id)
          )
          .catch(() => undefined)
      throw e
    }
    return out
  }

  /** Who a routing comment asks, picked; null when the card or the comment went meanwhile. Told to every tab, not the agents. */
  async commentRouted(id: string, commentId: string, asked: string[]): Promise<{ item: TodoItem; comment: TodoComment } | null> {
    let out: { item: TodoItem; comment: TodoComment } | null = null
    await this.mutate((f) => {
      const r = routedComment(f, id, commentId, asked, this.deps.now())
      if (r === null) return { file: f, changed: [] }
      out = { item: r.item, comment: r.comment }
      return { file: r.file, changed: [] }
    }, 'file')
    return out
  }

  /** At start, before the hub serves a call: a comment a restart caught routing asks nobody, rather than "picking" for ever. */
  async clearRouting(): Promise<void> {
    await this.mutate((f) => ({ file: clearRouting(f, this.deps.now()), changed: [] }), 'none')
  }

  /** A comment chat answering its questions moves the card, only from `from` (see stepCard). Told to every tab, not the agents. */
  async commentStep(id: string, from: TodoStatus, to: TodoStatus): Promise<void> {
    await this.mutate((f) => ({ file: stepCard(f, id, from, to, this.deps.now()).file, changed: [] }), 'file')
  }

  /** A mentioned agent's answer, posted under the comment that asked it. */
  async agentReply(id: string, agent: string, replyTo: string, text: string): Promise<void> {
    await this.mutate((f) => ({
      file: commentTodo(f, id, text, agent, this.deps.now(), () => this.deps.newId(), { replyTo }).file,
      changed: []
    }))
  }

  async userEditComment(id: string, commentId: string, text: string): Promise<void> {
    await this.mutate((f) => ({ ...editComment(f, id, commentId, text, 'user', this.deps.now()), changed: [] }))
  }

  async userDeleteComment(id: string, commentId: string): Promise<void> {
    let gone: Attachment[] = []
    await this.mutate((f) => {
      gone = f.items.find((i) => i.id === id)?.comments?.find((c) => c.id === commentId)?.files ?? []
      return { ...deleteComment(f, id, commentId, 'user', this.deps.now()), changed: [] }
    }, 'file')
    // After the store, as a card's removed file: a crash in between leaves an unnamed file, never a comment naming a missing one.
    if (gone.length > 0 && this.deps.files)
      await this.deps.files
        .removeFiles(
          TODO_FILES,
          gone.map((a) => a.id)
        )
        .catch(() => console.error('removing a comment file failed'))
  }

  /** Who does the card (the user, an agent with its folder, or nobody); told to every tab, no agent hears of it as a change. */
  async userAssign(id: string, assignee: string | null, folder: string | null): Promise<TodoItem> {
    let item!: TodoItem
    await this.mutate((f) => {
      const r = assignTodo(f, id, assignee, folder, this.deps.now())
      item = r.item
      return { file: r.file, changed: [] }
    }, 'file')
    return item
  }

  // The four below are restamps like userAssign: every tab hears, no agent does.
  async userSetRecordProof(id: string, on: boolean): Promise<TodoItem> {
    return this.restamp((f) => setRecordProof(f, id, on, this.deps.now()))
  }

  async setProof(id: string, proof: TodoProof | null): Promise<TodoItem> {
    return this.restamp((f) => setProof(f, id, proof, this.deps.now()))
  }

  /** Includes tombstones so start-up can sweep removed cards' recordings too. */
  async withProof(): Promise<TodoItem[]> {
    return (await this.deps.store.loadBoard()).items.filter((item) => item.proof !== undefined)
  }

  async userSetFolder(id: string, folder: string | null): Promise<TodoItem> {
    return this.restamp((f) => setFolder(f, id, folder, this.deps.now()))
  }

  async userSetPriority(id: string, p: TodoPriority | null): Promise<TodoItem> {
    return this.restamp((f) => setPriority(f, id, p, this.deps.now()))
  }

  /** The card menu's move under a main task, or out of it (null). Agents hear of it as of an edit. */
  async userSetParent(id: string, parentId: string | null): Promise<void> {
    await this.mutate((f) => moveTodo(f, id, parentId, 'user', this.deps.now()))
  }

  async userSetNightAttempts(id: string, v: NightAttempts | null): Promise<TodoItem> {
    return this.restamp((f) => setNightAttempts(f, id, v, this.deps.now()))
  }

  async userMarkShift(id: string, s: TodoShift | null): Promise<TodoItem> {
    return this.restamp((f) => markShift(f, id, s, this.deps.now()))
  }

  /** Retry's fresh start: the agent's chat link and questions go, the card is New. */
  async userDropTask(id: string): Promise<TodoItem> {
    return this.restamp((f) => dropTask(f, id, this.deps.now()))
  }

  private async restamp(op: (f: TodoFile) => { file: TodoFile; item: TodoItem }): Promise<TodoItem> {
    let item!: TodoItem
    await this.mutate((f) => {
      const r = op(f)
      item = r.item
      return { file: r.file, changed: [] }
    }, 'file')
    return item
  }

  /** A card moved by hand; a tick or untick it makes is told to agents as one. */
  async userStatus(id: string, status: TodoStatus): Promise<TodoItem> {
    let item!: TodoItem
    await this.mutate((f) => {
      const r = setStatus(f, id, status, 'user', this.deps.now())
      item = r.item
      return { file: r.file, changed: [] }
    }, 'file')
    return item
  }

  /** The assigned agent's chat was made for the card: linked, To do. */
  async userStartTask(id: string, task: Omit<TodoTask, 'review'>): Promise<TodoItem> {
    let item!: TodoItem
    await this.mutate((f) => {
      const r = startTask(f, id, task, this.deps.now())
      item = r.item
      return { file: r.file, changed: [] }
    }, 'file')
    return item
  }

  /**
   * Every chat push, for task chats: a turn starting (inFlight going true) moves its card to In progress. Tracked per
   * chat, since a running turn pushes its meta many times. Never throws; a failed write only logs its code.
   */
  chatPush(p: ChatPush): void {
    if (p.kind !== 'meta') return
    const { id, inFlight, task, proofTurn } = p.meta
    const was = this.runningTasks.has(id)
    if (!inFlight || !task || proofTurn) {
      this.runningTasks.delete(id)
      return
    }
    if (was) return
    this.runningTasks.add(id)
    void this.taskStep(() => this.mutate((f) => ({ ...taskTurnStarted(f, id, this.deps.now()), changed: [] }), 'file'))
  }

  /** A turn ended in a chat: in a task's chat its card moves to Blocked, In review or New. */
  turnEnded(e: { chatId: string; outcome: 'ok' | 'error' | 'stopped'; proof?: true }): Promise<void> {
    if (e.proof) return Promise.resolve()
    this.runningTasks.delete(e.chatId)
    // Resolves once the card has moved: Night Shift's PR step needs the card In review.
    return this.taskStep(async () => {
      const meta = await this.deps.store.get(e.chatId)
      // An Autopilot card's column follows its run (check, review, PR), never a single turn's end.
      if (!meta?.task || meta.autopilot) return
      await this.mutate((f) => ({ ...taskTurnEnded(f, e.chatId, e.outcome, this.deps.now()), changed: [] }), 'file')
    })
  }

  // A card's move after a turn must never fail or slow the turn; the code is all that is logged.
  private taskStep(work: () => Promise<unknown>): Promise<void> {
    return work().then(
      () => undefined,
      (err) => {
        const code = (err as { code?: unknown } | null)?.code
        console.error('task card not moved:', typeof code === 'string' ? code : 'error')
      }
    )
  }

  async userAnswer(
    id: string,
    answers: { id: string; text: string; twin?: TwinAnswerMark }[]
  ): Promise<{ item: TodoItem; answered: TodoQuestion[] }> {
    const r = await this.mutate((f) => ({ ...answerTodo(f, id, answers, this.deps.now()), changed: [] }), 'file')
    try {
      this.deps.onAnswered?.(r.item, r.answered)
    } catch (err) {
      console.error('onAnswered failed:', (err as { code?: unknown } | null)?.code ?? 'error')
    }
    return { item: r.item, answered: r.answered }
  }

  /** The card takes a set of parallel attempts; the board's agents are not told, as with any other chat's work. */
  async userStartAttempts(id: string, set: TodoAttempts): Promise<TodoItem> {
    let item!: TodoItem
    await this.mutate((f) => {
      const r = startAttempts(f, id, set, this.deps.now())
      item = r.item
      return { file: r.file, changed: [] }
    }, 'file')
    return item
  }

  /** The user keeps one attempt: it becomes the card's task chat and the card is In review. */
  async userKeepAttempt(id: string, chatId: string): Promise<{ item: TodoItem; kept: TodoAttempt; others: TodoAttempt[] }> {
    let got!: { item: TodoItem; kept: TodoAttempt; others: TodoAttempt[] }
    await this.mutate((f) => {
      const r = keepAttempt(f, id, chatId, this.deps.now())
      got = { item: r.item, kept: r.kept, others: r.others }
      return { file: r.file, changed: [] }
    }, 'file')
    return got
  }

  /** The user drops a set without keeping one: the card is New again and the chats are left alone. */
  async userDropAttempts(id: string): Promise<{ item: TodoItem; dropped: TodoAttempt[] }> {
    let got!: { item: TodoItem; dropped: TodoAttempt[] }
    await this.mutate((f) => {
      const r = dropAttempts(f, id, this.deps.now())
      got = { item: r.item, dropped: r.dropped }
      return { file: r.file, changed: [] }
    }, 'file')
    return got
  }

  /** The board's copy of the task chat's pull request; the chat's own meta is what counts. */
  async setCardPr(id: string, pr: TodoPr | null): Promise<void> {
    await this.mutate((f) => ({ ...setCardPr(f, id, pr, this.deps.now()), changed: [] }), 'file')
  }

  /** The user wrote to the task's agent from the card: a review it asked for is over. */
  async userReopen(id: string): Promise<TodoItem> {
    const r = await this.mutate((f) => ({ ...reopenTodo(f, id, this.deps.now()), changed: [] }), 'file')
    return r.item
  }

  // ---------- Hub: task chats on a paired server (docs/architecture/hub.md) ----------

  /** The cards given to a paired server's agents, with the messages waiting for their chats. */
  async peerTasks(label: string): Promise<{ rev: number; cards: TodoItem[] }> {
    const f = await this.deps.store.loadBoard()
    return { rev: f.rev, cards: peerCards(f, label) }
  }

  /** The paired server made its own chat for a card given to `agent` (already `name@<label>`): the card links to it. */
  async peerTaskStarted(peerId: string, id: string, agent: string, chatId: string): Promise<void> {
    await this.mutate((f) => {
      const item = f.items.find((i) => i.id === id)
      // Only a card still given to that server's agent; anything else is a stale report and changes nothing.
      if (!item || item.removed !== null || item.assignee !== agent) return { file: f, changed: [] }
      if (item.task?.chatId === chatId && item.task.peer === peerId) return { file: f, changed: [] }
      return { ...startTask(f, id, { agent, chatId, at: this.deps.now(), peer: peerId }, this.deps.now()), changed: [] }
    }, 'file')
  }

  /** A turn started in a paired server's task chat: as `chatPush` for a chat here. */
  async peerTaskRunning(peerId: string, chatId: string): Promise<void> {
    await this.mutate(
      (f) =>
        peerCardOfChat(f, peerId, chatId) ? { ...taskTurnStarted(f, chatId, this.deps.now()), changed: [] } : { file: f, changed: [] },
      'file'
    )
  }

  /** A turn ended in a paired server's task chat: as `turnEnded` for a chat here. */
  async peerTaskEnded(peerId: string, chatId: string, outcome: 'ok' | 'error' | 'stopped'): Promise<void> {
    await this.mutate(
      (f) =>
        peerCardOfChat(f, peerId, chatId)
          ? { ...taskTurnEnded(f, chatId, outcome, this.deps.now()), changed: [] }
          : { file: f, changed: [] },
      'file'
    )
  }

  /** What the user wrote on a card whose task chat is on a paired server: held until that server takes it. */
  async userOutbox(id: string, text: string, max: number): Promise<void> {
    await this.mutate((f) => ({ ...queueOutbox(f, id, text, this.deps.now(), () => this.deps.newId(), max), changed: [] }), 'file')
  }

  /** The paired server took these messages. */
  async peerAck(peerId: string, ids: string[]): Promise<void> {
    await this.mutate((f) => ({ ...ackOutbox(f, peerId, ids, this.deps.now()), changed: [] }), 'file')
  }

  /** An inbound peer's label changed: its agents' names (`name@old`) on the board move with it. */
  async renamePeerLabel(from: string, to: string): Promise<void> {
    const suffix = `@${from}`
    const rn = (n: string): string => (n.endsWith(suffix) ? `${n.slice(0, -suffix.length)}@${to}` : n)
    await this.mutate((f) => {
      if (!f.items.some((i) => JSON.stringify(renameTodoItem(i, rn)) !== JSON.stringify(i))) return { file: f, changed: [] }
      return { file: { ...f, items: f.items.map((i) => renameTodoItem(i, rn)) }, changed: [] }
    }, 'file')
  }

  /** The link an agent receives for a card (relative `/todos/<id>` in Local mode, full origin URL in VPS mode). */
  cardUrl(id: string): string {
    return (this.deps.cardUrl ?? ((x: string) => todosPath(x)))(id)
  }

  async agentList(chatId: string, agent: string): Promise<string> {
    const f = await this.deps.store.loadBoard()
    const lines = [
      ...this.openLines(f, true, (i) => full(i, (id) => this.cardUrl(id))),
      ...this.sinceLines(f, seenKey(chatId, agent), agent)
    ]
    return lines.join('\n') // whole: this is the call the cut notices point to
  }

  /**
   * Returns a card's attached files for an agent in any chat or room: copies each file into a fresh folder under the
   * chat's temp folder (symlink-safe, never exposing the internal attachments/todos path) so sandboxed agents have a
   * readable local path, and includes inline base64 images within budget.
   */
  async agentGetFiles(chatId: string, id: string, fileId?: string, from?: TodoItem): Promise<TodoToolResult> {
    // `from`: a card read from the hub, whose files the caller fetched into the same folder first (docs/architecture/hub.md).
    const item = from ?? (await this.card(id))
    const files = this.deps.files
    if (!files) throw new Error('Card files are unavailable.')
    const attached = cardFiles(item)
    if (attached.length === 0) return { text: `Card "${item.text}" has no attached files.` }
    let selected: Attachment[]
    if (fileId !== undefined) {
      const hit = attached.find((f) => f.id === fileId)
      if (!hit) throw new Error('File not found on this card.')
      selected = [hit]
    } else {
      selected = attached
    }
    let tmpDir: string | null = null
    let tmpFailed = false
    if (this.deps.tmp) {
      try {
        tmpDir = await this.deps.tmp.ensure(chatId)
      } catch {
        tmpFailed = true
      }
    }
    const safeCardId = item.id.replace(/[^A-Za-z0-9-]/g, '') || 'card'
    const lines: string[] = []
    const images: TodoToolImage[] = []
    let b64Used = 0
    for (const a of selected) {
      if (!ID_RE.test(a.id)) {
        lines.push(`- [${a.id}] ${a.name} (file unavailable)`)
        continue
      }
      const src = files.pathOf(TODO_FILES, a)
      let fileSize: number
      try {
        const st = await fs.stat(src)
        if (!st.isFile()) {
          lines.push(`- [${a.id}] ${a.name} (file missing on disk)`)
          continue
        }
        fileSize = st.size
      } catch {
        lines.push(`- [${a.id}] ${a.name} (file missing on disk)`)
        continue
      }
      let localPath: string | null = null
      let copyFailed = tmpFailed
      if (tmpDir !== null) {
        try {
          localPath = await copyCardFileToTmp(tmpDir, safeCardId, a.id, safeFileName(a.name), src)
        } catch {
          copyFailed = true
        }
      }
      const info = `${a.mime}, ${formatSize(a.size)}`
      const notes: string[] = []
      if (copyFailed) notes.push('could not copy')
      const inlineable = a.kind === 'image' && INLINE_IMAGE_TYPES.includes(a.mime) && fileSize <= INLINE_IMAGE_MAX_BYTES
      if (inlineable) {
        const estB64 = Math.ceil(fileSize / 3) * 4
        if (b64Used + estB64 <= INLINE_BUDGET_B64) {
          try {
            const buf = await fs.readFile(src)
            if (buf.length <= INLINE_IMAGE_MAX_BYTES) {
              const data = buf.toString('base64')
              if (b64Used + data.length <= INLINE_BUDGET_B64) {
                b64Used += data.length
                images.push({ mimeType: a.mime, data })
                notes.push('image shown below')
              } else {
                notes.push(`not shown inline due to size limit; call get_files with file_id "${a.id}" to view it`)
              }
            }
          } catch {
            notes.push('could not read image')
          }
        } else {
          notes.push(`not shown inline due to size limit; call get_files with file_id "${a.id}" to view it`)
        }
      }
      const pathPart = localPath ? ` — ${localPath}` : ''
      const notePart = notes.length > 0 ? ` (${notes.join('; ')})` : ''
      lines.push(`- [${a.id}] ${a.name} (${info})${pathPart}${notePart}`)
    }
    return {
      text: [`Files on "${item.text}":`, ...lines].join('\n'),
      ...(images.length > 0 ? { images } : {})
    }
  }

  async agentAdd(chatId: string, agent: string, turn: string, label: string, items: TodoAgentAdd[]): Promise<string> {
    const at = this.deps.now()
    const r = await this.mutate((f) => {
      const { file, added, skipped } = addTodos(f, items, agent, { chatId, turn, itemId: null, label, at }, at, () => this.deps.newId())
      return { file, changed: added, skipped }
    })
    this.touchFor(turn).added += r.changed.length
    this.added(chatId, r.changed, agent)
    const head = [r.changed.length > 0 ? `Added ${r.changed.length} to-do${r.changed.length === 1 ? '' : 's'}.` : 'Added nothing.']
    if (r.skipped.length > 0) head.push(`Skipped, already open: ${r.skipped.join('; ')}`)
    // Then each new card's assignee, as the board's picker would set it; a refusal leaves the card added, unassigned.
    const unassigned: string[] = []
    let file = r.file
    for (const e of items) {
      if (typeof e.assignee !== 'string') continue
      const card = r.changed.find((i) => i.text === normalizeTodoText(e.text))
      if (!card) continue
      try {
        await this.agentCardOps(card.id, { assignee: e.assignee, ...(e.folder ? { folder: e.folder } : {}) })
      } catch (err) {
        unassigned.push(`${card.text} (${err instanceof Error ? err.message : 'refused'})`)
      }
      file = await this.deps.store.loadBoard()
    }
    if (unassigned.length > 0) head.push(`Added but not assigned: ${unassigned.join('; ')}`)
    return this.answer(file, head)
  }

  async agentCheck(_chatId: string, agent: string, turn: string, ids: string[], done: boolean): Promise<string> {
    const r = await this.mutate((f) => checkTodos(f, ids, done, agent, this.deps.now()))
    const t = this.touchFor(turn)
    const texts = r.changed.map((i) => i.text)
    ;(done ? t.ticked : t.unticked).push(...texts)
    return this.answer(r.file, this.report(done ? 'Ticked' : 'Unticked', ids, r.changed))
  }

  async agentRemove(_chatId: string, agent: string, turn: string, ids: string[]): Promise<string> {
    const r = await this.mutate((f) => removeTodos(f, ids, agent, this.deps.now()))
    this.touchFor(turn).removed.push(...r.changed.map((i) => i.text))
    return this.answer(r.file, this.report('Removed', ids, r.changed))
  }

  /**
   * An agent's edit of cards' titles, notes and main task, any card on the board, all in one write. A card that cannot take
   * its edit (unknown, removed, an empty title, a main task that cannot hold it) keeps all it had and is named in the answer; the others still change.
   */
  async agentEdit(_chatId: string, agent: string, turn: string, items: TodoAgentEdit[]): Promise<string> {
    if (items.length > TODO_ADD_MAX) throw new Error(`At most ${TODO_ADD_MAX} items per edit`)
    const failed: string[] = []
    const failedIds = new Set<string>()
    const r = await this.mutate((f) => {
      let file = f
      const changed = new Map<string, TodoItem>()
      for (const { id, parentId, assignee: _a, folder: _f, status: _s, ...patch } of items) {
        if (patch.text === undefined && patch.description === undefined && patch.priority === undefined && parentId === undefined) continue
        try {
          const at = this.deps.now()
          const e = editTodo(file, id, patch, agent, at)
          const m = parentId !== undefined ? moveTodo(e.file, id, parentId, agent, at) : { file: e.file, changed: [] }
          file = m.file
          for (const i of [...e.changed, ...m.changed]) changed.set(i.id, i)
        } catch (e) {
          failed.push(`${id} (${e instanceof Error ? e.message : 'refused'})`)
          failedIds.add(id)
        }
      }
      // The latest copy of each card: a card edited twice in one call shows once, as it is now.
      return { file, changed: [...changed.keys()].map((id) => file.items.find((i) => i.id === id)!) }
    })
    // Then assignee and status, card by card, as the board's UI changes them (a To do starts the agent).
    const done = new Set(r.changed.map((i) => i.id))
    let file = r.file
    for (const { id, assignee, folder, status } of items) {
      if ((assignee === undefined && status === undefined) || failedIds.has(id)) continue
      try {
        const e = { ...(assignee !== undefined ? { assignee } : {}), ...(folder ? { folder } : {}), ...(status ? { status } : {}) }
        if (await this.agentCardOps(id, e)) done.add(id)
      } catch (e) {
        failed.push(`${id} (${e instanceof Error ? e.message : 'refused'})`)
      }
      file = await this.deps.store.loadBoard()
    }
    const changed = [...done].map((id) => file.items.find((i) => i.id === id)).filter((i): i is TodoItem => i !== undefined)
    if (changed.length > 0) {
      const t = this.touchFor(turn)
      t.edited = [...(t.edited ?? []), ...changed.map((i) => i.text)]
    }
    const n = changed.length
    const head = [n > 0 ? `Edited ${n} to-do${n === 1 ? '' : 's'}.` : 'Edited nothing.']
    if (failed.length > 0) head.push(`Not edited: ${failed.join('; ')}`)
    return this.answer(file, head)
  }

  /** The agent's questions: on the card its task chat works on, else as its comment on the card it names. */
  async agentAskUser(chatId: string, agent: string, turn: string, questions: TodoAsk[], id?: string): Promise<string> {
    const card = await this.cardOf(chatId, id)
    if (!card.own) {
      const text = questionsComment(questions)
      if (text === '') throw new Error('Write at least one question.')
      const title = await this.postToCard(card.id, agent, turn, 'blocked', text)
      const t = this.touchFor(turn)
      t.asked = [...(t.asked ?? []), ...questions.map((q) => q.text.trim()).filter((q) => q !== '')]
      return `Put your questions on "${title}" as your comment and moved it to Blocked. End your turn now: the user answers in that comment's thread.`
    }
    const todoId = card.id
    const twinned = await this.twinFirst(chatId, agent, todoId, questions)
    if (twinned) return twinned
    let asked: TodoQuestion[] = []
    await this.mutate((f) => {
      const r = askTodo(f, todoId, chatId, agent, questions, this.deps.now(), () => this.deps.newId())
      asked = r.asked
      return { file: r.file, changed: [] }
    }, 'file')
    const t = this.touchFor(turn)
    t.asked = [...(t.asked ?? []), ...asked.map((q) => q.text)]
    const n = asked.length
    return `Put ${n} question${n === 1 ? '' : 's'} on the task card. End your turn now: the user answers on the card, and the answers come back as a new message.`
  }

  /**
   * The twin's answers to a task agent's questions, or null to ask the user. Answered: the questions and answers stay on the card,
   * which keeps its column; the turn's touch records no question, so neither Blocked, a notification nor Autopilot's block follows.
   */
  private async twinFirst(chatId: string, agent: string, todoId: string, questions: TodoAsk[]): Promise<string | null> {
    if (!this.deps.twinAnswer) return null
    const shown = questions
      .map((q) => ({ text: q.text.trim(), options: (q.options ?? []).map((o) => o.trim()).filter((o) => o !== '') }))
      .filter((q) => q.text !== '')
    if (shown.length === 0) return null
    const item = (await this.deps.store.loadBoard()).items.find((i) => i.id === todoId)
    const context = [item?.text ?? '', item?.description ?? ''].filter((s) => s.trim() !== '').join('\n\n')
    const r = await this.deps.twinAnswer({ chatId, agent, todoId, context, questions: shown }).catch(() => null)
    if (!r || r.answers.length !== shown.length) return null
    let answered: TodoQuestion[] = []
    try {
      await this.mutate((f) => {
        const a = askTodoAnswered(
          f,
          todoId,
          chatId,
          agent,
          shown,
          r.answers.map((text) => ({ text, twin: r.mark })),
          this.deps.now(),
          () => this.deps.newId()
        )
        answered = a.asked
        return { file: a.file, changed: [] }
      }, 'file')
    } catch {
      // The card changed under the twin (too many questions, the task moved): ask the user as before.
      return null
    }
    const lines = answered.map((q) => `> ${q.text.replace(/\n/g, '\n> ')}\n\n${q.answer?.text ?? ''}`)
    return [
      "The user's twin answered for them (it answers only when it knows how they decide this kind of thing; the user can check it on the card):",
      ...lines,
      'Go on with these answers in this turn. Do not end your turn to wait for the user.'
    ].join('\n\n')
  }

  /** The task agent says the card's work is done. */
  async agentReview(chatId: string, agent: string, turn: string, summary: string, id?: string): Promise<string> {
    const card = await this.cardOf(chatId, id)
    if (!card.own) {
      if (summary.trim() === '') throw new Error('Write a short summary first.')
      const title = await this.postToCard(card.id, agent, turn, 'review', summary)
      this.touchFor(turn).review = true
      return `Moved "${title}" to In review with your summary as its comment. End your turn with a short summary for the user; they tick the card or write back.`
    }
    const todoId = card.id
    await this.mutate((f) => ({ file: reviewTodo(f, todoId, chatId, summary, this.deps.now()).file, changed: [] }), 'file')
    this.touchFor(turn).review = true
    return 'Marked the task card ready for review. End your turn with a short summary for the user; they tick the card or write back.'
  }

  /** An agent's comment on any card of the board (the user reads it on the card). */
  async agentComment(_chatId: string, agent: string, turn: string, id: string, text: string): Promise<string> {
    let title = ''
    const r = await this.mutate((f) => {
      const c = commentTodo(f, id, text, agent, this.deps.now(), () => this.deps.newId())
      title = c.file.items.find((i) => i.id === id)?.text ?? ''
      return { file: c.file, changed: [] }
    })
    const t = this.touchFor(turn)
    t.commented = [...(t.commented ?? []), title]
    return this.answer(r.file, [`Commented on "${title}".`])
  }

  /** A reminder the agent set this turn (`remind`): the reply shows it beside the board's changes. */
  noteReminder(turn: string, r: { text: string; at: number }): void {
    const t = this.touchFor(turn)
    t.reminded = [...(t.reminded ?? []), { text: r.text, at: r.at }]
  }

  /** What the turn did to the board so far, or null if nothing; a copy, so the caller may keep it. */
  touch(turn: string): TodoTouch | null {
    const t = this.touches.get(turn)
    const asked = t?.asked ?? []
    const commented = t?.commented ?? []
    const edited = t?.edited ?? []
    const reminded = t?.reminded ?? []
    if (
      !t ||
      (t.added === 0 &&
        t.ticked.length + t.unticked.length + t.removed.length + asked.length + commented.length + edited.length + reminded.length === 0 &&
        !t.review)
    )
      return null
    return {
      added: t.added,
      ticked: [...t.ticked],
      unticked: [...t.unticked],
      removed: [...t.removed],
      ...(asked.length > 0 ? { asked: [...asked] } : {}),
      ...(t.review ? { review: true as const } : {}),
      ...(commented.length > 0 ? { commented: [...commented] } : {}),
      ...(edited.length > 0 ? { edited: [...edited] } : {}),
      ...(reminded.length > 0 ? { reminded: reminded.map((r) => ({ ...r })) } : {})
    }
  }

  /** Points the turn's items at the reply item they came from. Not a change anyone sees as new: rev stays. */
  async settle(chatId: string, turn: string, itemId: string | null): Promise<void> {
    if (itemId === null) return
    const at = this.deps.now()
    const mine = (i: TodoItem) => i.from.chatId === chatId && i.from.turn === turn && i.from.itemId === null
    await this.mutate((f) => {
      if (!f.items.some(mine)) return { file: f, changed: [] }
      const items = f.items.map((i) => (mine(i) ? { ...i, from: { ...i.from, itemId }, updatedAt: at } : i))
      return { file: { ...f, items }, changed: [] }
    }, 'file')
  }

  /**
   * The agent's session in this chat has seen the board as it was at `rev`, the one its note read. Not the rev at turn
   * end: what others change while its reply runs is still news next turn. Its own later changes need nothing:
   * changesSince leaves them out.
   */
  async markSeen(chatId: string, agent: string, rev: number): Promise<void> {
    const key = seenKey(chatId, agent)
    await this.mutate((f) => {
      const seen = Math.max(f.seen[key] ?? 0, rev) // a stale read never moves it back
      // An empty board stays without a file: every turn of every chat ends here. A missing seen reads as 0.
      if (f.seen[key] === seen || (f.rev === 0 && f.items.length === 0)) return { file: f, changed: [] }
      return { file: { ...f, seen: { ...f.seen, [key]: seen } }, changed: [] }
    }, 'none')
  }

  /**
   * The block an agent's message gets before its turn. `force` is a new or seeded session, `asked` a `/todo` turn: both
   * get the open items. A session that never saw the board gets them once too. Otherwise only what others changed since
   * the session saw it is said, so a busy board does not cost every turn its whole list.
   */
  async note(chatId: string, agent: string, o: { force: boolean; asked: boolean }): Promise<{ text: string | null; rev: number }> {
    const f = await this.deps.store.loadBoard()
    // A task's chat also hears, every turn, what its card is and how to use it.
    const parts = [this.noteText(f, seenKey(chatId, agent), agent, o), await this.taskNoteOf(chatId, f)].filter(
      (p): p is string => p !== null
    )
    // The rev read, even with no text: it is what the agent has seen once its turn ran (markSeen).
    return { text: parts.length > 0 ? parts.join('\n\n') : null, rev: f.rev }
  }

  private noteText(f: TodoFile, key: string, agent: string, o: { force: boolean; asked: boolean }): string | null {
    // An empty board keeps messages as they were; only a /todo turn hears it is empty.
    if (!o.asked && f.items.length === 0) return null
    const seen = f.seen[key]
    const since = this.sinceLines(f, key, agent)
    // A session that never saw the board, with something on it that is not its own work: the board once, as a new one gets it.
    const unseen = seen === undefined && changesSince(f, 0, agent).length > 0
    if (o.force || o.asked || unseen) {
      // What others changed comes first, so the cut drops open items (list returns them whole), not the user's ticks.
      return cut([NOTE_HEAD, ...since, ...this.openLines(f, since.length > 0)], NOTE_MAX)
    }
    if (since.length === 0) return null
    return cut([NOTE_HEAD, ...since, WHOLE_BOARD], NOTE_MAX)
  }

  endTurn(turn: string): void {
    this.touches.delete(turn)
    this.ended.add(turn)
    if (this.ended.size > ENDED_KEPT)
      for (const oldest of this.ended) {
        this.ended.delete(oldest)
        break
      }
  }

  /** The card a task's chat works on, as its note says it; null for a plain chat. */
  private async taskNoteOf(chatId: string, f: TodoFile): Promise<string | null> {
    const link = (await this.deps.store.get(chatId))?.task
    if (!link) return null
    const item = f.items.find((i) => i.id === link.todoId)
    const live = item && item.removed === null ? item : null
    return taskNote(live, { nightShift: live !== null && this.deps.shiftOpen?.(live) === true })
  }

  /**
   * The card a card tool acts on: `id`, else the card this chat works on, else the card whose comment this chat
   * answers. `own` is the chat's own task card, which keeps the task's questions and review; any other goes by comment.
   */
  private async cardOf(chatId: string, id: string | undefined): Promise<{ id: string; own: boolean }> {
    const meta = await this.deps.store.get(chatId)
    const todoId = id ?? meta?.task?.todoId ?? meta?.cardComments?.todoId
    if (!todoId) throw new Error(NO_CARD)
    return { id: todoId, own: meta?.task?.todoId === todoId }
  }

  /** The agent's text as its comment on the card, and the card moved; the card's title. */
  private async postToCard(id: string, agent: string, turn: string, status: 'blocked' | 'review', text: string): Promise<string> {
    let title = ''
    await this.mutate((f) => {
      const r = postToCard(f, id, agent, status, text, this.deps.now(), () => this.deps.newId())
      title = r.item.text
      return { file: r.file, changed: [] }
    })
    const t = this.touchFor(turn)
    t.commented = [...(t.commented ?? []), title]
    return title
  }

  // A signal for workflows: it must never fail or slow an add the user or agent already made.
  private added(chatId: string, items: TodoItem[], by: string): void {
    if (items.length === 0 || !this.deps.onAdded) return
    try {
      this.deps.onAdded(chatId, items, by)
    } catch {
      /* the add is done */
    }
  }

  /** The turn's record; for a turn that already ended, a loose one that is never kept (its change stays on the board). */
  private touchFor(turn: string): TodoTouch {
    if (this.ended.has(turn)) return { added: 0, ticked: [], unticked: [], removed: [] }
    let t = this.touches.get(turn)
    if (!t) this.touches.set(turn, (t = { added: 0, ticked: [], unticked: [], removed: [] }))
    return t
  }

  // 'rev' tells when the rev moved, 'file' when anything changed (a task's own change), 'none' never.
  private async mutate<X extends { changed: TodoItem[] }>(
    op: (f: TodoFile) => { file: TodoFile } & X,
    notify: 'rev' | 'file' | 'none' = 'rev'
  ): Promise<{ file: TodoFile } & X> {
    let res!: { file: TodoFile } & X
    let before!: TodoFile
    await this.deps.store.updateBoard((f) => ((before = f), (res = op(f)).file))
    const moved = notify === 'rev' ? res.file.rev !== before.rev : notify === 'file' && res.file !== before
    if (moved) this.deps.onChanged(res.file.rev)
    return res
  }

  /** The open items in short form; `heading` is false under a header of its own. */
  private openLines(f: TodoFile, heading = true, line: (i: TodoItem) => string = short): string[] {
    const open = openTodos(f)
    if (open.length === 0) return ['No open to-dos.']
    return [...(heading ? ['Open to-dos:'] : []), ...open.map(line)]
  }

  /** What others did since this session last saw the board, one line per item. A session that never saw it has no "last turn". */
  private sinceLines(f: TodoFile, key: string, agent: string): string[] {
    const seen = f.seen[key]
    const ch = seen === undefined ? [] : changesSince(f, seen, agent)
    if (ch.length === 0) return []
    return ['Since your last turn:', ...ch.map((i) => `- ${i.last.action} by ${who(i.last.by)}: ${i.text}${commentOf(i)}`)]
  }

  private report(verb: string, ids: string[], changed: TodoItem[]): string[] {
    const hit = new Set(changed.map((i) => i.id))
    const miss = ids.filter((id) => !hit.has(id))
    const head = [changed.length > 0 ? `${verb} ${changed.length} to-do${changed.length === 1 ? '' : 's'}.` : `${verb} nothing.`]
    if (miss.length > 0) head.push(`No change for: ${miss.join(', ')} (unknown, removed or already so)`)
    return head
  }

  /** Every tool answer ends with the open board, so the agent's own history stays current. */
  private answer(f: TodoFile, head: string[]): string {
    return cut([...head, ...this.openLines(f)], NOTE_MAX)
  }
}
