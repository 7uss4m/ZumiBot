import { isPrivateChat } from '@zumibot/shared/privateChat'
import {
  chatRatingOf,
  cutChars,
  RATING_PROMPT_MAX,
  RATING_REPLY_MAX,
  type ChatRating,
  type Rating,
  type ReplyRating
} from '@zumibot/shared/ratings'
import type { ChatItem } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'
import type { RatingStore } from './ratingStore'

export interface RatingServiceDeps {
  store: Pick<RatingStore, 'read' | 'mutate'>
  chats: Pick<ChatStore, 'get' | 'loadItems'>
  changed(chatId: string): void
  now(): number
}

/** Its message reaches the client as is. */
export class RatingError extends Error {}

const nearestPrompt = (items: ChatItem[], beforeIdx: number): string | undefined => {
  for (let i = beforeIdx - 1; i >= 0; i--) {
    const it = items[i]
    if (it.type === 'user') return it.text === '' ? undefined : cutChars(it.text, RATING_PROMPT_MAX)
  }
  return undefined
}

export class RatingService {
  constructor(private readonly d: RatingServiceDeps) {}

  /** Live records of the chat, oldest updatedAt first. */
  async list(chatId: string): Promise<ChatRating[]> {
    try {
      const file = await this.d.store.read()
      const out: ChatRating[] = []
      for (const r of file.ratings) {
        if (r.chatId !== chatId) continue
        const view = chatRatingOf(r)
        if (view) out.push(view)
      }
      return out.sort((a, b) => a.updatedAt - b.updatedAt)
    } catch (err) {
      throw this.wrap(err, 'reading')
    }
  }

  async set(chatId: string, itemId: string, rating: Rating | null, note: string | null): Promise<ChatRating | null> {
    try {
      const meta = await this.d.chats.get(chatId)
      if (!meta) throw new RatingError('That chat is gone.')
      if (meta.asked) throw new RatingError('This chat cannot be rated.')

      if (rating === null) {
        let wrote = false
        await this.d.store.mutate((f) => {
          const pos = f.ratings.findIndex((r) => r.chatId === chatId && r.itemId === itemId)
          if (pos < 0 || f.ratings[pos].rating === null) return null
          const existing = f.ratings[pos]
          const tomb: ReplyRating = {
            chatId,
            itemId,
            agent: existing.agent,
            ...(existing.private || isPrivateChat(meta) ? { private: true as const } : {}),
            rating: null,
            reply: '',
            createdAt: existing.createdAt,
            updatedAt: this.d.now(),
            ratedAt: this.d.now()
          }
          wrote = true
          f.ratings[pos] = tomb
          return f
        })
        if (wrote) this.d.changed(chatId)
        return null
      }

      const items = await this.d.chats.loadItems(chatId)
      const idx = items.findIndex((i) => i.id === itemId)
      const item = idx >= 0 ? items[idx] : undefined
      if (!item || item.type !== 'assistant' || item.text.trim() === '') {
        throw new RatingError('That reply is gone.')
      }
      if (item.turn !== undefined) throw new RatingError('Wait for the reply to finish.')

      const agent = item.agent ?? meta.agentName
      if (agent === '') throw new RatingError('That reply is gone.')

      const prompt = nearestPrompt(items, idx)
      const noteText = note?.trim() || undefined
      const reply = cutChars(item.text, RATING_REPLY_MAX)

      let wrote = false
      let saved: ReplyRating | null = null
      await this.d.store.mutate((f) => {
        const pos = f.ratings.findIndex((r) => r.chatId === chatId && r.itemId === itemId)
        const existing = pos >= 0 ? f.ratings[pos] : undefined
        const existingLive = existing && existing.rating !== null ? existing : undefined
        if (
          existingLive &&
          existingLive.rating === rating &&
          existingLive.note === noteText &&
          (!isPrivateChat(meta) || existingLive.private)
        ) {
          saved = existingLive
          return null
        }
        const now = this.d.now()
        const record: ReplyRating = {
          chatId,
          itemId,
          agent,
          ...(existing?.private || isPrivateChat(meta) ? { private: true as const } : {}),
          rating,
          ...(noteText ? { note: noteText } : {}),
          reply,
          ...(prompt ? { prompt } : {}),
          createdAt: existingLive?.createdAt ?? now,
          updatedAt: now,
          ratedAt: now
        }
        wrote = true
        saved = record
        if (pos >= 0) f.ratings[pos] = record
        else f.ratings.push(record)
        return f
      })

      if (wrote) this.d.changed(chatId)
      return saved ? chatRatingOf(saved) : null
    } catch (err) {
      if (err instanceof RatingError) throw err
      throw this.wrap(err, 'saving')
    }
  }

  private wrap(err: unknown, op: 'reading' | 'saving'): RatingError {
    // An fs error names a path: log only its code and send a fixed sentence to the client.
    const code = (err as NodeJS.ErrnoException | null)?.code
    console.error(`${op} a rating failed:`, code ?? 'error')
    return new RatingError(op === 'reading' ? 'Could not load the ratings.' : 'Could not save the rating.')
  }
}
