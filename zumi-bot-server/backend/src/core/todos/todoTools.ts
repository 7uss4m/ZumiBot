import {
  TODO_ADD_MAX,
  TODO_AGENT_DESC_MAX,
  TODO_ASK_MAX,
  TODO_GROUP_MAX,
  TODO_OPEN_MAX,
  TODO_OPTION_MAX,
  TODO_OPTIONS_MAX,
  TODO_QUESTION_MAX,
  TODO_COMMENT_MAX,
  TODO_REVIEW_MAX,
  TODO_TEXT_MAX,
  TODO_PRIORITIES,
  isTodoPriority,
  normalizeTodoText,
  type TodoPriority,
  type TodoStatus
} from '@zumibot/shared/todos'
import {
  WATCH_DAYS_DEFAULT,
  WATCH_DAYS_MAX,
  WATCH_NAME_MAX,
  WATCH_NOTIFY_BODY_MAX,
  WATCH_NOTIFY_TITLE_MAX,
  WATCH_PER_CHAT,
  WATCH_PROMPT_MAX,
  WATCH_THEN_MAX,
  isTime,
  type WatchThen
} from '@zumibot/shared/watches'

export type TodoCall =
  | { op: 'list' }
  | { op: 'add'; items: TodoAgentAdd[] }
  | { op: 'check'; ids: string[]; done: boolean }
  | { op: 'remove'; ids: string[] }
  | { op: 'edit'; items: TodoAgentEdit[] }
  // The wire form is the tool's own (the server parses the bridge's call again), so `question` stays `question`.
  | { op: 'ask_user'; questions: { question: string; options: string[] }[]; id?: string }
  | { op: 'ready_for_review'; summary: string; id?: string }
  | { op: 'comment'; id: string; text: string }
  // The tool's `file_id` is `fileId` here; parseTodoWire maps it back, as for `ends_in_days`.
  | { op: 'get_files'; id: string; fileId?: string }
  // The tool's `ends_in_days` is `endsInDays` here; parseTodoWire maps it back, since the server parses the bridge's call again.
  | ({ op: 'watch' } & WatchFields)
  | ({ op: 'edit_watch'; id: string } & WatchFields)
  | { op: 'list_watches' }
  | { op: 'stop_watch'; id: string }

export interface WatchFields {
  name: string
  prompt: string
  time: string
  days?: number[]
  endsInDays?: number
  then?: WatchThen[]
}

export interface TodoAgentAdd {
  text: string
  group?: string | null
  description?: string
  priority?: TodoPriority
  assignee?: string | null // an agent handle or 'user'; null or absent: nobody
  folder?: string // where an agent's chat runs; absent: the agent's own folder
}

export interface TodoAgentEdit {
  id: string
  text?: string
  description?: string
  priority?: TodoPriority | null // null clears it
  assignee?: string | null // null: nobody
  folder?: string
  status?: TodoAgentStatus
}

/** The columns an agent may move a card to with edit; Done stays with check. */
export type TodoAgentStatus = Exclude<TodoStatus, 'done'>
export const TODO_AGENT_STATUSES: readonly TodoAgentStatus[] = ['new', 'todo', 'blocked', 'progress', 'review']
const FOLDER_MAX = 4096

// The board's own levels (the UI's Priority field), most urgent first.
const PRIORITY_HELP =
  "The card's priority, most urgent first: urgent, high, medium, low. A New card with a priority that is assigned to an agent is queued for Night Shift when Night Shift is on."
const prioritySchema = { type: 'string', enum: [...TODO_PRIORITIES], description: PRIORITY_HELP }
const ASSIGNEE_HELP =
  "Who does the card: an agent's handle exactly as list shows it (a plain name is an agent of the server that holds the board, name@label one of a paired server, e.g. coder@laptop), or user. Assigning starts nothing; moving the card to To do starts its agent."
