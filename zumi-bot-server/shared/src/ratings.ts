export const RATINGS = ['up', 'down'] as const
export type Rating = (typeof RATINGS)[number]

/** Characters (code points), after trim. */
export const RATING_NOTE_MAX = 500
/** Stored reply excerpt, head. */
export const RATING_REPLY_MAX = 4000
/** Stored prompt excerpt, head. */
export const RATING_PROMPT_MAX = 2000
/** Live records kept, newest updatedAt first. */
export const RATINGS_KEPT = 5000
export const RATING_TOMBSTONE_MS = 90 * 86_400_000

/** One rating of one assistant reply item; Proving Ground reads these later. */
export interface ReplyRating {
  /** Permanent privacy mark, retained after the chat is deleted. */
  private?: true
  chatId: string
  itemId: string
  /** File name of the agent that wrote the reply. */
  agent: string
  /** null = cleared: a tombstone, so sync does not bring it back. */
  rating: Rating | null
  /** Trimmed, non-empty; absent = none. */
  note?: string
  /** The reply text when rated, cut at RATING_REPLY_MAX; '' on a tombstone. */
  reply: string
  /** The nearest earlier user message, cut at RATING_PROMPT_MAX; absent on a tombstone or when none. */
  prompt?: string
  createdAt: number
  /** Bumped by every change: sync's per-record winner. */
  updatedAt: number
  /** When the user last set or cleared it. A rename moves updatedAt but not this, so Coach never reads a moved rating twice. */
  ratedAt?: number
}

/** Coach's freshness clock: older records have no ratedAt. */
export const ratedTime = (r: ReplyRating): number => r.ratedAt ?? r.updatedAt

export interface RatingsFile {
  v: 1
  ratings: ReplyRating[]
}

/** What a tab sees: no excerpts. */
export interface ChatRating {
  itemId: string
  agent: string
  rating: Rating
  note: string | null
  updatedAt: number
}

export const emptyRatingsFile = (): RatingsFile => ({ v: 1, ratings: [] })

export const ratingKey = (chatId: string, itemId: string): string => `${chatId}\n${itemId}`

export const isRating = (v: unknown): v is Rating => v === 'up' || v === 'down'

/** Head of `text` by code points, with '…' when cut. */
export function cutChars(text: string, max: number): string {
  const chars = [...text]
  return chars.length > max ? chars.slice(0, max).join('') + '…' : text
}

const NOTE_LENGTH_ERROR = `A note is at most ${RATING_NOTE_MAX} characters.`

/** null when fine, else 'A note is at most 500 characters.' (checked on the trimmed text, counted in code points). */
export function noteProblem(note: string): string | null {
  return [...note.trim()].length > RATING_NOTE_MAX ? NOTE_LENGTH_ERROR : null
}

/** Tab view of a record; null for a tombstone. */
export function chatRatingOf(r: ReplyRating): ChatRating | null {
  if (r.rating === null) return null
  return { itemId: r.itemId, agent: r.agent, rating: r.rating, note: r.note ?? null, updatedAt: r.updatedAt }
}

/** Drops tombstones whose updatedAt is older than RATING_TOMBSTONE_MS; keeps the newest RATINGS_KEPT live records (by updatedAt); keeps file order. */
export function pruneRatings(f: RatingsFile, now: number): RatingsFile {
  const alive = f.ratings.filter((r) => r.rating !== null || now - r.updatedAt <= RATING_TOMBSTONE_MS)
  const live = alive.filter((r) => r.rating !== null)
  if (live.length <= RATINGS_KEPT) return { v: 1, ratings: alive }
  const keep = new Set(live.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RATINGS_KEPT))
  return { v: 1, ratings: alive.filter((r) => r.rating === null || keep.has(r)) }
}
