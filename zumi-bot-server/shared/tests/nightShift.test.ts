import { describe, expect, it } from 'vitest'
import {
  AWAKE_LEAD_MS,
  DEFAULT_NIGHT_SHIFT,
  currentWindow,
  isNewReport,
  shiftTitle,
  nextWindowStart,
  parseNightShiftSettings,
  prFenceOpen,
  shiftChatIds,
  shiftNoteOpen,
  shiftHold,
  queuedCards,
  shiftHeadline,
  shiftOutcome,
  skipReason,
  slotsNeeded,
  stayAwake,
  summarize,
  type NightShiftSettings,
  type ShiftRecord,
  type ShiftSummary
} from '../src/nightShift'
import type { TodoItem } from '../src/todos'

const TZ = 'Europe/Berlin'
const H = 3_600_000
// Berlin is UTC+1 in winter and UTC+2 in summer; dates below are built from UTC so the tests don't depend on the host zone.
const winter = (d: number, h: number, mi = 0): number => Date.UTC(2026, 10, d, h - 1, mi) // November 2026
const settings = (over: Partial<NightShiftSettings> = {}): NightShiftSettings => ({ ...DEFAULT_NIGHT_SHIFT, enabled: true, ...over })

function item(over: Partial<TodoItem> = {}): TodoItem {
  return {
    id: 'a',
    text: 't',
    group: null,
    from: { chatId: null, turn: '', itemId: null, label: '', at: 0 },
    addedBy: 'user',
    done: null,
    removed: null,
    last: { action: 'added', by: 'user', at: 0 },
    rev: 1,
    updatedAt: 100,
    priority: 'medium',
    assignee: 'dev',
    folder: '/w',
    ...over
  }
}

describe('parseNightShiftSettings', () => {
  it('accepts the defaults', () => {
    expect(parseNightShiftSettings(DEFAULT_NIGHT_SHIFT)).toEqual(DEFAULT_NIGHT_SHIFT)
    expect(DEFAULT_NIGHT_SHIFT).toMatchObject({
      enabled: false,
      start: '01:00',
      end: '07:00',
      nights: [0, 1, 2, 3, 4, 5, 6],
      maxAtOnce: 2,
      budgetUsd: 20,
      openPrs: true,
      sendFailingChecks: true
    })
  })
  it('fills absent fields from the defaults', () => {
    expect(parseNightShiftSettings({ enabled: true })).toEqual({ ...DEFAULT_NIGHT_SHIFT, enabled: true })
  })
  it.each([
    ['start', { start: '25:00' }],
    ['nights empty', { nights: [] }],
    ['nights 7', { nights: [7] }],
    ['maxAtOnce 0', { maxAtOnce: 0 }],
    ['maxAtOnce 11', { maxAtOnce: 11 }],
    ['budget 0', { budgetUsd: 0 }],
    ['start = end', { start: '03:00', end: '03:00' }]
  ])('refuses %s with a sentence', (_n, over) => {
    expect(typeof parseNightShiftSettings({ ...DEFAULT_NIGHT_SHIFT, ...over })).toBe('string')
  })
  it('names the start = end refusal', () => {
    expect(parseNightShiftSettings({ ...DEFAULT_NIGHT_SHIFT, start: '03:00', end: '03:00' })).toBe(
      'The window needs a start and an end that differ.'
    )
  })
  it('refuses a non-object', () => {
    expect(typeof parseNightShiftSettings(null)).toBe('string')
  })
})