const FOLDER_HELP = "The folder the agent's chat runs in, on that agent's server. Leave out to use the agent's own folder."
const assigneeSchema = { type: ['string', 'null'], minLength: 1, maxLength: 200, description: `${ASSIGNEE_HELP} null: nobody.` }
const folderSchema = { type: 'string', minLength: 1, maxLength: FOLDER_MAX, description: FOLDER_HELP }
const statusSchema = {
  type: 'string',
  enum: [...TODO_AGENT_STATUSES],
  description:
    "The card's column: new (New), todo (To do), blocked (Blocked), progress (In progress), review (In review). To do or In progress starts the assigned agent at once, exactly as a move on the board does, and needs an assignee. Mark a card done with check, not here."
}

const idSchema = { type: 'string', minLength: 1, maxLength: 128 }
const idsSchema = { type: 'array', minItems: 1, maxItems: TODO_OPEN_MAX, items: idSchema }

// The one-sentence rules of the spec's fixed paragraph, one per tool. The names carry no chat id: the server binds it.
const watchProperties = {
  name: { type: 'string', minLength: 1, maxLength: WATCH_NAME_MAX, description: 'A short title the user sees.' },
  prompt: { type: 'string', minLength: 1, maxLength: WATCH_PROMPT_MAX },
  time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: "HH:MM, 24-hour, in the user's time zone." },
  days: {
    type: 'array',
    minItems: 1,
    maxItems: 7,
    uniqueItems: true,
    items: { type: 'integer', minimum: 0, maximum: 6 },
    description: 'Weekdays to check on, 0 = Sunday. Leave out for every day.'
  },
  ends_in_days: { type: 'integer', minimum: 1, maximum: WATCH_DAYS_MAX },
  then: {
    type: 'array',
    minItems: 1,
    maxItems: WATCH_THEN_MAX,
    description:
      "Steps to run, in order, once the goal is met. kind agent: that agent (its exact name) gets prompt in a new chat in this chat's folder, with the earlier step's output attached. kind notify: the user gets a notification with title and optional body.",
    items: {
      type: 'object',
      required: ['kind'],
      additionalProperties: false,
      properties: {
        kind: { type: 'string', enum: ['agent', 'notify'] },
        agent: { type: 'string', minLength: 1, maxLength: 100 },
        prompt: { type: 'string', minLength: 1, maxLength: WATCH_PROMPT_MAX },
        title: { type: 'string', minLength: 1, maxLength: WATCH_NOTIFY_TITLE_MAX },
        body: { type: 'string', maxLength: WATCH_NOTIFY_BODY_MAX }
      }
    }
  }
}

