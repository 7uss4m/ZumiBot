import { expect, test } from 'vitest'
import type { ShiftRecord } from '@zumibot/shared/nightShift'
import type { ReplyRating } from '@zumibot/shared/ratings'
import { WrappedService, wrappedShift } from '../../../src/core/wrapped/wrappedService'

const NOW = Date.UTC(2026, 11, 18, 12)
const shift = (over: Partial<ShiftRecord> = {}): ShiftRecord => ({
  id: 's',
  startedAt: Date.UTC(2026, 11, 10, 1),
  endsAt: Date.UTC(2026, 11, 10, 7),
  endedAt: Date.UTC(2026, 11, 10, 6),
  budgetUsd: 20,
  limitUsd: 20,
  cards: [],
  capHitAt: null,
  reportAt: null,
  summary: null,
  costUsd: 4,
  ...over
})
const card = (pr?: 'opened' | 'pushed' | 'refused', skipped?: string) => ({
  todoId: 't',
  startedAt: 0,
  chatIds: [],
  attempts: false,
  ciSends: 0,
  nudged: false,
  messageIds: [],
  ...(skipped ? { skipped } : {}),
  ...(pr ? { pr: { state: pr } } : {})
})
const rating = (over: Partial<ReplyRating>): ReplyRating => ({
  chatId: 'c',
  itemId: 'i',
  agent: 'alpha',
  rating: 'up',
  reply: 'great answer',
  createdAt: NOW - 1000,
  updatedAt: NOW - 1000,
  ...over
})

const make = (over: { ratings?: ReplyRating[]; shifts?: ShiftRecord[]; readFails?: boolean } = {}) =>
  new WrappedService({
    usage: {
      wrappedUsage: () => ({
        turns: [{ agent: 'alpha', chatId: 'c', start: NOW - 3_600_000, end: NOW - 1_800_000, usd: 2 }],
        spend: [],
        messages: [NOW - 3_600_000]
      })
    },
    ratings: {
      read: async () => {
        if (over.readFails) throw Object.assign(new Error('boom'), { code: 'EACCES' })
        return { v: 1, ratings: over.ratings ?? [] }
      }
    },
    shifts: () => over.shifts ?? [],
    agentLabel: (a) => a.toUpperCase(),
    now: () => NOW
  })

test('wrappedShift counts started cards and their pull requests', () => {
  const w = wrappedShift(shift({ cards: [card('opened'), card('pushed'), card('refused'), card(undefined, 'no agent'), card()] }))
  expect(w).toMatchObject({ cards: 4, prs: 2 })
})

test('get builds the month from usage, live ratings and kept shifts', async () => {
  const r = await make({
    ratings: [rating({}), rating({ itemId: 'j', rating: null, reply: '' })],
    shifts: [shift(), shift({ id: 'gone', deletedAt: NOW, startedAt: Date.UTC(2026, 11, 2, 1), endedAt: Date.UTC(2026, 11, 2, 9) })]
  }).get('month', 'UTC')
  expect(r.title).toBe('December 2026')
  expect(r.totals).toMatchObject({ usd: 2, turns: 1, messages: 1, hours: 0.5 })
  expect(r.topAgents[0]).toMatchObject({ label: 'ALPHA', ups: 1 })
  expect(r.ratings).toEqual({ up: 1, down: 0 })
  expect(r.shifts).toBe(1)
  expect(r.longestShift?.hours).toBe(5)
})

test('a failed ratings read still gives a recap', async () => {
  const r = await make({ readFails: true }).get('year', 'Bad/Zone')
  expect(r.title).toBe('2026')
  expect(r.ratings).toEqual({ up: 0, down: 0 })
})
