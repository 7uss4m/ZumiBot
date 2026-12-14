import { describe, expect, it } from 'vitest'
import {
  DEFAULT_NIGHT_SHIFT,
  SKIP_HUB_ONLY,
  SKIP_TEXT,
  type NightShiftView,
  type ShiftCard,
  type ShiftRecord
} from '@zumibot/shared/nightShift'
import type { TodoItem } from '@zumibot/shared/todos'
import type { ChannelStatus } from '@zumibot/shared/channels'
import { DEFAULT_CHANNEL_TOGGLES } from '@zumibot/shared/notify'
import {
  clockOf,
  maxAtOnceField,
  nightAttemptsHint,
  nightSkipHint,
  panelSkips,
  reportChannels,
  statusLine,
  workingCount
} from '../src/state/nightShift'

const card = (over: Partial<TodoItem>): TodoItem => ({ id: 'a', text: 't', ...over }) as TodoItem

describe('nightSkipHint', () => {
  const givable = new Set(['zed'])
  it('returns the sentence for a prioritised unassigned card and null without a priority', () => {
    expect(nightSkipHint(card({ priority: 'high' }), givable)).toBe(SKIP_TEXT)
    expect(nightSkipHint(card({}), givable)).toBeNull()
  })
  it("says the shift runs the hub's own agents for a card whose agent is on the board but not Night Shift's", () => {
    const board = new Set(['zed', 'coder@laptop'])
    expect(nightSkipHint(card({ priority: 'high', assignee: 'coder@laptop', folder: '/w' }), givable, board)).toBe(SKIP_HUB_ONLY)
    expect(nightSkipHint(card({ priority: 'high' }), givable, board)).toBe(SKIP_TEXT)
  })
  it('is quiet when the card can run', () => {
    expect(nightSkipHint(card({ priority: 'low', assignee: 'zed', folder: '/w' }), givable)).toBeNull()
    expect(nightSkipHint(card({ priority: 'low', nightAttempts: { agents: ['zed', 'zed'], folder: '/w' } }), givable)).toBeNull()
  })
})

describe('nightAttemptsHint', () => {
  const na = { agents: ['zed', 'zed'], folder: '/w' }
  it('asks for a priority when the card has night attempts but none: Night Shift would never take it', () => {
    expect(nightAttemptsHint(card({ nightAttempts: na }))).toBe('Set a priority so Night Shift picks it up.')
    expect(nightAttemptsHint(card({ nightAttempts: na, priority: 'low' }))).toBeNull()
    expect(nightAttemptsHint(card({}))).toBeNull()
  })
})

const at = (h: number, m = 0): number => Date.UTC(2026, 10, 29, h, m)
const shiftCard = (todoId: string, over: Partial<ShiftCard> = {}): ShiftCard => ({
  todoId,
  startedAt: 0,
  chatIds: [],
  attempts: false,
  ciSends: 0,
  nudged: false,
  messageIds: [],
  ...over
})
const record = (over: Partial<ShiftRecord> = {}): ShiftRecord => ({
  id: 's1',
  startedAt: at(1),
  endsAt: at(7),
  endedAt: null,
  budgetUsd: 20,
  limitUsd: 20,
  cards: [],
  capHitAt: null,
  reportAt: null,
  summary: null,
  costUsd: null,
  ...over
})
const view = (over: Partial<NightShiftView> = {}): NightShiftView => ({
  settings: { ...DEFAULT_NIGHT_SHIFT, enabled: true },
  active: null,
  queue: [],
  spentUsd: null,
  nextStart: at(1),
  ...over
})

describe('clockOf', () => {
  it('reads a time as HH:MM in the zone', () => {
    expect(clockOf(at(1), 'UTC')).toBe('01:00')
    expect(clockOf(at(22, 5), 'UTC')).toBe('22:05')
    expect(clockOf(at(22, 5), 'Asia/Baghdad')).toBe('01:05')
  })
  it('shows midnight as 00:00', () => {
    expect(clockOf(at(0), 'UTC')).toBe('00:00')
  })
})

