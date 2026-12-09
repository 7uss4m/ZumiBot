import { isRating, noteProblem, RATING_NOTE_MAX, type Rating } from '@zumibot/shared/ratings'
import { str, strMax } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type RatingsHandlerDeps = Pick<HandlerDeps, 'ratings'>

const replyId = (v: unknown): string => {
  const id = strMax(v, 'itemId', 200)
  if (id.length === 0) throw new TypeError('itemId must be 1 to 200 characters')
  return id
}

const ratingArg = (v: unknown): Rating | null => {
  if (v === null || v === undefined) return null
  if (!isRating(v)) throw new TypeError("rating must be 'up', 'down' or null")
  return v
}

const noteArg = (v: unknown): string | null => {
  if (v === null || v === undefined) return null
  const s = strMax(v, 'note', RATING_NOTE_MAX * 4)
  if (noteProblem(s) !== null) throw new TypeError(`note must be at most ${RATING_NOTE_MAX} characters`)
  return s
}

export function createRatingsHandlers(d: RatingsHandlerDeps): AreaHandlers {
  return {
    'ratings:list': (chatId) => d.ratings.list(str(chatId, 'chatId')),
    'ratings:set': (chatId, itemId, rating, note) => d.ratings.set(str(chatId, 'chatId'), replyId(itemId), ratingArg(rating), noteArg(note))
  }
}
