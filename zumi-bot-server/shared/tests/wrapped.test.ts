import { describe, expect, it } from 'vitest'
import { buildWrapped, personalityOf, wrappedRange, type WrappedFacts, type WrappedTurn } from '../src/wrapped'

const H = 3_600_000
const utc = (y: number, m: number, d: number, h = 0, min = 0): number => Date.UTC(y, m - 1, d, h, min)

const facts = (over: Partial<WrappedFacts> = {}): WrappedFacts => ({
  period: 'year',
  from: utc(2026, 1, 1),
  to: utc(2026, 12, 18, 12),
  timeZone: 'UTC',
  turns: [],
  spend: [],
  messages: [],
  ratings: [],
  shifts: [],
  labels: {},
  ...over
})
const turn = (agent: string, start: number, mins: number, usd = 0.1, chatId = 'c1'): WrappedTurn => ({
  agent,
  chatId,
  start,
  end: start + mins * 60_000,
  usd
})

describe('wrappedRange', () => {
  const now = utc(2026, 12, 18, 15) // a Friday
  it('year starts Jan 1 local', () => {
    expect(wrappedRange('year', now, 'UTC')).toEqual({ from: utc(2026, 1, 1), to: now, title: '2026' })
  })
  it('month starts on the 1st', () => {
    expect(wrappedRange('month', now, 'UTC')).toMatchObject({ from: utc(2026, 12, 1), title: 'December 2026' })
  })
  it('week starts Monday', () => {
    expect(wrappedRange('week', now, 'UTC')).toMatchObject({ from: utc(2026, 12, 14), title: 'Dec 14 – Dec 18' })
  })
  it('follows the zone', () => {
    // Jan 1 00:00 in Tokyo is Dec 31 15:00 UTC.
    expect(wrappedRange('year', now, 'Asia/Tokyo').from).toBe(utc(2025, 12, 31, 15))
  })
  it('settles DST at local midnight', () => {
    // New York: Nov 1 2026 is EDT (UTC-4) at midnight, DST ends that night; Mar 9 2026 week starts after the spring change.
    expect(wrappedRange('month', utc(2026, 11, 20, 12), 'America/New_York').from).toBe(utc(2026, 11, 1, 4))
    expect(wrappedRange('week', utc(2026, 3, 12, 12), 'America/New_York').from).toBe(utc(2026, 3, 9, 4))
    expect(wrappedRange('year', utc(2026, 3, 12, 12), 'America/New_York').from).toBe(utc(2026, 1, 1, 5))
  })
  it('falls back to UTC for an unknown zone', () => {
    expect(wrappedRange('year', now, 'Nowhere/Land').from).toBe(utc(2026, 1, 1))
  })
})

