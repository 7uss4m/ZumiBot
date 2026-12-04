import { describe, expect, it } from 'vitest'
import { LATER_NESTED, laterNests, parseLater, readWhen } from '../src/later'
import {
  REMIND_ERRORS,
  isDue,
  isOpen,
  isReminder,
  parseRemind,
  remindRest,
  reminderPath,
  reminderWhen,
  snoozeAt,
  type Reminder
} from '../src/reminders'
import { wallClock } from '../src/schedule'

// Thursday 2026-12-03, 11:00 in Berlin.
const now = Date.UTC(2026, 11, 3, 10, 0)
const tz = 'Europe/Berlin'
const pad = (n: number) => String(n).padStart(2, '0')
const fmt = (ts: number) => {
  const w = wallClock(ts, tz)
  return `${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)}`
}
type Local = { text?: string; at?: string; error?: string }
const local = (r: { at: number; text: string } | { error: string }): Local => ('error' in r ? r : { text: r.text, at: fmt(r.at) })

const valid: Reminder = {
  id: 'r1',
  text: 'check CI',
  at: now + 1000,
  target: { kind: 'chat', chatId: 'c1', itemId: 'i1' },
  setBy: 'user',
  via: 'composer',
  createdAt: now,
  firedAt: null,
  late: false,
  snoozes: 0,
  done: null,
  updatedAt: now
}

describe('parseRemind', () => {
  it('time first', () => {
    expect(local(parseRemind('in 20m check CI', now, tz))).toEqual({ text: 'check CI', at: '2026-12-03 11:20' })
    expect(local(parseRemind('tomorrow check CI', now, tz))).toEqual({ text: 'check CI', at: '2026-12-04 09:00' })
    expect(local(parseRemind('me to call Ali 5pm', now, tz))).toEqual({ text: 'call Ali', at: '2026-12-03 17:00' })
    expect(local(parseRemind('next week plan sprint', now, tz))).toEqual({ text: 'plan sprint', at: '2026-12-07 09:00' })
    expect(local(parseRemind('dec 24 buy gifts', now, tz))).toEqual({ text: 'buy gifts', at: '2026-12-24 09:00' })
    expect(local(parseRemind('jan 5 2pm taxes', now, tz))).toEqual({ text: 'taxes', at: '2027-01-05 14:00' })
  })
  it('time last', () => {
    expect(local(parseRemind('me to call Ali at 5pm', now, tz))).toEqual({ text: 'call Ali', at: '2026-12-03 17:00' })
    expect(local(parseRemind('check CI tomorrow', now, tz))).toEqual({ text: 'check CI', at: '2026-12-04 09:00' })
    expect(local(parseRemind('check CI in 2h', now, tz))).toEqual({ text: 'check CI', at: '2026-12-03 13:00' })
    expect(local(parseRemind('meet at the cafe mon 9am', now, tz))).toEqual({ text: 'meet at the cafe', at: '2026-12-07 09:00' })
    expect(local(parseRemind('check CI at tomorrow 9am', now, tz))).toEqual({ text: 'check CI', at: '2026-12-04 09:00' })
    expect(local(parseRemind('send gifts dec 24', now, tz))).toEqual({ text: 'send gifts', at: '2026-12-24 09:00' })
  })
  it('drops one leading me / me to / to', () => {
    expect(local(parseRemind('Me tomorrow x', now, tz))).toEqual({ text: 'x', at: '2026-12-04 09:00' })
    expect(local(parseRemind('to in 1h x', now, tz))).toEqual({ text: 'x', at: '2026-12-03 12:00' })
  })
  it('reads a leading at', () => {
    expect(local(parseRemind('at 5pm call Ali', now, tz))).toEqual({ text: 'call Ali', at: '2026-12-03 17:00' })
  })
  it('a month and day already past means next year', () => {
    expect(local(parseRemind('dec 2 x', now, tz)).at).toBe('2027-12-02 09:00')
    expect(local(parseRemind('december 3 5pm x', now, tz)).at).toBe('2026-12-03 17:00')
  })
  it('next week from a Monday is a week ahead', () => {
    const mon = Date.UTC(2026, 11, 7, 10, 0)
    expect(local(parseRemind('next week x', mon, tz)).at).toBe('2026-12-14 09:00')
  })
  it('a very long input is refused as too long before any scan', () => {
    expect(parseRemind('x '.repeat(50_000), now, tz)).toEqual({ error: REMIND_ERRORS.tooLong })
  })
  it('a missing or wrong time or text is refused', () => {
    expect(parseRemind('check CI', now, tz)).toEqual({ error: REMIND_ERRORS.noTime })
    expect(parseRemind('in 20m', now, tz)).toEqual({ error: REMIND_ERRORS.noText })
    expect(parseRemind('tomorrow', now, tz)).toEqual({ error: REMIND_ERRORS.noText })
    expect(parseRemind('in 400d x', now, tz)).toEqual({ error: REMIND_ERRORS.tooFar })
    expect(parseRemind('in 1h ' + 'x'.repeat(301), now, tz)).toEqual({ error: REMIND_ERRORS.tooLong })
    expect(parseRemind('5 things', now, tz)).toEqual({ error: REMIND_ERRORS.noTime }) // a bare number is no time, as in /later
    expect(parseRemind('25:00 x', now, tz)).toEqual({ error: REMIND_ERRORS.badTime })
    expect(parseRemind('today 8am x', now, tz)).toEqual({ error: REMIND_ERRORS.passed })
    expect(parseRemind('', now, tz)).toEqual({ error: REMIND_ERRORS.noTime })
  })
  it('reads a clock and a day at the end as one time', () => {
    expect(local(parseRemind('meet at 5pm tomorrow', now, tz))).toEqual({ text: 'meet', at: '2026-12-04 17:00' })
  })
  it('a time word inside the text is not swallowed', () => {
    expect(local(parseRemind('call Ali in the cafe tomorrow', now, tz))).toEqual({
      text: 'call Ali in the cafe',
      at: '2026-12-04 09:00'
    })
  })
})

