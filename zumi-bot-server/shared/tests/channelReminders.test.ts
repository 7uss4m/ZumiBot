import { describe, expect, it } from 'vitest'
import { SLACK, TELEGRAM } from '../src/channelText'
import {
  FIRED_ACTS,
  LIST_ACTS,
  REMINDER_LIST_MAX,
  REMINDER_REPLY,
  REMINDER_TOKEN_MAX,
  parseReminderToken,
  remindUsage,
  remindedLine,
  reminderFiredText,
  reminderLineText,
  reminderToken,
  snoozedLine,
  type ReminderAct
} from '../src/channelReminders'
import type { Reminder } from '../src/reminders'

const UUID = '123e4567-e89b-12d3-a456-426614174000'
const ACTS: ReminderAct[] = ['done', 'cancel', '20m', '1h', 'tomorrow']
const rem = (over: Partial<Reminder> = {}): Reminder => ({
  id: UUID,
  text: 'check CI',
  at: Date.UTC(2026, 11, 3, 9, 0),
  target: { kind: 'none' },
  setBy: 'user',
  via: 'composer',
  createdAt: 0,
  firedAt: null,
  late: false,
  snoozes: 0,
  done: null,
  updatedAt: 0,
  ...over
})
const NOW = Date.UTC(2026, 11, 3, 8, 0)

describe('reminderToken', () => {
  it('stays within 64 bytes for every act with a UUID id; null for an id over 48 chars or with a colon', () => {
    for (const act of ACTS) {
      const t = reminderToken(UUID, act)
      expect(t).toBe(`r:${UUID}:${act}`)
      expect(new TextEncoder().encode(t!).length).toBeLessThanOrEqual(REMINDER_TOKEN_MAX)
    }
    expect(reminderToken('a'.repeat(49), 'done')).toBeNull()
    expect(reminderToken('a:b', 'done')).toBeNull()
    expect(reminderToken('', 'done')).toBeNull()
    expect(reminderToken('é', 'done')).toBeNull()
  })
})

describe('parseReminderToken', () => {
  it('round-trips the five acts; null for r:x:3h, r:x:next-week, a missing act, an extra part and other text', () => {
    for (const act of ACTS) expect(parseReminderToken(reminderToken(UUID, act)!)).toEqual({ id: UUID, act })
    expect(parseReminderToken('r:x:3h')).toBeNull()
    expect(parseReminderToken('r:x:next-week')).toBeNull()
    expect(parseReminderToken('r:x')).toBeNull()
    expect(parseReminderToken('r:x:done:y')).toBeNull()
    expect(parseReminderToken('hello')).toBeNull()
    expect(parseReminderToken('s:x:done')).toBeNull()
    expect(parseReminderToken(`r:${'a'.repeat(49)}:done`)).toBeNull()
  })
})

describe('act tables', () => {
  it('are the exact ones', () => {
    expect(FIRED_ACTS).toEqual([
      { label: 'Done', act: 'done' },
      { label: '20 min', act: '20m' },
      { label: '1 hour', act: '1h' },
      { label: 'Tomorrow', act: 'tomorrow' }
    ])
    expect(LIST_ACTS).toEqual([
      { label: 'Done', act: 'done' },
      { label: 'Cancel', act: 'cancel' }
    ])
    expect(REMINDER_LIST_MAX).toBe(10)
  })
})

describe('reminderFiredText', () => {
  it('⏰ text; a late one adds the Late line; a link adds Open (Telegram <a>, Slack <url|Open>); no link, no Open; a javascript: link is dropped; Slack escapes < > & only, and * stays', () => {
    expect(reminderFiredText(rem(), null, TELEGRAM)).toEqual({ html: '⏰ check CI', plain: '⏰ check CI' })
    const late = reminderFiredText(rem({ late: true }), null, TELEGRAM)
    expect(late.plain).toBe('⏰ check CI\nLate: ZumiBot was off when it came due.')
    expect(late.html).toBe('⏰ check CI\nLate: ZumiBot was off when it came due.')
    const tg = reminderFiredText(rem(), 'https://z.example/chat/c1', TELEGRAM)
    expect(tg.html).toBe('⏰ check CI\n<a href="https://z.example/chat/c1">Open</a>')
    expect(tg.plain).toBe('⏰ check CI\nOpen: https://z.example/chat/c1')
    expect(reminderFiredText(rem(), 'https://z.example/x', SLACK).html).toBe('⏰ check CI\n<https://z.example/x|Open>')
    const both = reminderFiredText(rem({ late: true }), 'https://z.example/x', TELEGRAM)
    expect(both.plain.split('\n')).toEqual(['⏰ check CI', 'Late: ZumiBot was off when it came due.', 'Open: https://z.example/x'])
    expect(reminderFiredText(rem(), 'javascript:alert(1)', TELEGRAM).html).not.toContain('Open')
    expect(reminderFiredText(rem(), 'javascript:alert(1)', TELEGRAM).plain).not.toContain('Open')
    const esc = reminderFiredText(rem({ text: '<b>a</b> & *x*' }), null, TELEGRAM)
    expect(esc.html).toBe('⏰ &lt;b&gt;a&lt;/b&gt; &amp; *x*')
    expect(esc.plain).toBe('⏰ <b>a</b> & *x*')
  })
})

describe('reminderLineText', () => {
  it('shows the when in bold and the text under it; a fired reminder reads Due since', () => {
    const r = rem({ at: Date.UTC(2026, 11, 4, 9, 0), text: 'a < b' })
    expect(reminderLineText(r, NOW, 'UTC', TELEGRAM)).toEqual({
      html: '<b>Tomorrow at 09:00</b>\na &lt; b',
      plain: 'Tomorrow at 09:00\na < b'
    })
    expect(reminderLineText(r, NOW, 'UTC', SLACK).html).toBe('*Tomorrow at 09:00*\na &lt; b')
    const fired = rem({ at: Date.UTC(2026, 11, 3, 7, 0), firedAt: Date.UTC(2026, 11, 3, 7, 0) })
    expect(reminderLineText(fired, NOW, 'UTC', TELEGRAM).plain).toBe('Due since 07:00\ncheck CI')
  })
})

describe('reply strings', () => {
  it('are the exact ones', () => {
    expect(snoozedLine(Date.UTC(2026, 11, 4, 9, 0), NOW, 'UTC')).toBe('Snoozed until tomorrow at 09:00')
    expect(remindedLine(Date.UTC(2026, 11, 3, 9, 0), 'check the PR', NOW, 'UTC')).toBe('Reminding you today at 09:00: check the PR')
    expect(remindUsage('!')).toBe('Say when, then what: !remind tomorrow 9am check the PR')
    expect(REMINDER_REPLY).toMatchObject({
      done: 'Done',
      cancelled: 'Cancelled',
      alreadyDone: 'Already done',
      alreadyCancelled: 'Already cancelled',
      gone: 'That reminder is gone',
      failed: 'That did not work.'
    })
  })
})