describe('currentWindow', () => {
  it('01:00-07:00: inside on Friday 03:00, none at 08:00', () => {
    expect(currentWindow(settings(), TZ, winter(27, 3))).toEqual({ start: winter(27, 1), end: winter(27, 7) })
    expect(currentWindow(settings(), TZ, winter(27, 8))).toBeNull()
  })
  it('23:00-06:00 stays on the weekday it starts', () => {
    const s = (nights: number[]) => settings({ start: '23:00', end: '06:00', nights })
    expect(currentWindow(s([5]), TZ, winter(28, 2))).toEqual({ start: winter(27, 23), end: winter(28, 6) })
    expect(currentWindow(s([6]), TZ, winter(28, 2))).toBeNull()
  })
  it('follows the DST changes', () => {
    const oct = Date.UTC(2026, 9, 25, 0, 0) // Sunday 02:00 CEST: inside the 01:00 window
    const a = currentWindow(settings(), TZ, oct)!
    expect(a.end - a.start).toBe(7 * H) // the clock goes back
    const mar = Date.UTC(2026, 2, 29, 0, 30) // Sunday 01:30 CET
    const b = currentWindow(settings(), TZ, mar)!
    expect(b.end - b.start).toBe(5 * H) // the clock goes forward
  })
  it('is null for a bad zone', () => {
    expect(currentWindow(settings(), 'Nowhere/Land', winter(27, 3))).toBeNull()
  })
})

describe('nextWindowStart and stayAwake', () => {
  it('nextWindowStart is the next night after now', () => {
    expect(nextWindowStart(settings(), TZ, winter(26, 12))).toBe(winter(27, 1))
    expect(nextWindowStart(settings(), TZ, winter(27, 3))).toBe(winter(28, 1))
  })
  it('wakes 6 h before the window', () => {
    expect(AWAKE_LEAD_MS).toBe(6 * H)
    expect(stayAwake(settings(), TZ, winter(26, 19, 30), false)).toBe(true)
    expect(stayAwake(settings(), TZ, winter(26, 18, 30), false)).toBe(false)
  })
  it('stays awake inside the window', () => {
    expect(stayAwake(settings(), TZ, winter(27, 3), false)).toBe(true)
  })
  it('is false just after the window ends', () => {
    expect(stayAwake(settings(), TZ, winter(27, 7), false)).toBe(false)
    expect(stayAwake(settings(), TZ, winter(27, 7, 1), false)).toBe(false)
  })
  it('an open shift keeps it awake at any time, a disabled switch does not', () => {
    expect(stayAwake(settings(), TZ, winter(27, 12), true)).toBe(true)
    expect(stayAwake(settings({ enabled: false }), TZ, winter(26, 19, 30), false)).toBe(false)
  })
})

describe('skipReason', () => {
  const givable = new Set(['dev', 'qa'])
  it('null when an agent with a folder is givable', () => {
    expect(skipReason(item(), givable)).toBeNull()
  })
  it('null for night attempts whose agents are all givable', () => {
    expect(
      skipReason(item({ assignee: undefined, folder: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } }), givable)
    ).toBeNull()
  })
  it('refuses night attempts with a non-givable agent', () => {
    expect(skipReason(item({ assignee: undefined, nightAttempts: { agents: ['dev', 'zz'], folder: '/w' } }), givable)).toBe(
      'Night Shift skips this: assign an agent'
    )
  })
  it('judges only the attempts path when nightAttempts is set', () => {
    const skip = 'Night Shift skips this: assign an agent'
    expect(skipReason(item({ nightAttempts: { agents: ['dev', 'zz'], folder: '/w' } }), givable)).toBe(skip) // givable assignee does not rescue it
    expect(skipReason(item({ nightAttempts: { agents: [], folder: '/w' } }), givable)).toBe(skip)
    expect(skipReason(item({ nightAttempts: { agents: ['dev'], folder: '/w' } }), givable)).toBe(skip)
    expect(skipReason(item({ nightAttempts: { agents: ['dev', 'qa'], folder: '' } }), givable)).toBe(skip)
  })
  it('the exact sentence for an unassigned card', () => {
    expect(skipReason(item({ assignee: undefined, folder: undefined }), givable)).toBe('Night Shift skips this: assign an agent')
    expect(skipReason(item({ assignee: 'user' }), givable)).toBe('Night Shift skips this: assign an agent')
    expect(skipReason(item({ folder: undefined }), givable)).toBe('Night Shift skips this: assign an agent')
    expect(skipReason(item({ assignee: 'ghost' }), givable)).toBe('Night Shift skips this: assign an agent')
  })
})

