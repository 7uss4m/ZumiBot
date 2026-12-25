import {
  ATTEMPTS_MAX,
  ATTEMPTS_MIN,
  TODO_FILES_MAX,
  TODO_COMMENT_FILES_MAX,
  TODO_QUESTIONS_MAX,
  isTodoPriority,
  isTodoStatus,
  type TodoPriority,
  type TodoStatus
} from '@zumibot/shared/todos'
import type { TodoCardEdit, TodoCreateInput } from '@zumibot/shared/types'
import { TODO_ID_MAX, bool, str, strings, todoId } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type TodosHandlerDeps = Pick<HandlerDeps, 'nightShift' | 'todos' | 'hubAssignees' | 'proof'>

const TODO_IDS_MAX = 200

function todoStatus(v: unknown): TodoStatus {
  if (!isTodoStatus(v)) throw new TypeError("status must be 'new', 'todo', 'blocked', 'progress', 'review' or 'done'")
  return v
}

/** A card's priority, or null to clear it. */
function priorityArg(v: unknown): TodoPriority | null {
  if (v === null) return null
  if (!isTodoPriority(v)) throw new TypeError('Unknown priority')
  return v
}

/** The agents a card runs as in the night shift (2 to 5, the service checks the rest), or null to clear. */
function nightAgents(v: unknown): string[] | null {
  if (v === null) return null
  const a = strings(v, 'agents')
  if (a.length < ATTEMPTS_MIN || a.length > ATTEMPTS_MAX) throw new TypeError(`agents must name ${ATTEMPTS_MIN} to ${ATTEMPTS_MAX} agents`)
  return a
}

/** The agents a set of attempts runs: 2 to 5 `{agent}` entries, the same agent allowed twice. The service checks they exist. */
function attemptPicks(v: unknown): { agent: string }[] {
  if (!Array.isArray(v)) throw new TypeError('picks must be an array')
  if (v.length < ATTEMPTS_MIN || v.length > ATTEMPTS_MAX) throw new TypeError(`picks must name ${ATTEMPTS_MIN} to ${ATTEMPTS_MAX} agents`)
  return v.map((p) => {
    const o = p as Record<string, unknown> | null
    if (typeof o !== 'object' || o === null || typeof o.agent !== 'string') throw new TypeError('each pick must be {agent}')
    return { agent: str(o.agent, 'agent') }
  })
}

/** Who a card is for: 'user', an agent's name, or null for nobody. */
function assigneeArg(v: unknown): string | null {
  return v === null ? null : str(v, 'assignee')
}

// Lengths are the shared rules' (they cut); these bounds only keep a request's size sane before they run.
const CARD_TEXT_BOUND = 100_000

function boundedText(v: unknown, what: string): string {
  const t = str(v, what)
  if (t.length > CARD_TEXT_BOUND) throw new TypeError(`${what} is too long`)
  return t
}

/** A card edit: only known keys, files as staged ids to add and card file ids to remove. */
function todoCardEdit(v: unknown): TodoCardEdit {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('patch must be an object')
  const o = v as Record<string, unknown>
  if (Object.keys(o).some((k) => !['text', 'description', 'addFiles', 'removeFiles'].includes(k)))
    throw new TypeError('patch has an unknown key')
  const ids = (x: unknown, what: string): string[] => {
    const a = strings(x, what)
    if (a.length > TODO_FILES_MAX || new Set(a).size !== a.length || a.some((id) => id.length < 1 || id.length > TODO_ID_MAX))
      throw new TypeError(`${what} must hold at most ${TODO_FILES_MAX} distinct ids`)
    return a
  }
  return {
    ...(o['text'] !== undefined ? { text: boundedText(o['text'], 'text') } : {}),
    ...(o['description'] !== undefined ? { description: boundedText(o['description'], 'description') } : {}),
    ...(o['addFiles'] !== undefined ? { addFiles: ids(o['addFiles'], 'addFiles') } : {}),
    ...(o['removeFiles'] !== undefined ? { removeFiles: ids(o['removeFiles'], 'removeFiles') } : {})
  }
}

/** A comment's images: staged ids, distinct, at most TODO_COMMENT_FILES_MAX. */
function commentFileIds(v: unknown): string[] {
  const a = strings(v, 'files')
  if (a.length > TODO_COMMENT_FILES_MAX || new Set(a).size !== a.length || a.some((id) => id.length < 1 || id.length > TODO_ID_MAX))
    throw new TypeError(`files must hold at most ${TODO_COMMENT_FILES_MAX} distinct ids`)
  return a
}

function todoAnswers(v: unknown): { id: string; text: string }[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > TODO_QUESTIONS_MAX)
    throw new TypeError(`answers must hold 1 to ${TODO_QUESTIONS_MAX} answers`)
  return v.map((a) => {
    if (typeof a !== 'object' || a === null || Array.isArray(a)) throw new TypeError('each answer must be {id, text}')
    const o = a as Record<string, unknown>
    if (Object.keys(o).some((k) => k !== 'id' && k !== 'text')) throw new TypeError('each answer must be {id, text}')
    return { id: todoId(o['id']), text: boundedText(o['text'], 'text') }
  })
}

