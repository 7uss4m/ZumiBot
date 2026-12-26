import type { ChatItem, ChatMeta } from './types'
import { fold, plainText } from './search'
import { cardAskText } from './todos'
import { withoutBoard } from './whiteboard'
import { sentByWorkflow } from './workflowPrompt'

// The chat outline (docs/architecture/outline.md): the user's own messages in a chat, as short rows. The server builds them
// for the whole chat and the page for the items it holds, so both go through this one function.

type UserItem = Extract<ChatItem, { type: 'user' }>
/** What a chat's rows depend on besides its items. */
export type OutlineChat = Pick<ChatMeta, 'agentName' | 'workflow' | 'workflowTest'>

export interface OutlineRow {
  id: string
  /** The message's index in the whole chat (the branch on screen). */
  at: number
  ts: number
  /** The message's first line without Markdown, or its files' names; never empty. */
  text: string
  /** The card a card comment was written on. */
  card?: string
}

/** How many code points of a message a row carries, the ellipsis included. */
export const OUTLINE_TEXT_MAX = 160
export const OUTLINE_QUERY_MAX = 200
// A pasted log may hold megabytes, and a row needs only its first line.
const READ_MAX = 4000

/** Only what the user wrote: typed, a command, /later, sent into a running reply, or a card comment. */
const mine = (item: UserItem, chat: OutlineChat, first: boolean): boolean =>
  item.run === undefined &&
  item.auto === undefined &&
  item.from === undefined &&
  item.guest === undefined &&
  item.by === undefined &&
  !sentByWorkflow(item, chat, first)

const firstLine = (text: string): string =>
  text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .find((l) => l !== '') ?? ''

function cut(text: string): string {
  const chars = [...text]
  if (chars.length <= OUTLINE_TEXT_MAX) return text
  // A joiner left at the end would tie the last emoji to the ellipsis.
  return `${chars
    .slice(0, OUTLINE_TEXT_MAX - 1)
    .join('')
    .replace(/[\s\u200d]+$/, '')}…`
}

/** What a message holds besides its text: the picked elements' names and the files', a pick's own crop left out. */
function extras(item: UserItem): string {
  const picks = item.picks ?? []
  const crops = new Set(picks.map((p) => p.attachmentId))
  return [...picks.map((p) => p.label), ...(item.attachments ?? []).filter((a) => !crops.has(a.id)).map((a) => a.name)].join(', ')
}

function rowText(item: UserItem, agent: string): string {
  const typed = (item.cardAsk ? cardAskText(item.text, agent) : withoutBoard(item.text)).trimStart().slice(0, READ_MAX)
  // A command reads as typed: `__init__` in its arguments is no emphasis.
  const line = (item.command ? '' : firstLine(plainText(typed))) || firstLine(typed) || firstLine(extras(item))
  return cut(line) || 'Message'
}

/**
 * The chat's rows, oldest first. `start`: how many of the chat's items come before `items`. `query`: only the messages whose
 * full text, files or card hold every word of it.
 */
export function outlineRows(
  items: readonly ChatItem[],
  chat: OutlineChat,
  { start = 0, query = '' }: { start?: number; query?: string } = {}
): OutlineRow[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  const rows: OutlineRow[] = []
  let first = start === 0
  items.forEach((item, i) => {
    if (item.type !== 'user') return
    const own = mine(item, chat, first)
    if (item.from === undefined) first = false
    if (!own) return
    if (words.length > 0) {
      const all = fold(`${item.text}\n${extras(item)}\n${item.cardAsk?.title ?? ''}`)
      if (!words.every((w) => all.includes(w))) return
    }
    rows.push({
      id: item.id,
      at: start + i,
      ts: item.ts,
      text: rowText(item, chat.agentName),
      ...(item.cardAsk ? { card: item.cardAsk.title } : {})
    })
  })
  return rows
}
