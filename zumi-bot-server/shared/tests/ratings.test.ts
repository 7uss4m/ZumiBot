import { describe, expect, it } from 'vitest'
import {
  chatRatingOf,
  cutChars,
  emptyRatingsFile,
  isRating,
  noteProblem,
  pruneRatings,
  RATING_NOTE_MAX,
  RATING_TOMBSTONE_MS,
  ratingKey,
  RATINGS_KEPT,
  type ReplyRating
} from '../src/ratings'

const rec = (over: Partial<ReplyRating> = {}): ReplyRating => ({
  chatId: 'c1',
  itemId: 'i1',
  agent: 'writer',
  rating: 'down',
  reply: 'hi',
  createdAt: 1000,
  updatedAt: 1000,
  ...over
})

describe('ratings shared helpers', () => {
  it('cutChars counts an emoji as one character and appends ellipsis only when cut', () => {
    expect(cutChars('👍👎👍', 3)).toBe('👍👎👍')
    expect(cutChars('👍👎👍', 2)).toBe('👍👎…')
    expect(cutChars('abc', 5)).toBe('abc')
  })

  it('noteProblem allows 500 characters, refuses 501, and ignores surrounding whitespace', () => {
    expect(noteProblem('a'.repeat(RATING_NOTE_MAX))).toBeNull()
    expect(noteProblem('👍'.repeat(RATING_NOTE_MAX))).toBeNull()
    expect(noteProblem(`   ${'a'.repeat(RATING_NOTE_MAX)}   `)).toBeNull()
    expect(noteProblem('a'.repeat(RATING_NOTE_MAX + 1))).toBe('A note is at most 500 characters.')
    expect(noteProblem('👍'.repeat(RATING_NOTE_MAX + 1))).toBe('A note is at most 500 characters.')
  })

  it('chatRatingOf returns null for tombstones and maps missing note to null', () => {
    expect(chatRatingOf(rec({ rating: null, reply: '' }))).toBeNull()
    expect(chatRatingOf(rec({ note: undefined }))).toEqual({
      itemId: 'i1',
      agent: 'writer',
      rating: 'down',
      note: null,
      updatedAt: 1000
    })
    expect(chatRatingOf(rec({ rating: 'up', note: 'clear' }))).toEqual({
      itemId: 'i1',
      agent: 'writer',
      rating: 'up',
      note: 'clear',
      updatedAt: 1000
    })
  })

  it('isRating, ratingKey, emptyRatingsFile work as expected', () => {
    expect(isRating('up')).toBe(true)
    expect(isRating('down')).toBe(true)
    expect(isRating('meh')).toBe(false)
    expect(isRating(null)).toBe(false)
    expect(ratingKey('c1', 'i1')).toBe('c1\ni1')
    expect(emptyRatingsFile()).toEqual({ v: 1, ratings: [] })
  })

  it('pruneRatings drops old tombstones and keeps recent ones', () => {
    const now = 1_000_000_000_000
    const oldTomb = rec({ itemId: 'old', rating: null, reply: '', updatedAt: now - RATING_TOMBSTONE_MS - 1 })
    const recentTomb = rec({ itemId: 'recent', rating: null, reply: '', updatedAt: now - RATING_TOMBSTONE_MS })
    const live = rec({ itemId: 'live', updatedAt: 1 })
    const out = pruneRatings({ v: 1, ratings: [oldTomb, recentTomb, live] }, now)
    expect(out.ratings.map((r) => r.itemId)).toEqual(['recent', 'live'])
  })

  it('pruneRatings drops the oldest live records past RATINGS_KEPT without counting tombstones, keeping file order', () => {
    const now = 10_000_000
    const ratings: ReplyRating[] = []
    // Add a recent tombstone first and last to verify tombstones are not counted toward cap and order is kept
    ratings.push(rec({ itemId: 't0', rating: null, reply: '', updatedAt: now - 10 }))
    // Add RATINGS_KEPT + 3 live records with known timestamps; make the oldest ones sit in the middle
    for (let i = 0; i < RATINGS_KEPT + 3; i++) {
      const updatedAt = i === 10 || i === 20 || i === 30 ? i : 1000 + i
      ratings.push(rec({ itemId: `i${i}`, updatedAt }))
    }
    ratings.push(rec({ itemId: 't1', rating: null, reply: '', updatedAt: now - 5 }))

    const out = pruneRatings({ v: 1, ratings }, now)
    const ids = out.ratings.map((r) => r.itemId)
    expect(ids).toHaveLength(RATINGS_KEPT + 2)
    expect(ids[0]).toBe('t0')
    expect(ids[ids.length - 1]).toBe('t1')
    expect(ids).not.toContain('i10')
    expect(ids).not.toContain('i20')
    expect(ids).not.toContain('i30')
    expect(ids).toContain('i0')
    expect(ids).toContain(`i${RATINGS_KEPT + 2}`)
  })
})
