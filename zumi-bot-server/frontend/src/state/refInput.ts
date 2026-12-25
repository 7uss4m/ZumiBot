// Pure helpers for the `#` picker of the composer: a chat or a board card whose snapshot rides along as a .md file.
import { isPrivateChat } from '@zumibot/shared/privateChat'
import { isArchived } from '@zumibot/shared/archive'
import { displayName } from '@zumibot/shared/frontmatter'
import { REF_QUERY_MAX, type RefTarget } from '@zumibot/shared/refs'
import type { TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta } from '@zumibot/shared/types'

export interface RefQuery {
  start: number // index of the '#'
  query: string
}

// After the start or whitespace; the first character is never a digit (`#123` is an issue number, not a search), `#` or whitespace.
const REF_QUERY = new RegExp(`(?:^|\\s)#([^\\s\\d#][^\\n#]{0,${REF_QUERY_MAX - 1}})?$`)

/** The `#text` being typed right before the caret (`before` is the text up to it), or null. */
export function refQuery(before: string): RefQuery | null {
  const m = REF_QUERY.exec(before)
  return m ? { start: m.index + m[0].indexOf('#'), query: m[1] ?? '' } : null
}

export type RefOption = { kind: 'chat'; chat: ChatMeta } | { kind: 'card'; card: TodoItem }

export interface RefSource {
  chats: readonly ChatMeta[]
  cards: readonly TodoItem[]
  current: string | null // the open chat: it cannot reference itself
}

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '')

// Every query word starts a word of the haystack, so word order does not matter.
const matches = (q: string[], hay: string[]): boolean => q.every((w) => hay.some((h) => h.startsWith(w)))

const EMPTY_MAX = 5
const QUERY_MAX = 8

/** Chats (newest first, no archived or current one), then cards (open before done, newest first), each capped. */
export function refOptions(query: string, src: RefSource): RefOption[] {
  const q = words(query)
  const max = q.length === 0 ? EMPTY_MAX : QUERY_MAX
  const chats = src.chats
    // Never a website visitor's chat (`embed`): its words are not the owner's to hand to an agent. Nor a private one: they would leave its local model.
    .filter((c) => c.id !== src.current && !isArchived(c) && !c.embed && !isPrivateChat(c))
    .filter((c) => matches(q, words(c.agentName === '' ? c.title : `${c.title} ${displayName(c.agentName)}`)))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max)
  const cards = src.cards
    .filter((t) => t.removed === null && matches(q, words(t.text)))
    .sort((a, b) => Number(a.done !== null) - Number(b.done !== null) || b.updatedAt - a.updatedAt)
    .slice(0, max)
  return [...chats.map((chat) => ({ kind: 'chat' as const, chat })), ...cards.map((card) => ({ kind: 'card' as const, card }))]
}

export const refOf = (o: RefOption): RefTarget => (o.kind === 'chat' ? { kind: 'chat', id: o.chat.id } : { kind: 'card', id: o.card.id })

export const refTitle = (o: RefOption): string => (o.kind === 'chat' ? o.chat.title : o.card.text)