describe('queuedCards', () => {
  const ctx = { inShift: new Set<string>(), tripped: new Set<string>(), givable: new Set(['dev', 'qa']) }
  const ids = (xs: TodoItem[]) => xs.map((x) => x.id)
  it('orders by priority then oldest update', () => {
    const items = [
      item({ id: 'low', priority: 'low', updatedAt: 1 }),
      item({ id: 'high', priority: 'high', updatedAt: 1 }),
      item({ id: 'urgent-new', priority: 'urgent', updatedAt: 50 }),
      item({ id: 'urgent-old', priority: 'urgent', updatedAt: 10 })
    ]
    expect(ids(queuedCards(items, ctx))).toEqual(['urgent-old', 'urgent-new', 'high', 'low'])
  })
  it('leaves out what cannot run', () => {
    const items = [
      item({ id: 'ok' }),
      item({ id: 'nopri', priority: undefined }),
      item({ id: 'todo', status: 'todo' }),
      item({ id: 'done', done: { at: 1, by: 'user' } }),
      item({ id: 'removed', removed: { at: 1, by: 'user' } }),
      item({ id: 'unassigned', assignee: undefined }),
      item({ id: 'notgivable', assignee: 'ghost' }),
      item({ id: 'nofolder', folder: undefined }),
      item({ id: 'inshift' }),
      item({ id: 'tripped', assignee: 'qa' }),
      item({ id: 'night', assignee: undefined, folder: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })
    ]
    const out = queuedCards(items, { ...ctx, inShift: new Set(['inshift']), tripped: new Set(['qa']) })
    expect(ids(out)).toEqual(['ok'])
  })
  it('keeps an unassigned card with night attempts, drops it when an attempt agent is tripped', () => {
    const night = item({ id: 'night', assignee: undefined, folder: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })
    expect(ids(queuedCards([night], ctx))).toEqual(['night'])
    expect(ids(queuedCards([night], { ...ctx, tripped: new Set(['qa']) }))).toEqual([])
  })
  it('slotsNeeded', () => {
    expect(slotsNeeded(item())).toBe(1)
    expect(slotsNeeded(item({ nightAttempts: { agents: ['dev', 'qa', 'x'], folder: '/w' } }))).toBe(3)
  })
})

describe('shiftOutcome and summarize', () => {
  const o = { running: false, approvals: 0, skipped: false, attemptsOpen: false, paused: false, waiting: false }
  it('a paused or waiting chat is neither ready nor failed', () => {
    expect(shiftOutcome(item({ status: 'review' }), { ...o, paused: true })).toBe('paused')
    expect(shiftOutcome(item({ status: 'review' }), { ...o, waiting: true })).toBe('waiting')
    expect(shiftOutcome(item(), { ...o, paused: true, waiting: true })).toBe('waiting')
    // a pending approval is still the user's first
    expect(shiftOutcome(item(), { ...o, paused: true, approvals: 1 })).toBe('approval')
    // an open attempt set with a paused chat is not ready to compare
    expect(shiftOutcome(item(), { ...o, paused: true, attemptsOpen: true })).toBe('paused')
    // a card the user marked Done reads done even though its chat is still paused or waiting
    expect(shiftOutcome(item({ done: { at: 1, by: 'user' } }), { ...o, paused: true })).toBe('done')
    expect(shiftOutcome(item({ done: { at: 1, by: 'user' } }), { ...o, waiting: true })).toBe('done')
  })
  it('covers each branch in order', () => {
    expect(shiftOutcome(undefined, o)).toBe('gone')
    expect(shiftOutcome(item({ removed: { at: 1, by: 'user' } }), o)).toBe('gone')
    expect(shiftOutcome(item(), { ...o, skipped: true, approvals: 1, running: true })).toBe('skipped')
    expect(shiftOutcome(item(), { ...o, approvals: 1, attemptsOpen: true, running: true })).toBe('approval')
    expect(shiftOutcome(item(), { ...o, attemptsOpen: true, running: true })).toBe('attempts')
    expect(shiftOutcome(item(), { ...o, running: true })).toBe('running')
    expect(shiftOutcome(item({ done: { at: 1, by: 'user' } }), o)).toBe('done')
    expect(shiftOutcome(item({ status: 'review' }), o)).toBe('review')
    expect(shiftOutcome(item({ status: 'blocked' }), o)).toBe('blocked')
    expect(shiftOutcome(item({ status: 'todo' }), o)).toBe('failed')
    expect(shiftOutcome(item(), o)).toBe('failed')
  })
  it('summarize counts every outcome but gone', () => {
    expect(summarize(['review', 'review', 'gone', 'failed', 'attempts', 'skipped'], 3)).toEqual({
      review: 2,
      done: 0,
      blocked: 0,
      approval: 0,
      failed: 1,
      running: 0,
      attempts: 1,
      skipped: 1,
      notStarted: 3,
      paused: 0,
      waiting: 0
    })
    expect(summarize(['paused', 'paused', 'waiting'], 0)).toMatchObject({ paused: 2, waiting: 1 })
  })
})