export const todoTools = [
  {
    name: 'list',
    description:
      "Return the open to-dos of the user's task board (id, group, text, who made it, who has it, link, notes and comments) and what changed since you last saw it; never show raw ids to the user (use the card's link instead).",
    inputSchema: { type: 'object' as const, properties: {}, required: [] as string[], additionalProperties: false }
  },
  {
    name: 'add',
    description: `Add to-dos only when the user's message asks for a to-do list: one short actionable line each about something the user has to do (with its link if there is one) and a description that holds everything needed to act on it, up to ${TODO_ADD_MAX} per call, skipping anything already open even when worded differently, and using the reply's own headings as group.`,
    inputSchema: {
      type: 'object' as const,
      required: ['items'],
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['text'],
            additionalProperties: false,
            properties: {
              text: { type: 'string', maxLength: TODO_TEXT_MAX },
              group: { type: ['string', 'null'], maxLength: TODO_GROUP_MAX },
              description: {
                type: 'string',
                maxLength: TODO_AGENT_DESC_MAX,
                description:
                  'Everything needed to act on the item without this chat: the context from your reply, names, links, numbers, dates. It may be given to another agent that never sees this chat.'
              },
              priority: prioritySchema,
              assignee: assigneeSchema,
              folder: folderSchema
            }
          }
        }
      }
    }
  },
  {
    name: 'check',
    description:
      'Tick a to-do when you finished it for the user in this turn or when the user says it is done, and untick it (done false) when the user says so.',
    inputSchema: {
      type: 'object' as const,
      required: ['ids', 'done'],
      additionalProperties: false,
      properties: { ids: idsSchema, done: { type: 'boolean' } }
    }
  },
  {
    name: 'remove',
    description: 'Remove a to-do only when the user asks you to.',
    inputSchema: { type: 'object' as const, required: ['ids'], additionalProperties: false, properties: { ids: idsSchema } }
  },
  {
    name: 'edit',
    description: `Change to-dos already on the board, only when the user asks you to: title, description, priority, assignee (with folder) and status (its column), up to ${TODO_ADD_MAX} per call; give only the fields that change, an empty description clears it and null clears priority or assignee. Assignee and status do what the same change on the board does: To do starts the assigned agent. Never remove and re-add a card to change it.`,
    inputSchema: {
      type: 'object' as const,
      required: ['items'],
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['id'],
            additionalProperties: false,
            properties: {
              id: idSchema,
              text: { type: 'string', minLength: 1, maxLength: TODO_TEXT_MAX },
              description: { type: 'string', maxLength: TODO_AGENT_DESC_MAX },
              priority: { type: ['string', 'null'], enum: [...TODO_PRIORITIES, null], description: `${PRIORITY_HELP} null clears it.` },
              assignee: assigneeSchema,
              folder: folderSchema,
              status: statusSchema
            }
          }
        }
      }
    }
  },
  // The two card tools work from any chat: the card is `id`, else the one this chat works on or was mentioned on.
  {
    name: 'ask_user',
    description: `Put your questions for the user on a card (up to ${TODO_ASK_MAX}, each with optional short choices) and move it to Blocked, then end your turn. Works from any chat: id names the card, and may be left out in a chat opened on a card (its task chat, or the chat a card comment mentioned you in). In the card's task chat the answers come back as a new message, so use this instead of AskUserQuestion there; elsewhere the questions go on the card as your comment and the user answers in its thread.`,
    inputSchema: {
      type: 'object' as const,
      required: ['questions'],
      additionalProperties: false,
      properties: {
        id: idSchema,
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: TODO_ASK_MAX,
          items: {
            type: 'object',
            required: ['question'],
            additionalProperties: false,
            properties: {
              question: { type: 'string', maxLength: TODO_QUESTION_MAX },
              options: { type: 'array', maxItems: TODO_OPTIONS_MAX, items: { type: 'string', maxLength: TODO_OPTION_MAX } }
            }
          }
        }
      }
    }
  },
  {
    name: 'ready_for_review',
    description:
      "When a card's work is done, move it to In review with a short summary of what you did and how to check it, then end your turn. The user ticks the card or writes back. Works from any chat: id names the card, and may be left out in a chat opened on a card (its task chat, or the chat a card comment mentioned you in). Outside the card's task chat the summary goes on the card as your comment.",
    inputSchema: {
      type: 'object' as const,
      required: ['summary'],
      additionalProperties: false,
      properties: { id: idSchema, summary: { type: 'string', maxLength: TODO_REVIEW_MAX } }
    }
  },
  {
    name: 'comment',
    description:
      "Add a comment to a card on the board, which the user reads on the card: a short update, a finding, or a reply to the user's comment. Not for questions you need answered (use ask_user) nor for your final summary (use ready_for_review).",
    inputSchema: {
      type: 'object' as const,
      required: ['id', 'text'],
      additionalProperties: false,
      properties: { id: idSchema, text: { type: 'string', maxLength: TODO_COMMENT_MAX } }
    }
  },
  {
    name: 'get_files',
    description:
      "Get the images or files attached to a card on the board (by card id from list, and optional file_id for one specific file). Returns each file's local path so you can open, process or upload it, and shows inline images directly; never show card or file ids to the user.",
    inputSchema: {
      type: 'object' as const,
      required: ['id'],
      additionalProperties: false,
      properties: { id: idSchema, file_id: idSchema }
    }
  },
  {
    name: 'watch',
    description: `Check something again later on a schedule, quietly: each day at time (HH:MM, the user's clock) a hidden check runs as you and speaks only when it found something worth telling the user. Write prompt so the check can run without this chat: what to check and where, the current state, and what change to report. When the user also wants things done once the goal is met (ask another agent to do work, then notify them), list those in then, in order: the watch then runs as a workflow that checks on the schedule and, once the goal is met, runs each step and switches itself off. Up to ${WATCH_PER_CHAT} watches at once per chat; it ends after ends_in_days (1-${WATCH_DAYS_MAX}, default ${WATCH_DAYS_DEFAULT}) or when the check finds the goal met. To change a watch use edit_watch, never stop_watch then watch. Never promise a recurring check you have not scheduled with this.`,
    inputSchema: { type: 'object' as const, required: ['name', 'prompt', 'time'], additionalProperties: false, properties: watchProperties }
  },
  {
    name: 'edit_watch',
    description:
      "Change one of this chat's watches (id from list_watches): give its whole new definition, as for watch. It replaces the old one, which is deleted.",
    inputSchema: {
      type: 'object' as const,
      required: ['id', 'name', 'prompt', 'time'],
      additionalProperties: false,
      properties: { id: idSchema, ...watchProperties }
    }
  },
  {
    name: 'list_watches',
    description:
      "Return this chat's watches that are on (id, name, schedule, next check, end date, last result); never show ids to the user.",
    inputSchema: { type: 'object' as const, properties: {}, required: [] as string[], additionalProperties: false }
  },
  {
    name: 'stop_watch',
    description: "Delete one of this chat's watches, once its goal is met or when the user asks you to stop it.",
    inputSchema: { type: 'object' as const, required: ['id'], additionalProperties: false, properties: { id: idSchema } }
  }
]

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((k) => keys.includes(k))
}
const optionalId = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.length > 0 && v.length <= 128)
const bad = (what: string) => new Error(`Invalid to-do call: ${what}`)
const PRIORITY_BAD = `priority must be one of ${TODO_PRIORITIES.join(', ')}`
// Cut here as the service would: a full add then always fits the IPC's request limit, whatever length the agent sent.
const cutGroup = (group: string) => group.replace(/\s+/g, ' ').trim().slice(0, TODO_GROUP_MAX).trim()
const cutBlock = (s: string, max: number) => s.trim().slice(0, max).trim()

