import { join } from 'node:path'
import { RatingService } from '../core/ratings/ratingService'
import { RatingStore } from '../core/ratings/ratingStore'
import type { ChatStore } from '../core/store/chatStore'
import type { WiringContext } from './context'

/** Reply ratings (docs/architecture/ratings.md): thumbs up/down on assistant replies, stored in ratings.json. */
export function wireRatings(ctx: Pick<WiringContext, 'dataDir' | 'broadcast'>, needs: { chats: ChatStore }) {
  const ratingStore = new RatingStore(join(ctx.dataDir, 'ratings.json'))
  // Only the chat id: a note never rides an event.
  const ratingsChanged = (chatId: string): void => ctx.broadcast({ event: 'ratings:changed', payload: { chatId } })
  const ratingService = new RatingService({ store: ratingStore, chats: needs.chats, changed: ratingsChanged, now: () => Date.now() })
  return { ratingStore, ratingService }
}
