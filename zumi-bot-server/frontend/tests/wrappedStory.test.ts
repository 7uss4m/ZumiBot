import { describe, expect, it } from 'vitest'
import type { WrappedReport } from '@zumibot/shared/wrapped'
import {
  formatHours,
  formatMoney,
  hourLabel,
  nightLabel,
  rhythmLine,
  shareCard,
  shareFileName,
  stepSlide,
  wrappedHeadline,
  wrappedSlides
} from '../src/state/wrapped'

const report = (over: Partial<WrappedReport> = {}): WrappedReport => ({
  period: 'year',
  from: 0,
  to: 1,
  title: '2026',
  empty: false,
  totals: { usd: 12.5, hours: 42.4, turns: 1234, messages: 300, chats: 40, agents: 3 },
  topAgents: [
    {
      agent: 'coder',
      label: 'Coder',
      usd: 10,
      hours: 30,
      turns: 900,
      ups: 4,
      downs: 0,
      personality: { key: 'workhorse', title: 'The Workhorse', line: '900 turns' }
    }
  ],
  busiestNight: { day: '2026-05-01', turns: 30, usd: 2 },
  peakHour: { hour: 23, turns: 200 },
  nightOwlShare: 0.4,
  longestShift: { startedAt: 0, hours: 6, cards: 3, prs: 2 },
  shifts: 4,
  ratings: { up: 9, down: 1 },
  bestReplies: [{ agent: 'coder', label: 'Coder', excerpt: 'secret reply', note: 'private note', at: 0 }],
  ...over
})

describe('wrappedSlides', () => {
  it('has every slide for a full report', () => {
    expect(wrappedSlides(report())).toEqual(['intro', 'totals', 'agents', 'money', 'night', 'shift', 'replies', 'personality', 'share'])
  })
  it('leaves out slides with nothing to say', () => {
    const r = report({
      topAgents: [],
      busiestNight: null,
      peakHour: null,
      longestShift: null,
      bestReplies: [],
      totals: { ...report().totals, usd: 0 }
    })
    expect(wrappedSlides(r)).toEqual(['intro', 'totals', 'share'])
  })
  it('is the intro alone when empty', () => {
    expect(wrappedSlides(report({ empty: true }))).toEqual(['intro'])
  })
})

describe('formatting', () => {
  it.each([
    [0, '0 min'],
    [0.25, '15 min'],
    [0.001, '1 min'],
    [2.34, '2.3 h'],
    [1234.6, '1,235 h']
  ])('formatHours(%d) = %s', (h, s) => expect(formatHours(h)).toBe(s))
  it.each([
    [0, '$0'],
    [0.004, '<$0.01'],
    [12.5, '$12.50'],
    [1234.4, '$1,234']
  ])('formatMoney(%d) = %s', (n, s) => expect(formatMoney(n)).toBe(s))
  it('labels hours', () => {
    expect([0, 9, 12, 23].map(hourLabel)).toEqual(['12 AM', '9 AM', '12 PM', '11 PM'])
  })
  it('labels a night by its calendar date', () => {
    expect(nightLabel('2026-05-01')).toBe('Friday, May 1')
    expect(nightLabel('bad')).toBe('bad')
  })
  it('headlines the period', () => {
    expect(wrappedHeadline({ period: 'year', title: '2026' })).toBe('Your 2026')
    expect(wrappedHeadline({ period: 'week', title: 'Dec 14 – Dec 18' })).toBe('Your week')
  })
  it('reads the rhythm', () => {
    expect(rhythmLine({ nightOwlShare: 0.4, peakHour: null })).toMatch(/^40%/)
    expect(rhythmLine({ nightOwlShare: 0, peakHour: { hour: 7, turns: 1 } })).toMatch(/Early bird/)
    expect(rhythmLine({ nightOwlShare: 0, peakHour: { hour: 18, turns: 1 } })).toMatch(/Evenings/)
    expect(rhythmLine({ nightOwlShare: 0, peakHour: { hour: 12, turns: 1 } })).toMatch(/day shift/)
  })
})

describe('shareCard', () => {
  it('never carries reply text or notes', () => {
    const text = JSON.stringify(shareCard(report(), true))
    expect(text).not.toContain('secret reply')
    expect(text).not.toContain('private note')
  })
  it('shows spend only when asked', () => {
    expect(shareCard(report(), true).stats.map((s) => s.label)).toEqual(['agent hours', 'agent turns', 'agents', 'spent'])
    expect(shareCard(report(), false).stats[3]).toEqual({ value: '6 h', label: 'longest Night Shift' })
    expect(shareCard(report({ longestShift: null }), false).stats[3]).toEqual({ value: '9', label: 'thumbs up' })
  })
  it('names the top agent and the period', () => {
    const c = shareCard(report(), false)
    expect(c.headline).toBe('My 2026 on ZumiBot')
    expect(c.topAgent).toEqual({ label: 'Coder', title: 'The Workhorse' })
    expect(shareCard(report({ topAgents: [] }), false).topAgent).toBeNull()
  })
  it('names the file', () => {
    expect(shareFileName({ period: 'week', title: 'Dec 14 – Dec 18' })).toBe('zumibot-wrapped-dec-14-dec-18.png')
  })
})

it('stepSlide clamps', () => {
  expect(stepSlide(0, -1, 5)).toBe(0)
  expect(stepSlide(4, 1, 5)).toBe(4)
  expect(stepSlide(2, 1, 5)).toBe(3)
  expect(stepSlide(0, 1, 0)).toBe(0)
})