function ids(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > TODO_OPEN_MAX ||
    !value.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 128)
  )
    throw bad('ids must be a list of item ids')
  return value as string[]
}

/** Checks the arguments of one tool call exactly: unknown keys (a chat id included) are refused. Messages are plain and safe to show the agent. */
export function parseTodoCall(name: string, args: unknown): TodoCall {
  if (!record(args)) throw bad('arguments must be an object')
  switch (name) {
    case 'list':
      if (!exact(args, [])) throw bad('list takes no arguments')
      return { op: 'list' }
    case 'add': {
      if (!exact(args, ['items']) || !Array.isArray(args.items))
        throw bad('items must be a list of {text, group?, description?, priority?}')
      // The count rule (at most 50) is the service's, so the agent reads its own message; this only bounds memory.
      if (args.items.length > 1000) throw bad('too many items')
      const items = args.items.map((raw) => {
        if (
          !record(raw) ||
          !exact(raw, ['text', 'group', 'description', 'priority', 'assignee', 'folder']) ||
          typeof raw.text !== 'string' ||
          (raw.group !== undefined && raw.group !== null && typeof raw.group !== 'string') ||
          (raw.description !== undefined && typeof raw.description !== 'string')
        )
          throw bad('each item is {text, group?, description?, priority?, assignee?, folder?}')
        if (raw.priority !== undefined && !isTodoPriority(raw.priority)) throw bad(PRIORITY_BAD)
        const who = assigneeOf(raw)
        const text = normalizeTodoText(raw.text)
        const item: TodoAgentAdd = { text }
        if (raw.group !== undefined) item.group = raw.group === null ? null : cutGroup(raw.group)
        if (typeof raw.description === 'string') item.description = cutBlock(raw.description, TODO_AGENT_DESC_MAX)
        if (raw.priority !== undefined) item.priority = raw.priority as TodoPriority
        Object.assign(item, who)
        return item
      })
      return { op: 'add', items }
    }
    case 'check':
      if (!exact(args, ['ids', 'done']) || typeof args.done !== 'boolean') throw bad('check takes ids and done')
      return { op: 'check', ids: ids(args.ids), done: args.done }
    case 'remove':
      if (!exact(args, ['ids'])) throw bad('remove takes ids')
      return { op: 'remove', ids: ids(args.ids) }
    case 'edit': {
      if (!exact(args, ['items']) || !Array.isArray(args.items) || args.items.length === 0)
        throw bad('items must be a list of {id, text?, description?, priority?, assignee?, folder?, status?}')
      // The count rule is the service's sentence, as add's; this only bounds memory.
      if (args.items.length > 1000) throw bad('too many items')
      const items = args.items.map((raw) => {
        if (
          !record(raw) ||
          !exact(raw, ['id', 'text', 'description', 'priority', 'assignee', 'folder', 'status']) ||
          typeof raw.id !== 'string' ||
          raw.id.length === 0 ||
          raw.id.length > 128 ||
          (raw.text !== undefined && typeof raw.text !== 'string') ||
          (raw.description !== undefined && typeof raw.description !== 'string') ||
          (raw.text === undefined &&
            raw.description === undefined &&
            raw.priority === undefined &&
            raw.assignee === undefined &&
            raw.status === undefined)
        )
          throw bad('each item is {id, text?, description?, priority?, assignee?, folder?, status?} with at least one of them')
        if (raw.priority !== undefined && raw.priority !== null && !isTodoPriority(raw.priority)) throw bad(PRIORITY_BAD)
        if (raw.status === 'done') throw bad('mark a card done with check, not edit')
        if (raw.status !== undefined && !TODO_AGENT_STATUSES.includes(raw.status as TodoAgentStatus))
          throw bad(`status must be one of ${TODO_AGENT_STATUSES.join(', ')}`)
        const who = assigneeOf(raw)
        const item: TodoAgentEdit = { id: raw.id }
        if (typeof raw.text === 'string') item.text = normalizeTodoText(raw.text)
        if (typeof raw.description === 'string') item.description = cutBlock(raw.description, TODO_AGENT_DESC_MAX)
        if (raw.priority !== undefined) item.priority = raw.priority as TodoPriority | null
        Object.assign(item, who)
        if (raw.status !== undefined) item.status = raw.status as TodoAgentStatus
        return item
      })
      return { op: 'edit', items }
    }
    case 'ask_user': {
      if (!exact(args, ['questions', 'id']) || !Array.isArray(args.questions) || args.questions.length === 0 || !optionalId(args.id))
        throw bad('questions must be a list of {question, options}')
      // The count is the service's sentence too; past it nothing is cut, so a call never loses a question silently.
      if (args.questions.length > TODO_ASK_MAX) throw bad(`ask at most ${TODO_ASK_MAX} questions at a time`)
      const questions = args.questions.map((raw) => {
        if (
          !record(raw) ||
          !exact(raw, ['question', 'options']) ||
          typeof raw.question !== 'string' ||
          (raw.options !== undefined && (!Array.isArray(raw.options) || !raw.options.every((o) => typeof o === 'string')))
        )
          throw bad('each question is {question, options?}')
        const options = ((raw.options ?? []) as string[])
          .slice(0, TODO_OPTIONS_MAX)
          .map((o) => o.replace(/\s+/g, ' ').trim().slice(0, TODO_OPTION_MAX).trim())
        return { question: cutBlock(raw.question, TODO_QUESTION_MAX), options }
      })
      return { op: 'ask_user', questions, ...(typeof args.id === 'string' ? { id: args.id } : {}) }
    }
    case 'ready_for_review':
      if (!exact(args, ['summary', 'id']) || typeof args.summary !== 'string' || !optionalId(args.id))
        throw bad('ready_for_review takes a summary and an optional id')
      return {
        op: 'ready_for_review',
        summary: cutBlock(args.summary, TODO_REVIEW_MAX),
        ...(typeof args.id === 'string' ? { id: args.id } : {})
      }
    case 'comment':
      if (
        !exact(args, ['id', 'text']) ||
        typeof args.id !== 'string' ||
        args.id.length === 0 ||
        args.id.length > 128 ||
        typeof args.text !== 'string'
      )
        throw bad('comment takes id and text')
      return { op: 'comment', id: args.id, text: cutBlock(args.text, TODO_COMMENT_MAX) }
    case 'get_files':
      if (
        !exact(args, ['id', 'file_id']) ||
        typeof args.id !== 'string' ||
        args.id.length === 0 ||
        args.id.length > 128 ||
        !optionalId(args.file_id)
      )
        throw bad('get_files takes id and an optional file_id')
      return { op: 'get_files', id: args.id, ...(typeof args.file_id === 'string' ? { fileId: args.file_id } : {}) }
    case 'watch':
      if (!exact(args, WATCH_KEYS)) throw bad('watch takes name, prompt, time, and optional days, ends_in_days and then')
      return { op: 'watch', ...watchFields(args) }
    case 'edit_watch':
      if (!exact(args, ['id', ...WATCH_KEYS]) || typeof args.id !== 'string' || args.id.length === 0 || args.id.length > 128)
        throw bad('edit_watch takes id, name, prompt, time, and optional days, ends_in_days and then')
      return { op: 'edit_watch', id: args.id, ...watchFields(args) }
    case 'list_watches':
      if (!exact(args, [])) throw bad('list_watches takes no arguments')
      return { op: 'list_watches' }
    case 'stop_watch':
      if (!exact(args, ['id']) || typeof args.id !== 'string' || args.id.length === 0 || args.id.length > 128)
        throw bad('stop_watch takes an id')
      return { op: 'stop_watch', id: args.id }
    default:
      throw bad('unknown tool')
  }
}