describe('statusLine', () => {
  it('says Night Shift is off', () => {
    expect(statusLine(view({ settings: { ...DEFAULT_NIGHT_SHIFT }, nextStart: null }), at(12), 'UTC')).toBe('Night Shift is off')
  })
  it('says what tonight holds while idle', () => {
    const v = view({ queue: ['a', 'b', 'c', 'd', 'e'] })
    expect(statusLine(v, at(12), 'UTC')).toBe('5 cards queued · starts 01:00 · budget $20.00')
    expect(statusLine(view({ queue: ['a'] }), at(12), 'UTC')).toBe('1 card queued · starts 01:00 · budget $20.00')
    expect(statusLine(view({ queue: [] }), at(12), 'UTC')).toBe('0 cards queued · starts 01:00 · budget $20.00')
  })
  it('drops the start when no window is coming', () => {
    expect(statusLine(view({ queue: ['a', 'b'], nextStart: null }), at(12), 'UTC')).toBe('2 cards queued · budget $20.00')
  })
  it('shows a running shift with its spend, queue and end', () => {
    const active = record({ cards: [shiftCard('a'), shiftCard('b'), shiftCard('x', { skipped: 'no repo' })] })
    const v = view({ active, queue: ['c', 'd', 'e'], spentUsd: 4.1, nextStart: null })
    expect(statusLine(v, at(3), 'UTC', 2)).toBe('Running · 2 working, 3 queued · $4.10 of $20.00 · ends 07:00')
  })
  it('counts the started cards as working when the caller does not know better', () => {
    const active = record({ cards: [shiftCard('a'), shiftCard('b'), shiftCard('x', { skipped: 'no repo' })] })
    expect(statusLine(view({ active, queue: [], spentUsd: null }), at(3), 'UTC')).toBe(
      'Running · 2 working, 0 queued · $0.00 of $20.00 · ends 07:00'
    )
  })
  it('uses the raised limit, and says when the budget was reached', () => {
    const active = record({ limitUsd: 40, capHitAt: null })
    expect(statusLine(view({ active, spentUsd: 21 }), at(3), 'UTC', 1)).toContain('$21.00 of $40.00')
    const capped = record({ capHitAt: at(2) })
    expect(statusLine(view({ active: capped, spentUsd: 20 }), at(3), 'UTC', 1)).toBe('Paused at its $20.00 budget')
  })
  it('still reads as running for a Start now shift while Night Shift is off', () => {
    const v = view({ settings: { ...DEFAULT_NIGHT_SHIFT }, active: record(), spentUsd: 0, nextStart: null })
    expect(statusLine(v, at(3), 'UTC', 0)).toMatch(/^Running · /)
  })
  it('treats a closed shift as no shift', () => {
    const v = view({ active: record({ endedAt: at(5) }), queue: ['a'] })
    expect(statusLine(v, at(12), 'UTC')).toBe('1 card queued · starts 01:00 · budget $20.00')
  })
})

describe('workingCount', () => {
  it('counts the shift cards with a running chat, attempts included', () => {
    const active = record({
      cards: [
        shiftCard('a', { chatIds: ['ca'] }),
        shiftCard('b', { chatIds: ['cb'] }),
        shiftCard('c', { chatIds: ['cc'], skipped: 'x' }),
        shiftCard('d', { chatIds: ['d1', 'd2'], attempts: true })
      ]
    })
    const chats = [
      { id: 'ca', inFlight: true },
      { id: 'cb', inFlight: false },
      { id: 'cc', inFlight: true },
      { id: 'd2', inFlight: true }
    ]
    expect(workingCount(active, chats)).toBe(2)
  })
  it('is 0 with no shift', () => {
    expect(workingCount(null, [])).toBe(0)
  })
})

describe('panelSkips', () => {
  const givable = new Set(['zed'])
  const item = (id: string, over: Partial<TodoItem>): TodoItem => ({ id, text: `T ${id}`, removed: null, done: null, ...over }) as TodoItem
  it('lists prioritised open cards the shift cannot run, with the sentence', () => {
    const items = [
      item('a', { priority: 'high' }),
      item('b', { priority: 'low', assignee: 'zed', folder: '/w' }),
      item('c', {}),
      item('d', { priority: 'low', done: 5 })
    ]
    expect(panelSkips(items, null, givable)).toEqual([{ id: 'a', title: 'T a', reason: SKIP_TEXT }])
  })
  it('adds the cards the open shift could not start, with its sentence', () => {
    const active = record({ cards: [shiftCard('x', { skipped: 'skipped: not a git repository' }), shiftCard('y')] })
    const items = [item('x', { priority: 'low', assignee: 'zed', folder: '/w' }), item('y', {})]
    expect(panelSkips(items, active, givable)).toEqual([{ id: 'x', title: 'T x', reason: 'skipped: not a git repository' }])
  })
})

describe('maxAtOnceField', () => {
  it('accepts whole numbers from 1 to 10', () => {
    expect(maxAtOnceField('1')).toEqual({ value: 1, error: null })
    expect(maxAtOnceField(' 10 ')).toEqual({ value: 10, error: null })
  })
  it('refuses empty, zero, past the max and fractions with the sentence', () => {
    const err = 'Enter a whole number from 1 to 10'
    for (const t of ['', ' ', '0', '11', '25', '2.5', 'x', '-3']) expect(maxAtOnceField(t)).toEqual({ value: null, error: err })
  })
})

describe('reportChannels', () => {
  const ch = (platform: 'telegram' | 'slack', paired: boolean, nightShift = false): ChannelStatus =>
    ({
      platform,
      configured: true,
      run: true,
      state: 'connected',
      bot: null,
      paired: paired ? { name: 'Me' } : null,
      pairing: null,
      agents: [],
      sharedCards: false,
      notify: { ...DEFAULT_CHANNEL_TOGGLES, nightShift }
    }) as ChannelStatus

  it('is hidden with no paired channel', () => {
    expect(reportChannels([ch('telegram', false), ch('slack', false)])).toBeNull()
    expect(reportChannels([])).toBeNull()
  })
  it('names the paired ones and is on only when every paired one is', () => {
    expect(reportChannels([ch('telegram', true), ch('slack', false)])).toEqual({ platforms: ['telegram'], on: false })
    expect(reportChannels([ch('telegram', true, true), ch('slack', true)])).toEqual({ platforms: ['telegram', 'slack'], on: false })
    expect(reportChannels([ch('telegram', true, true), ch('slack', true, true)])).toEqual({ platforms: ['telegram', 'slack'], on: true })
  })
})