describe('shiftHeadline', () => {
  const zero: ShiftSummary = {
    review: 0,
    done: 0,
    blocked: 0,
    approval: 0,
    failed: 0,
    running: 0,
    attempts: 0,
    skipped: 0,
    notStarted: 0,
    paused: 0,
    waiting: 0
  }
  it('joins the non-zero parts then the cost', () => {
    expect(shiftHeadline({ ...zero, review: 7, blocked: 2, failed: 1 }, 18.4)).toBe('7 ready · 2 blocked on questions · 1 failed · $18.40')
  })
  it('uses every wording in order', () => {
    const all: ShiftSummary = {
      review: 1,
      done: 2,
      blocked: 3,
      approval: 4,
      failed: 5,
      running: 6,
      attempts: 7,
      skipped: 8,
      notStarted: 9,
      paused: 10,
      waiting: 11
    }
    expect(shiftHeadline(all, 1)).toBe(
      "1 ready · 2 done · 3 blocked on questions · 4 waiting for approval · 10 paused at the budget · 11 waiting on a usage limit · 5 failed · 6 still running · 7 attempts to compare · 8 couldn't start · 9 not started · $1.00"
    )
  })
  it('reads a summary stored before paused and waiting existed', () => {
    const old = { review: 1, done: 0, blocked: 0, approval: 0, failed: 0, running: 0, attempts: 0, skipped: 0, notStarted: 0 }
    expect(shiftHeadline(old as ShiftSummary, 2)).toBe('1 ready · $2.00')
  })
  it('says so when nothing finished', () => {
    expect(shiftHeadline(zero, 0)).toBe('Nothing finished · $0.00')
  })
})

describe('prFenceOpen', () => {
  const own = new Set(['s1'])
  const it1 = item({ shift: { id: 's1', at: 1 } })
  it('opens only for an own shift, enabled, openPrs on', () => {
    expect(prFenceOpen(it1, own, settings())).toBe(true)
    expect(prFenceOpen(item({ shift: { id: 's2', at: 1 } }), own, settings())).toBe(false)
    expect(prFenceOpen(it1, own, settings({ enabled: false }))).toBe(false)
    expect(prFenceOpen(it1, own, settings({ openPrs: false }))).toBe(false)
    expect(prFenceOpen(item(), own, settings())).toBe(false)
  })
  it('a Start now shift opens it with Night Shift off; a window shift does not', () => {
    const off = settings({ enabled: false })
    expect(prFenceOpen(it1, own, off, 'now')).toBe(true)
    expect(prFenceOpen(it1, own, off, 'window')).toBe(false)
    expect(prFenceOpen(it1, own, off)).toBe(false)
    // the other switches and the own-ids rule still hold
    expect(prFenceOpen(it1, own, settings({ enabled: false, openPrs: false }), 'now')).toBe(false)
    expect(prFenceOpen(item({ shift: { id: 's2', at: 1 } }), own, off, 'now')).toBe(false)
  })
})

