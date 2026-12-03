import { describe, expect, it } from 'vitest'
import { REMIND_ERRORS, REMINDER_TEXT_MAX, SNOOZE_PHRASES, SNOOZE_PRESETS, parseRemind } from '@zumibot/shared/reminders'
import type { Reminder } from '@zumibot/shared/reminders'
import {
  REMIND_FILES,
  REMIND_HINT,
  SNOOZE_LABELS,
  cardReminder,
  cardReminderView,
  customTimeLine,
  messageReminderText,
  remindPreview,
  remindSendError,
  reminderWhen,
  remindersByItem,
  upcoming
} from '../src/state/reminders'

// Wednesday 2026-11-25 10:00 UTC.
const NOW = Date.UTC(2026, 10, 25, 10, 0)

describe('remindPreview', () => {
  it('hints on the bare command', () => {
    expect(remindPreview('/remind', NOW, 'UTC')).toEqual({ text: REMIND_HINT, error: false })
    expect(remindPreview('/remind ', NOW, 'UTC')).toEqual({ text: REMIND_HINT, error: false })
  })

  it('says when it reminds, in the zone', () => {
    expect(remindPreview('/remind tomorrow x', NOW, 'UTC')).toEqual({ text: 'Reminds you tomorrow at 09:00', error: false })
  })

  it('names what is wrong, marked as an error', () => {
    expect(remindPreview('/remind 9am', NOW, 'UTC')).toEqual({ text: REMIND_ERRORS.noText, error: true })
    expect(remindPreview('/remind 25:00 x', NOW, 'UTC')).toEqual({ text: REMIND_ERRORS.badTime, error: true })
  })

  it('is null for any other text', () => {
    expect(remindPreview('hello', NOW, 'UTC')).toBeNull()
    expect(remindPreview('/reminders', NOW, 'UTC')).toBeNull()
  })
})

describe('remindSendError', () => {
  it('lets a good one go and refuses the bare command', () => {
    expect(remindSendError('/remind tomorrow x', NOW, 'UTC')).toBeNull()
    expect(remindSendError('/remind', NOW, 'UTC')).toBe(REMIND_ERRORS.noTime)
  })

  it('refuses a bad time and is null for other text', () => {
    expect(remindSendError('/remind 25:00 x', NOW, 'UTC')).toBe(REMIND_ERRORS.badTime)
    expect(remindSendError('hello', NOW, 'UTC')).toBeNull()
  })

  it('has a refusal for files', () => {
    expect(REMIND_FILES).toBe('A reminder cannot carry files')
  })
})

const rem = (id: string, over: Partial<Reminder> = {}): Reminder => ({
  id,
  text: id,
  at: NOW + 3_600_000,
  target: { kind: 'none' },
  setBy: 'user',
  via: 'composer',
  createdAt: 1,
  firedAt: null,
  late: false,
  snoozes: 0,
  done: null,
  updatedAt: 1,
  ...over
})

describe('upcoming', () => {
  it('returns open unfired ones soonest first', () => {
    const list = [
      rem('late', { at: NOW + 9_000_000 }),
      rem('fired', { firedAt: NOW }),
      rem('done', { done: { at: NOW, how: 'done' } }),
      rem('soon', { at: NOW + 60_000 })
    ]
    expect(upcoming(list).map((r) => r.id)).toEqual(['soon', 'late'])
  })

  it('breaks a tie by id and leaves its input alone', () => {
    const list = [rem('b'), rem('a')]
    expect(upcoming(list).map((r) => r.id)).toEqual(['a', 'b'])
    expect(list.map((r) => r.id)).toEqual(['b', 'a'])
  })
})

describe('reminderWhen', () => {
  it('says the day and the time for an upcoming one', () => {
    const at = Date.UTC(2026, 10, 26, 9, 0)
    expect(reminderWhen(rem('x', { at }), NOW, 'UTC')).toBe('Tomorrow at 09:00')
    expect(reminderWhen(rem('x', { at: Date.UTC(2026, 10, 25, 15, 30) }), NOW, 'UTC')).toBe('Today at 15:30')
    expect(reminderWhen(rem('x', { at: Date.UTC(2026, 11, 24, 9, 0) }), NOW, 'UTC')).toBe('Dec 24 at 09:00')
  })

  it('says "Due since 09:00" once fired', () => {
    const at = Date.UTC(2026, 10, 25, 9, 0)
    expect(reminderWhen(rem('x', { at, firedAt: at + 5 }), NOW, 'UTC')).toBe('Due since 09:00')
  })

  it('names the day for one that fired before today', () => {
    const at = Date.UTC(2026, 10, 24, 9, 0)
    expect(reminderWhen(rem('x', { at, firedAt: at }), NOW, 'UTC')).toBe('Due since Nov 24 at 09:00')
  })
})

describe('SNOOZE_LABELS', () => {
  it('labels the five presets', () => {
    expect(SNOOZE_LABELS).toEqual({
      '20m': 'In 20 min',
      '1h': 'In 1 hour',
      '3h': 'In 3 hours',
      tomorrow: 'Tomorrow 9:00',
      'next-week': 'Next Monday 9:00'
    })
  })
})

