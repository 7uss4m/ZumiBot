import { cutChars, noteProblem, type ChatRating, type Rating } from '@zumibot/shared/ratings'
import type { ChatItem } from '@zumibot/shared/types'

export type RateStep = { kind: 'set'; rating: Rating } | { kind: 'clear' }

export const RATING_EMOJI: Record<Rating, string> = { up: '👍', down: '👎' }

/** Clicking the active thumb clears; the other one sets it (the note popover opens, empty: a note for 👍 rarely fits 👎). */
export function rateClick(current: Rating | null, clicked: Rating): RateStep {
  return current === clicked ? { kind: 'clear' } : { kind: 'set', rating: clicked }
}

/** The note to send: trimmed, '' -> null; problem from noteProblem. */
export function noteToSend(draft: string): { note: string | null; problem: string | null } {
  const problem = noteProblem(draft)
  const trimmed = draft.trim()
  return { note: trimmed === '' ? null : trimmed, problem }
}

export function notePlaceholder(r: Rating): string {
  return r === 'up' ? 'What was good? (optional)' : 'What went wrong? (optional)'
}

/** Chip text: the emoji, then the note's first line cut at 60 characters with '…'. */
export function ratingChipText(r: ChatRating): string {
  const emoji = RATING_EMOJI[r.rating]
  if (!r.note) return emoji
  const firstLine = r.note.split(/\r?\n/, 1)[0].trim()
  return firstLine === '' ? emoji : `${emoji} ${cutChars(firstLine, 60)}`
}

export function ratingsByItem(list: readonly ChatRating[]): ReadonlyMap<string, ChatRating> {
  return new Map(list.map((r) => [r.itemId, r]))
}

/** The list with this item's rating replaced (null removes it). */
export function withRating(list: readonly ChatRating[], itemId: string, next: ChatRating | null): ChatRating[] {
  const rest = list.filter((r) => r.itemId !== itemId)
  return next === null ? rest : [...rest, next]
}

/** A finished assistant reply with text: the only kind that gets thumbs. */
export function rateable(item: ChatItem): boolean {
  return item.type === 'assistant' && item.turn === undefined && item.text.trim() !== ''
}