describe('shiftNoteOpen', () => {
  const open = { id: 's1', startedBy: 'window' } as ShiftRecord
  const it1 = item({ shift: { id: 's1', at: 1 } })
  it("is the open shift's card with Night Shift on, or a Start now shift whatever the switch says", () => {
    expect(shiftNoteOpen(it1, open, settings())).toBe(true)
    expect(shiftNoteOpen(it1, open, settings({ enabled: false }))).toBe(false)
    expect(shiftNoteOpen(it1, { ...open, startedBy: 'now' }, settings({ enabled: false }))).toBe(true)
    expect(shiftNoteOpen(it1, null, settings())).toBe(false)
    expect(shiftNoteOpen(item({ shift: { id: 's2', at: 1 } }), open, settings())).toBe(false)
    expect(shiftNoteOpen(item(), open, settings())).toBe(false)
  })
})

describe('shiftChatIds and shiftHold', () => {
  const card = { chatIds: ['old', 'new'] }
  it('reads the chats a card works in now', () => {
    expect(shiftChatIds(item({ task: { agent: 'dev', chatId: 't1', at: 1, review: null } }), card)).toEqual(['t1'])
    const set = {
      id: 's',
      at: 1,
      base: null,
      folder: '/w',
      prompt: '',
      attempts: [
        { n: 1, agent: 'dev', chatId: 'a1' },
        { n: 2, agent: 'qa', chatId: 'a2' }
      ]
    }
    expect(shiftChatIds(item({ attempts: set as never }), card)).toEqual(['a1', 'a2'])
    expect(
      shiftChatIds(item({ attempts: { ...set, winner: 1 } as never, task: { agent: 'dev', chatId: 'a1', at: 1, review: null } }), card)
    ).toEqual(['a1'])
    expect(shiftChatIds(item(), card)).toEqual(['new'])
  })
  it('paused is any pause state, waiting a usage-limit resume', () => {
    expect(shiftHold([null, undefined, {}])).toEqual({ paused: false, waiting: false })
    expect(shiftHold([{ pause: 'pausing' }, {}])).toEqual({ paused: true, waiting: false })
    expect(shiftHold([{ resume: { at: 1, after: 'm', waits: 1 } }])).toEqual({ paused: false, waiting: true })
  })
})

describe('isNewReport', () => {
  const rec = (over: Partial<ShiftRecord> = {}): ShiftRecord => ({
    id: 's',
    startedAt: 0,
    endsAt: 1,
    endedAt: 1,
    budgetUsd: 20,
    limitUsd: 20,
    cards: [],
    capHitAt: null,
    reportAt: 100,
    summary: null,
    costUsd: null,
    ...over
  })
  it('is new when filed after seenAt and neither archived nor deleted', () => {
    expect(isNewReport(rec(), 50)).toBe(true)
    expect(isNewReport(rec(), 100)).toBe(false)
    expect(isNewReport(rec({ reportAt: null }), 0)).toBe(false)
    expect(isNewReport(rec({ archivedAt: 5 }), 50)).toBe(false)
    expect(isNewReport(rec({ deletedAt: 5 }), 50)).toBe(false)
  })
})

describe('shiftTitle', () => {
  it("names the shift's start day in the given time zone", () => {
    // 23:30 UTC on Fri 27 Nov is already Sat 28 Nov in Berlin.
    const t = Date.UTC(2026, 10, 27, 23, 30)
    expect(shiftTitle(t, 'Europe/Berlin')).toBe('Night Shift · Sat 28 Nov')
    expect(shiftTitle(t, 'UTC')).toBe('Night Shift · Fri 27 Nov')
    expect(shiftTitle(t, 'Not/AZone')).toBe('Night Shift · Fri 27 Nov')
  })
})