describe('messageReminderText', () => {
  it('is the first non-empty line', () => {
    expect(messageReminderText('\n  \nCall Ali\nsecond line')).toBe('Call Ali')
  })

  it('cuts a long line at the reminder cap', () => {
    const t = messageReminderText('x'.repeat(500))
    expect(t).toHaveLength(REMINDER_TEXT_MAX)
  })

  it('falls back for an empty or blank message', () => {
    expect(messageReminderText('')).toBe('Check this message')
    expect(messageReminderText('  \n\t \n')).toBe('Check this message')
  })
})

describe('SNOOZE_PHRASES', () => {
  it('reads through parseRemind as each preset says', () => {
    const at = (p: (typeof SNOOZE_PRESETS)[number]): number => {
      const r = parseRemind(`${SNOOZE_PHRASES[p]} check`, NOW, 'UTC')
      if ('error' in r) throw new Error(r.error)
      expect(r.text).toBe('check')
      return r.at
    }
    expect(at('20m')).toBe(NOW + 20 * 60_000)
    expect(at('1h')).toBe(NOW + 3_600_000)
    expect(at('3h')).toBe(NOW + 3 * 3_600_000)
    expect(at('tomorrow')).toBe(Date.UTC(2026, 10, 26, 9, 0))
    // NOW is a Wednesday: next Monday is Nov 30.
    expect(at('next-week')).toBe(Date.UTC(2026, 10, 30, 9, 0))
  })
})

describe('customTimeLine', () => {
  it('says when it reminds, without the text', () => {
    expect(customTimeLine('tomorrow', NOW, 'UTC')).toEqual({ text: 'Reminds you tomorrow at 09:00', error: false })
    expect(customTimeLine('in 2h', NOW, 'UTC')).toEqual({ text: 'Reminds you today at 12:00', error: false })
  })

  it('names what is wrong', () => {
    expect(customTimeLine('25:00', NOW, 'UTC')).toEqual({ text: REMIND_ERRORS.badTime, error: true })
    expect(customTimeLine('blah', NOW, 'UTC')).toEqual({ text: REMIND_ERRORS.noTime, error: true })
  })

  it('is null while the box is empty', () => {
    expect(customTimeLine('', NOW, 'UTC')).toBeNull()
    expect(customTimeLine('   ', NOW, 'UTC')).toBeNull()
  })
})

describe('remindersByItem', () => {
  it('keeps open reminders on that chat items, soonest per item; skips done, other chats, none and card targets', () => {
    const chat = (chatId: string, itemId?: string) => ({ kind: 'chat' as const, chatId, ...(itemId ? { itemId } : {}) })
    const list = [
      rem('late', { at: NOW + 9000, target: chat('c1', 'i1') }),
      rem('soon', { at: NOW + 1000, target: chat('c1', 'i1') }),
      rem('other-item', { target: chat('c1', 'i2') }),
      rem('done', { target: chat('c1', 'i3'), done: { at: NOW, how: 'done' } }),
      rem('other-chat', { target: chat('c2', 'i1') }),
      rem('no-item', { target: chat('c1') }),
      rem('none', { target: { kind: 'none' } }),
      rem('card', { target: { kind: 'card', id: 'i1' } })
    ]
    const m = remindersByItem(list, 'c1')
    expect([...m.keys()].sort()).toEqual(['i1', 'i2'])
    expect(m.get('i1')?.id).toBe('soon')
    expect(m.get('i2')?.id).toBe('other-item')
  })

  it('breaks a tie by id', () => {
    const t = { kind: 'chat' as const, chatId: 'c1', itemId: 'i1' }
    const m = remindersByItem([rem('b', { target: t }), rem('a', { target: t })], 'c1')
    expect(m.get('i1')?.id).toBe('a')
  })
})

describe('cardReminder', () => {
  it('returns the soonest open one for the card, or null', () => {
    const card = (id: string, at: number, over: Partial<Reminder> = {}) => rem(id, { at, target: { kind: 'card', id: 'k1' }, ...over })
    const list = [
      card('later', NOW + 5000),
      card('sooner', NOW + 1000),
      card('done', NOW + 10, { done: { at: NOW, how: 'done' } }),
      rem('elsewhere', { at: NOW + 1, target: { kind: 'card', id: 'k2' } })
    ]
    expect(cardReminder(list, 'k1')?.id).toBe('sooner')
    expect(cardReminder(list, 'nope')).toBeNull()
    expect(cardReminder([], 'k1')).toBeNull()
  })
})

describe('cardReminderView', () => {
  it('is none for no reminder', () => {
    expect(cardReminderView(null, NOW, 'UTC')).toEqual({ kind: 'none' })
  })

  it('is set with the label, not due before it fires', () => {
    const r = rem('a', { at: NOW + 24 * 3_600_000 })
    expect(cardReminderView(r, NOW, 'UTC')).toEqual({ kind: 'set', label: reminderWhen(r, NOW, 'UTC'), due: false })
  })

  it('is due once fired', () => {
    const r = rem('a', { at: NOW - 60_000, firedAt: NOW - 60_000 })
    expect(cardReminderView(r, NOW, 'UTC')).toEqual({ kind: 'set', label: reminderWhen(r, NOW, 'UTC'), due: true })
    expect(cardReminderView(r, NOW, 'UTC')).toMatchObject({ label: expect.stringContaining('Due since') })
  })
})