describe('snoozeAt', () => {
  it('reads the presets', () => {
    expect(fmt(snoozeAt('20m', now, tz))).toBe('2026-12-03 11:20')
    expect(fmt(snoozeAt('1h', now, tz))).toBe('2026-12-03 12:00')
    expect(fmt(snoozeAt('3h', now, tz))).toBe('2026-12-03 14:00')
    expect(fmt(snoozeAt('tomorrow', now, tz))).toBe('2026-12-04 09:00')
    expect(fmt(snoozeAt('next-week', now, tz))).toBe('2026-12-07 09:00')
  })
})

describe('DST', () => {
  it('a change keeps 09:00 local', () => {
    const sat = Date.UTC(2027, 2, 27, 12, 0) // the day before Europe's spring change (2027-03-28)
    expect(local(parseRemind('tomorrow x', sat, tz)).at).toBe('2027-03-28 09:00')
  })
})

describe('remindRest', () => {
  it('has the /later boundary rule', () => {
    expect(remindRest('/remind in 1h x')).toBe('in 1h x')
    expect(remindRest('/remind')).toBe('')
    expect(remindRest('/reminders')).toBeNull()
  })
})

describe('isReminder', () => {
  it('takes a valid reminder', () => {
    expect(isReminder(valid)).toBe(true)
    expect(isReminder({ ...valid, target: { kind: 'none' } })).toBe(true)
    expect(isReminder({ ...valid, firedAt: now, done: { at: now, how: 'cancelled' } })).toBe(true)
  })
  it('rejects a wrong shape', () => {
    expect(isReminder({ ...valid, target: { kind: 'card' } })).toBe(false)
    expect(isReminder({ ...valid, target: { kind: 'chat' } })).toBe(false)
    expect(isReminder({ ...valid, via: 'sms' })).toBe(false)
    expect(isReminder({ ...valid, at: 'soon' })).toBe(false)
    expect(isReminder({ ...valid, done: { at: now, how: 'x' } })).toBe(false)
    expect(isReminder({ ...valid, late: undefined })).toBe(false)
    expect(isReminder(null)).toBe(false)
    expect(isReminder('r1')).toBe(false)
  })
})