/** An item's assignee and folder: a trimmed handle (or null), and a folder only beside an assignee. */
function assigneeOf(raw: Record<string, unknown>): { assignee?: string | null; folder?: string } {
  const out: { assignee?: string | null; folder?: string } = {}
  if (raw.assignee !== undefined) {
    if (raw.assignee === null) out.assignee = null
    else if (
      typeof raw.assignee === 'string' &&
      raw.assignee.trim() !== '' &&
      raw.assignee.length <= 200 &&
      !/\s/.test(raw.assignee.trim())
    )
      out.assignee = raw.assignee.trim()
    else throw bad('assignee must be an agent handle, user, or null')
  }
  if (raw.folder !== undefined) {
    if (typeof raw.folder !== 'string' || raw.folder.trim() === '' || raw.folder.length > FOLDER_MAX || /[\u0000-\u001f]/.test(raw.folder))
      throw bad('folder must be a path')
    if (typeof out.assignee !== 'string') throw bad('folder goes with an assignee')
    out.folder = raw.folder.trim()
  }
  return out
}

const WATCH_KEYS = ['name', 'prompt', 'time', 'days', 'ends_in_days', 'then']

/** A watch's definition, shared by watch and edit_watch: trimmed text, limits, strict keys in each then step. */
function watchFields(args: Record<string, unknown>): WatchFields {
  if (typeof args.name !== 'string' || typeof args.prompt !== 'string' || typeof args.time !== 'string')
    throw bad('name, prompt and time must be text')
  const name = args.name.replace(/\s+/g, ' ').trim(),
    prompt = args.prompt.trim()
  if (name.length === 0 || name.length > WATCH_NAME_MAX) throw bad(`name must be 1 to ${WATCH_NAME_MAX} characters`)
  if (prompt.length === 0 || prompt.length > WATCH_PROMPT_MAX) throw bad(`prompt must be 1 to ${WATCH_PROMPT_MAX} characters`)
  if (!isTime(args.time)) throw bad('time must be HH:MM, for example 09:30')
  const call: WatchFields = { name, prompt, time: args.time }
  if (args.days !== undefined) {
    const days = args.days
    if (
      !Array.isArray(days) ||
      days.length === 0 ||
      days.length > 7 ||
      !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ||
      new Set(days).size !== days.length
    )
      throw bad('days must be 1 to 7 different weekdays, 0 (Sunday) to 6')
    call.days = days as number[]
  }
  if (args.ends_in_days !== undefined) {
    const n = args.ends_in_days
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > WATCH_DAYS_MAX)
      throw bad(`ends_in_days must be 1 to ${WATCH_DAYS_MAX}`)
    call.endsInDays = n
  }
  if (args.then !== undefined) {
    if (!Array.isArray(args.then) || args.then.length === 0 || args.then.length > WATCH_THEN_MAX)
      throw bad(`then must be 1 to ${WATCH_THEN_MAX} steps`)
    call.then = args.then.map(thenStep)
  }
  return call
}

