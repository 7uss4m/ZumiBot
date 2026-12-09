import { beforeEach, describe, expect, it } from 'vitest'
import { RATING_NOTE_MAX, type ChatRating } from '@zumibot/shared/ratings'
import { createRatingsHandlers } from '../../src/rpc/handlers/ratingsHandlers'
import { mergeHandlerAreas, type HandlerDeps } from '../../src/rpc/handlers'

const R: ChatRating = { itemId: 'i1', agent: 'writer', rating: 'down', note: 'short', updatedAt: 100 }
let calls: [string, ...unknown[]][]

const h = () =>
  mergeHandlerAreas([
    createRatingsHandlers({
      ratings: {
        list: async (c) => (calls.push(['list', c]), [R]),
        set: async (c, i, r, n) => (calls.push(['set', c, i, r, n]), r ? R : null),
        renameAgent: async () => {}
      } as HandlerDeps['ratings']
    })
  ])

beforeEach(() => {
  calls = []
})

describe('ratings handlers', () => {
  it('refuses an unknown rating', async () => {
    await expect(h()['ratings:set']('c1', 'i1', 'meh', null)).rejects.toThrow("rating must be 'up', 'down' or null")
    expect(calls).toEqual([])
  })

  it('refuses a 501-character note', async () => {
    await expect(h()['ratings:set']('c1', 'i1', 'down', 'a'.repeat(RATING_NOTE_MAX + 1))).rejects.toThrow(
      `note must be at most ${RATING_NOTE_MAX} characters`
    )
    expect(calls).toEqual([])
  })

  it('refuses a number as the note', async () => {
    await expect(h()['ratings:set']('c1', 'i1', 'down', 42)).rejects.toThrow(TypeError)
    expect(calls).toEqual([])
  })

  it('refuses an empty itemId', async () => {
    await expect(h()['ratings:set']('c1', '', 'up', null)).rejects.toThrow('itemId must be 1 to 200 characters')
    expect(calls).toEqual([])
  })

  it('maps null rating and undefined note to null', async () => {
    expect(await h()['ratings:set']('c1', 'i1', null, undefined)).toBeNull()
    expect(calls).toEqual([['set', 'c1', 'i1', null, null]])
  })

  it('passes valid list and set calls through unchanged', async () => {
    expect(await h()['ratings:list']('c1')).toEqual([R])
    expect(await h()['ratings:set']('c1', 'i1', 'down', 'short')).toEqual(R)
    expect(calls).toEqual([
      ['list', 'c1'],
      ['set', 'c1', 'i1', 'down', 'short']
    ])
  })
})
