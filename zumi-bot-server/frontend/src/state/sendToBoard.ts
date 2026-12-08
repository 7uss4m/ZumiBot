import { TODO_DESC_MAX, TODO_TEXT_MAX, type TodoPriority } from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta, TodoCreateInput } from '@zumibot/shared/types'
import { givableAgents, giveFolder } from './todoCard'

/** Soft cap for auto-derived titles so long paragraphs read cleanly as card titles while full text stays in notes. */
export const TITLE_SOFT_MAX = 120

/** Default Night Shift priority when queuing a message without explicitly picking a priority level. */
export const NIGHT_SHIFT_DEFAULT_PRIORITY: TodoPriority = 'medium'

export interface SendToBoardSource {
  chatId: string
  itemId: string
  messageText: string
  /** Non-empty when triggered from a text highlight; takes precedence over `messageText`. */
  selectedText?: string
  /** Agent who authored the message (in a room or single chat), else null for a user message. */
  itemAgent?: string | null
}

export interface SendToBoardDraft {
  title: string
  notes: string
  /** 'user', an agent's name, or null for unassigned. */
  assignee: string | null
  folder: string
  priority: TodoPriority | null
}

/** Strips common leading markdown markers (headings, bullets, numbered lists, checkboxes, quotes) from a title line. */
function stripMarkdownPrefix(line: string): string {
  return line
    .replace(/^(?:>\s*)+/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .trim()
}

/** Cuts a single-line string cleanly at `max` code points, preferring a word boundary past half length. */
function cutTitle(text: string, max: number): string {
  const chars = [...text]
  if (chars.length <= max) return text
  const slice = chars.slice(0, max - 1).join('')
  const space = slice.lastIndexOf(' ')
  const cut = space >= Math.floor(max / 2) ? slice.slice(0, space) : slice
  return `${cut.trimEnd()}…`
}

/** Derives a concise card title from the first non-empty line of a message or highlighted snippet. */
export function deriveCardTitle(source: string): string {
  const first = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => stripMarkdownPrefix(l.trim()))
    .find((l) => l !== '')
  if (!first) return ''
  const collapsed = first.replace(/\s+/g, ' ').trim()
  return cutTitle(collapsed, Math.min(TITLE_SOFT_MAX, TODO_TEXT_MAX))
}

/**
 * Derives initial card notes from the message or highlighted snippet.
 * Returns empty when the entire text already fits cleanly in the title so short messages are not duplicated.
 */
export function deriveCardNotes(messageText: string, selectedText?: string): string {
  const raw = (selectedText !== undefined && selectedText.trim() !== '' ? selectedText : messageText).replace(/\r\n?/g, '\n').trim()
  if (raw === '') return ''
  const title = deriveCardTitle(raw)
  const singleLine = !raw.includes('\n')
  if (singleLine && stripMarkdownPrefix(raw).replace(/\s+/g, ' ').trim() === title) return ''
  return raw.length > TODO_DESC_MAX ? raw.slice(0, TODO_DESC_MAX) : raw
}

/** Picks the best default givable agent for a card created from a message in `chat`. */
export function defaultAssignee(
  chat: Pick<ChatMeta, 'agentName' | 'group'>,
  itemAgent: string | null | undefined,
  agents: readonly AgentSummary[]
): string | null {
  const allowed = new Set(givableAgents(agents).map((a) => a.name))
  if (itemAgent && allowed.has(itemAgent)) return itemAgent
  if (!chat.group && chat.agentName && allowed.has(chat.agentName)) return chat.agentName
  return null
}

/** Computes initial form values for the Send to Board / Night Shift popover. */
export function prefillSendToBoard(opts: {
  source: SendToBoardSource
  chat: Pick<ChatMeta, 'cwd' | 'worktree' | 'agentName' | 'group'>
  agents: readonly AgentSummary[]
  defaultFolder?: string | null
}): SendToBoardDraft {
  const { source, chat, agents, defaultFolder } = opts
  const text = source.selectedText && source.selectedText.trim() !== '' ? source.selectedText : source.messageText
  const assignee = defaultAssignee(chat, source.itemAgent, agents)
  const folder = giveFolder(chat) ?? defaultFolder ?? ''
  return {
    title: deriveCardTitle(text),
    notes: deriveCardNotes(source.messageText, source.selectedText),
    assignee,
    folder,
    priority: null
  }
}

/** Night Shift requires a givable agent assignee and a folder. */
export function canQueueNightShift(assignee: string | null, folder: string): boolean {
  return assignee !== null && assignee !== 'user' && folder.trim() !== ''
}

/** True when a created card satisfies Night Shift's pickup rules (New + priority + agent + folder). */
export function isQueuedForNightShift(input: Pick<TodoCreateInput, 'assignee' | 'folder' | 'priority'>): boolean {
  return Boolean(input.priority) && canQueueNightShift(input.assignee ?? null, input.folder ?? '')
}

/** Confirmation toast label reflecting both whether the card is queued and whether Night Shift is enabled. */
export function createdToastMessage(queued: boolean, nightShiftOn: boolean | null): string {
  if (!queued) return 'Added to board'
  if (nightShiftOn === false) return 'Queued · Night Shift is off'
  return 'Queued for Night Shift'
}

/** Builds the `todos:create` RPC payload from the popover draft and chosen action. */
export function buildCreateInput(
  draft: SendToBoardDraft,
  mode: 'board' | 'nightShift',
  target: { chatId: string; itemId: string }
): TodoCreateInput {
  const isAgent = draft.assignee !== null && draft.assignee !== 'user'
  const notes = draft.notes.trim()
  const priority = mode === 'nightShift' ? (draft.priority ?? NIGHT_SHIFT_DEFAULT_PRIORITY) : draft.priority
  return {
    text: draft.title.trim(),
    ...(notes !== '' ? { description: notes } : {}),
    chatId: target.chatId,
    itemId: target.itemId,
    assignee: draft.assignee,
    folder: isAgent ? draft.folder.trim() : null,
    priority
  }
}