describe('isOpen and isDue', () => {
  it('open means not done, due means open and fired', () => {
    expect(isOpen(valid)).toBe(true)
    expect(isDue(valid)).toBe(false)
    expect(isDue({ ...valid, firedAt: now })).toBe(true)
    const done = { ...valid, firedAt: now, done: { at: now, how: 'done' as const } }
    expect(isOpen(done)).toBe(false)
    expect(isDue(done)).toBe(false)
  })
})

describe('readWhen and /later', () => {
  it('reads a time first and keeps the rest', () => {
    const r = readWhen('in 20m check CI', now, tz)
    expect(r).toEqual({ at: now + 20 * 60_000, rest: 'check CI' })
    expect(readWhen('check CI', now, tz)).toHaveProperty('error')
  })
  it('defaultClock reads a bare day word', () => {
    expect(readWhen('tomorrow x', now, tz)).toHaveProperty('error')
    const r = readWhen('tomorrow x', now, tz, { defaultClock: { h: 9, mi: 0 } })
    expect('at' in r && fmt(r.at)).toBe('2026-12-04 09:00')
    expect('rest' in r && r.rest).toBe('x')
  })
  it('a /later message cannot start with /remind', () => {
    expect(laterNests('/remind in 1h x')).toBe(true)
    expect(laterNests('/reminders x')).toBe(false)
    expect(LATER_NESTED).toBe('A /later message cannot start with /later, /remind, /btw, /run-workflow or /learn')
  })
  it('a /later message cannot start with /learn, but may start with /remember', () => {
    expect(laterNests('/learn x')).toBe(true)
    expect(laterNests('/learning x')).toBe(false)
    expect(laterNests('/remember x')).toBe(false)
  })
  it('parseLater still needs a clock', () => {
    expect(parseLater('tomorrow x', now, tz)).toHaveProperty('error')
  })
})

describe('reminderWhen (shared)', () => {
  const NOW = Date.UTC(2026, 10, 25, 10, 0)
  const rem = (over: Partial<Reminder>): Reminder => ({ ...valid, ...over })
  it('gives the same strings the frontend tests pin', () => {
    expect(reminderWhen(rem({ at: Date.UTC(2026, 10, 26, 9, 0) }), NOW, 'UTC')).toBe('Tomorrow at 09:00')
    expect(reminderWhen(rem({ at: Date.UTC(2026, 10, 25, 15, 30) }), NOW, 'UTC')).toBe('Today at 15:30')
    expect(reminderWhen(rem({ at: Date.UTC(2026, 11, 24, 9, 0) }), NOW, 'UTC')).toBe('Dec 24 at 09:00')
    const at = Date.UTC(2026, 10, 25, 9, 0)
    expect(reminderWhen(rem({ at, firedAt: at + 5 }), NOW, 'UTC')).toBe('Due since 09:00')
    const old = Date.UTC(2026, 10, 24, 9, 0)
    expect(reminderWhen(rem({ at: old, firedAt: old }), NOW, 'UTC')).toBe('Due since Nov 24 at 09:00')
  })
})

describe('reminderPath', () => {
  it('chat, card and none; an id with a slash is encoded', () => {
    expect(reminderPath({ kind: 'chat', chatId: 'c1' })).toBe('/chat/c1')
    expect(reminderPath({ kind: 'chat', chatId: 'a/b c', itemId: 'i' })).toBe('/chat/a%2Fb%20c')
    expect(reminderPath({ kind: 'card', id: 'k1' })).toBe('/todos/k1')
    expect(reminderPath({ kind: 'card', id: 'k/1' })).toBe('/todos/k%2F1')
    expect(reminderPath({ kind: 'none' })).toBe('/inbox')
  })
})
