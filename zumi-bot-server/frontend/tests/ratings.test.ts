import { describe, expect, it } from 'vitest'
import { RATING_NOTE_MAX, type ChatRating } from '@zumibot/shared/ratings'
import type { ChatItem } from '@zumibot/shared/types'
import {
  notePlaceholder,
  noteToSend,
  RATING_EMOJI,
  rateable,
  rateClick,
  ratingChipText,
  ratingsByItem,
  withRating
} from '../src/state/ratings'

const cr = (over: Partial<ChatRating> = {}): ChatRating => ({
  itemId: 'i1',
  agent: 'writer',
  rating: 'down',
  note: null,
  updatedAt: 100,
  ...over
})

describe('state/ratings', () => {
  it('rateClick toggles active thumb off and sets inactive thumb', () => {
    expect(rateClick(null, 'up')).toEqual({ kind: 'set', rating: 'up' })
    expect(rateClick('up', 'up')).toEqual({ kind: 'clear' })
    expect(rateClick('up', 'down')).toEqual({ kind: 'set', rating: 'down' })
    expect(rateClick('down', 'down')).toEqual({ kind: 'clear' })
    expect(rateClick('down', 'up')).toEqual({ kind: 'set', rating: 'up' })
  })

  it('noteToSend trims whitespace to null and reports notes over 500 characters', () => {
    expect(noteToSend('   \n\t  ')).toEqual({ note: null, problem: null })
    expect(noteToSend('  concise  ')).toEqual({ note: 'concise', problem: null })
    const long = 'a'.repeat(RATING_NOTE_MAX + 1)
    expect(noteToSend(long)).toEqual({ note: long, problem: 'A note is at most 500 characters.' })
  })

  it('notePlaceholder and RATING_EMOJI match rating', () => {
    expect(RATING_EMOJI).toEqual({ up: '👍', down: '👎' })
    expect(notePlaceholder('up')).toBe('What was good? (optional)')
    expect(notePlaceholder('down')).toBe('What went wrong? (optional)')
  })

  it('ratingChipText handles missing note, multi-line notes, and 60-char cut', () => {
    expect(ratingChipText(cr({ rating: 'up', note: null }))).toBe('👍')
    expect(ratingChipText(cr({ rating: 'down', note: 'first line\nsecond line' }))).toBe('👎 first line')
    const long = 'x'.repeat(65)
    expect(ratingChipText(cr({ rating: 'down', note: long }))).toBe(`👎 ${'x'.repeat(60)}…`)
  })

  it('ratingsByItem and withRating add, replace and remove', () => {
    const a = cr({ itemId: 'a', rating: 'up' })
    const b = cr({ itemId: 'b', rating: 'down' })
    const a2 = cr({ itemId: 'a', rating: 'down', note: 'changed', updatedAt: 200 })

    const added = withRating([a], 'b', b)
    expect(added).toEqual([a, b])
    expect(ratingsByItem(added).get('b')).toEqual(b)

    const replaced = withRating(added, 'a', a2)
    expect(replaced).toEqual([b, a2])

    const removed = withRating(replaced, 'a', null)
    expect(removed).toEqual([b])
  })

  it('rateable accepts only finished non-blank assistant items', () => {
    const finished: ChatItem = { type: 'assistant', id: 'a1', text: 'hello', ts: 1 }
    const live: ChatItem = { type: 'assistant', id: 'a2', text: 'hello', ts: 1, turn: 't1' }
    const blank: ChatItem = { type: 'assistant', id: 'a3', text: '   ', ts: 1 }
    const user: ChatItem = { type: 'user', id: 'u1', text: 'hi', ts: 1 }
    expect(rateable(finished)).toBe(true)
    expect(rateable(live)).toBe(false)
    expect(rateable(blank)).toBe(false)
    expect(rateable(user)).toBe(false)
  })
})