describe('buildWrapped', () => {
  it('is empty with no facts', () => {
    const r = buildWrapped(facts(), '2026')
    expect(r.empty).toBe(true)
    expect(r.topAgents).toEqual([])
    expect(r.busiestNight).toBeNull()
    expect(r.longestShift).toBeNull()
  })

  it('totals turns, hours, money and chats; reserved agents only add money', () => {
    const r = buildWrapped(
      facts({
        turns: [
          turn('coder', utc(2026, 3, 2, 10), 30, 1, 'a'),
          turn('coder', utc(2026, 3, 3, 10), 30, 1, 'b'),
          turn('#moderator', utc(2026, 3, 3, 10), 1, 0.5, 'b')
        ],
        spend: [{ agent: 'coder', at: utc(2026, 4, 1), usd: 2 }],
        messages: [utc(2026, 3, 2), utc(2025, 3, 2)],
        labels: { coder: 'Coder' }
      }),
      '2026'
    )
    expect(r.totals).toEqual({ usd: 4.5, hours: 1, turns: 2, messages: 1, chats: 2, agents: 1 })
    expect(r.topAgents.map((a) => [a.label, a.turns, a.usd])).toEqual([['Coder', 2, 4]])
  })

  it('ignores facts outside the range', () => {
    const r = buildWrapped(facts({ turns: [turn('x', utc(2025, 6, 1), 10)] }), '2026')
    expect(r.empty).toBe(true)
  })

  it('orders top agents by turns and caps them at five', () => {
    const turns: WrappedTurn[] = []
    'abcdefg'.split('').forEach((a, i) => {
      for (let n = 0; n <= i; n++) turns.push(turn(a, utc(2026, 5, 1 + n, 12), 5))
    })
    const r = buildWrapped(facts({ turns }), '2026')
    expect(r.topAgents.map((a) => a.agent)).toEqual(['g', 'f', 'e', 'd', 'c'])
  })

  it('files a 2am turn under the evening before', () => {
    const r = buildWrapped(
      facts({
        turns: [turn('x', utc(2026, 5, 2, 2), 5), turn('x', utc(2026, 5, 1, 23), 5), turn('x', utc(2026, 5, 3, 20), 5)]
      }),
      '2026'
    )
    expect(r.busiestNight).toMatchObject({ day: '2026-05-01', turns: 2 })
    expect(r.nightOwlShare).toBeCloseTo(2 / 3)
  })

  it('leaves out a night that began before the period', () => {
    const r = buildWrapped(facts({ turns: [turn('x', utc(2026, 1, 1, 1), 5)] }), '2026')
    expect(r.busiestNight).toBeNull()
    expect(r.totals.turns).toBe(1)
  })

  it('is not empty with only ratings or shifts', () => {
    expect(buildWrapped(facts({ ratings: [{ agent: 'a', rating: 'up', reply: 'r', at: utc(2026, 2, 1) }] }), '2026').empty).toBe(false)
    const shift = { startedAt: utc(2026, 5, 1, 1), endedAt: utc(2026, 5, 1, 2), endsAt: utc(2026, 5, 1, 7), cards: 0, prs: 0, costUsd: 0 }
    expect(buildWrapped(facts({ shifts: [shift] }), '2026').empty).toBe(false)
  })

  it('finds the peak hour', () => {
    const r = buildWrapped(
      facts({ turns: [turn('x', utc(2026, 5, 2, 9), 5), turn('x', utc(2026, 5, 3, 9), 5), turn('x', utc(2026, 5, 3, 14), 5)] }),
      '2026'
    )
    expect(r.peakHour).toEqual({ hour: 9, turns: 2 })
  })

  it('picks the longest Night Shift, an open one up to now', () => {
    const r = buildWrapped(
      facts({
        shifts: [
          { startedAt: utc(2026, 5, 1, 1), endedAt: utc(2026, 5, 1, 4), endsAt: utc(2026, 5, 1, 7), cards: 2, prs: 1, costUsd: 3 },
          { startedAt: utc(2026, 12, 18, 1), endedAt: null, endsAt: utc(2026, 12, 18, 20), cards: 5, prs: 4, costUsd: null }
        ]
      }),
      '2026'
    )
    expect(r.shifts).toBe(2)
    expect(r.longestShift).toEqual({ startedAt: utc(2026, 12, 18, 1), hours: 11, cards: 5, prs: 4 })
  })

  it('shows noted thumbs-up replies first, cut short', () => {
    const r = buildWrapped(
      facts({
        ratings: [
          { agent: 'a', rating: 'up', reply: 'old', at: utc(2026, 2, 1) },
          { agent: 'a', rating: 'up', reply: 'x'.repeat(500), at: utc(2026, 3, 1) },
          { agent: 'b', rating: 'up', reply: 'noted', note: ' loved it ', at: utc(2026, 1, 5) },
          { agent: 'b', rating: 'down', reply: 'bad', at: utc(2026, 4, 1) },
          { agent: 'b', rating: 'up', reply: '   ', at: utc(2026, 5, 1) }
        ]
      }),
      '2026'
    )
    expect(r.ratings).toEqual({ up: 4, down: 1 })
    expect(r.bestReplies.map((b) => b.note)).toEqual(['loved it', null, null])
    expect([...r.bestReplies[1].excerpt].length).toBe(220)
    expect(r.bestReplies[2].excerpt).toBe('old')
  })
})

describe('personalityOf', () => {
  const base = { turns: 10, hours: 1, usd: 1, night: 0, weekend: 0, ups: 0, downs: 0 }
  it.each([
    [{ ups: 4, downs: 1 }, 'crowd-pleaser'],
    [{ night: 5 }, 'night-owl'],
    [{ hours: 3 }, 'deep-diver'],
    [{ weekend: 5 }, 'weekend-warrior'],
    [{ turns: 40, hours: 0.5, usd: 4 }, 'sprinter'],
    [{ usd: 20 }, 'big-thinker'],
    [{ usd: 0.2 }, 'penny-pincher'],
    [{ turns: 60, hours: 6, usd: 6 }, 'workhorse'],
    [{ turns: 1 }, 'steady-hand']
  ])('%o -> %s', (over, key) => {
    expect(personalityOf({ ...base, ...over }).key).toBe(key)
  })
})