function thenStep(raw: unknown): WatchThen {
  if (!record(raw)) throw bad('each then step must be an object')
  if (raw.kind === 'agent') {
    if (!exact(raw, ['kind', 'agent', 'prompt']) || typeof raw.agent !== 'string' || typeof raw.prompt !== 'string')
      throw bad('an agent step takes kind, agent and prompt')
    const agent = raw.agent.trim(),
      prompt = raw.prompt.trim()
    if (agent.length === 0 || agent.length > 100) throw bad('agent must be 1 to 100 characters')
    if (prompt.length === 0 || prompt.length > WATCH_PROMPT_MAX) throw bad(`a step's prompt must be 1 to ${WATCH_PROMPT_MAX} characters`)
    return { kind: 'agent', agent, prompt }
  }
  if (raw.kind === 'notify') {
    if (!exact(raw, ['kind', 'title', 'body']) || typeof raw.title !== 'string' || (raw.body !== undefined && typeof raw.body !== 'string'))
      throw bad('a notify step takes kind, title and an optional body')
    const title = raw.title.replace(/\s+/g, ' ').trim(),
      body = typeof raw.body === 'string' ? raw.body.trim() : ''
    if (title.length === 0 || title.length > WATCH_NOTIFY_TITLE_MAX) throw bad(`title must be 1 to ${WATCH_NOTIFY_TITLE_MAX} characters`)
    if (body.length > WATCH_NOTIFY_BODY_MAX) throw bad(`body must be at most ${WATCH_NOTIFY_BODY_MAX} characters`)
    return { kind: 'notify', title, ...(body ? { body } : {}) }
  }
  throw bad('a then step kind must be agent or notify')
}

/** The tool arguments of an already-built call (its `op` is the tool name). */
export function parseTodoWire(call: unknown): TodoCall {
  if (!record(call) || typeof call.op !== 'string') throw bad('missing op')
  const { op, ...args } = call
  // The bridge sends the parsed call, whose `endsInDays` is `ends_in_days` and `fileId` is `file_id`.
  if ((op === 'watch' || op === 'edit_watch') && 'endsInDays' in args) {
    args.ends_in_days = args.endsInDays
    delete args.endsInDays
  }
  if (op === 'get_files' && 'fileId' in args) {
    args.file_id = args.fileId
    delete args.fileId
  }
  return parseTodoCall(op, args)
}