function todoIds(v: unknown): string[] {
  const a = strings(v, 'ids')
  if (a.length < 1 || a.length > TODO_IDS_MAX) throw new TypeError(`ids must hold 1 to ${TODO_IDS_MAX} ids`)
  if (a.some((x) => x.length > TODO_ID_MAX)) throw new TypeError(`ids must be at most ${TODO_ID_MAX} characters each`)
  return a
}

/** A card created from the UI (Send to Board / Night Shift): only known keys, bounded text, valid priority. */
function todoCreateInput(v: unknown): TodoCreateInput {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('input must be an object')
  const o = v as Record<string, unknown>
  if (Object.keys(o).some((k) => !['text', 'description', 'chatId', 'itemId', 'assignee', 'folder', 'priority', 'parentId'].includes(k)))
    throw new TypeError('input has an unknown key')
  return {
    text: boundedText(o['text'], 'text'),
    ...(o['description'] !== undefined ? { description: boundedText(o['description'], 'description') } : {}),
    ...(o['chatId'] !== undefined ? { chatId: o['chatId'] === null ? null : str(o['chatId'], 'chatId') } : {}),
    ...(o['itemId'] !== undefined ? { itemId: o['itemId'] === null ? null : str(o['itemId'], 'itemId') } : {}),
    ...(o['assignee'] !== undefined ? { assignee: assigneeArg(o['assignee']) } : {}),
    ...(o['folder'] !== undefined ? { folder: o['folder'] === null ? null : str(o['folder'], 'folder') } : {}),
    ...(o['priority'] !== undefined ? { priority: priorityArg(o['priority']) } : {}),
    ...(o['parentId'] !== undefined ? { parentId: str(o['parentId'], 'parentId') } : {})
  }
}

/** The todos:* and attempts:* RPC methods: to-dos, cards and the task board, and several agents trying one card. */
export function createTodosHandlers(
  d: TodosHandlerDeps,
  ctx: Pick<HandlerContext, 'taskCards' | 'commentAsks' | 'attemptSets'>
): AreaHandlers {
  const { taskCards, commentAsks, attemptSets } = ctx
  return {
    'todos:board': async () => ({ ...(await d.todos.board()), ...(d.proof ? { proofHost: await d.proof.host() } : {}) }),
    'todos:assignees': async () => (d.hubAssignees ? d.hubAssignees() : []),
    // A chat's side panel: the live items made in it.
    'todos:list': (chatId) => d.todos.list(str(chatId, 'chatId')),
    'todos:add': (text, chatId) =>
      d.todos.userAdd(str(text, 'text'), chatId === null || chatId === undefined ? null : str(chatId, 'chatId')),
    'todos:create': (input) => taskCards.create(todoCreateInput(input)),
    'todos:check': (ids, done) => d.todos.userCheck(todoIds(ids), bool(done, 'done')),
    'todos:remove': (ids) => d.todos.userRemove(todoIds(ids)),
    'todos:restore': (ids) => d.todos.userRestore(todoIds(ids)),
    'todos:edit': (id, patch) => d.todos.userEdit(todoId(id), todoCardEdit(patch)),
    'todos:assign': (id, assignee, folder) =>
      taskCards.assign(todoId(id), assigneeArg(assignee), folder === null ? null : str(folder, 'folder')),
    'todos:setFolder': (id, folder) => taskCards.setFolder(todoId(id), folder === null ? null : str(folder, 'folder')),
    'todos:answer': (id, answers) => taskCards.answer(todoId(id), todoAnswers(answers)),
    'todos:reply': (id, text) => taskCards.reply(todoId(id), boundedText(text, 'text')),
    'todos:move': (id, status) => taskCards.move(todoId(id), todoStatus(status)),
    'todos:setPriority': async (id, priority) => void (await d.todos.userSetPriority(todoId(id), priorityArg(priority))),
    'todos:setParent': (id, parentId) => d.todos.userSetParent(todoId(id), parentId === null ? null : todoId(parentId)),
    'todos:setNightAttempts': async (id, agents, folder) =>
      void (await taskCards.setNightAttempts(todoId(id), nightAgents(agents), folder === null ? null : str(folder, 'folder'))),
    'todos:comment': (id, text, replyTo, files) =>
      commentAsks.comment(
        todoId(id),
        boundedText(text, 'text'),
        replyTo === undefined || replyTo === null ? null : todoId(replyTo),
        files === undefined || files === null ? [] : commentFileIds(files)
      ),
    'todos:editComment': (id, commentId, text) => d.todos.userEditComment(todoId(id), todoId(commentId), boundedText(text, 'text')),
    'todos:deleteComment': (id, commentId) => d.todos.userDeleteComment(todoId(id), todoId(commentId)),
    'attempts:start': (id, picks, folder) =>
      attemptSets.start(todoId(id), attemptPicks(picks), folder === undefined || folder === null ? null : str(folder, 'folder')),
    'attempts:keep': async (id, chatId) => {
      const todo = todoId(id)
      const chat = str(chatId, 'chatId')
      const r = await attemptSets.keep(todo, chat)
      // Not awaited: a push can take minutes, and the Keep has happened. kept never rejects.
      void d.nightShift?.kept(todo, chat)
      return r
    },
    'attempts:cancel': (id) => attemptSets.cancel(todoId(id))
  }
}
