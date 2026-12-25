import { CHAT_PREFIX, INBOX, TODOS } from './appPaths'
import { dayAt } from './dayAt'
import { LATER_ERRORS, readClock, readWhen } from './later'
import { wallClock, zonedToUtc } from './schedule'

export const REMINDER_TEXT_MAX = 300
export const REMINDER_OPEN_MAX = 200
export const REMINDER_MAX_MS = 365 * 86_400_000
export const REMINDER_TOMBSTONE_MS = 30 * 86_400_000
export const REMINDER_LATE_MS = 120_000
export const REMINDER_BODY_MAX = 140
export const REMIND_DEFAULT_HOUR = 9

export const REMIND_NAME = 'remind'
export const REMIND_DESCRIPTION = 'Get a reminder at a set time: /remind tomorrow 9am check the PR'

export const REMIND_ERRORS = {
  noTime: 'Say when: in 20m, 5pm, tomorrow 9am or dec 24',
  badTime: 'That is not a time of day',
  passed: 'That time has already passed',
  noText: 'Say what to remind you about',
  tooFar: 'A reminder can be at most a year ahead',
  tooLong: 'A reminder can be at most 300 characters'
} as const

export const REMINDER_GONE = 'That reminder was already done or cancelled'
export const REMINDER_SHUTDOWN = 'Server is shutting down'
export const reminderCapText = (max: number): string => `You can have at most ${max} open reminders`

/** True for a sentence `ReminderService.add` throws on purpose, which is safe to show a user; any other error may carry a path. */
export function isRemindRefusal(message: string): boolean {
  return (
    (Object.values(REMIND_ERRORS) as string[]).includes(message) ||
    message === REMINDER_SHUTDOWN ||
    message === reminderCapText(REMINDER_OPEN_MAX)
  )
}

export type ReminderTarget = { kind: 'none' } | { kind: 'card'; id: string } | { kind: 'chat'; chatId: string; itemId?: string }

export type ReminderVia = 'composer' | 'message' | 'card' | 'channel' | 'agent' | 'inbox'
export type ReminderDoneHow = 'done' | 'cancelled' | 'target-closed'

export interface Reminder {
  id: string
  /** Set on a private chat, whose words the text may quote; kept after the chat is deleted. */
  private?: true
  /** At most 300 characters; vault-scrubbed when an agent writes it. */
  text: string
  /** Epoch ms of the next time it fires. */
  at: number
  target: ReminderTarget
  /** 'user', or the agent handle when set through the tool. */
  setBy: 'user' | string
  via: ReminderVia
  createdAt: number
  /** Set before delivery; cleared by snooze. */
  firedAt: number | null
  /** Fired after the server was down past `at`. */
  late: boolean
  snoozes: number
  done: { at: number; how: ReminderDoneHow } | null
  updatedAt: number
}

const VIAS: readonly ReminderVia[] = ['composer', 'message', 'card', 'channel', 'agent', 'inbox']
const HOWS: readonly ReminderDoneHow[] = ['done', 'cancelled', 'target-closed']

const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function isTarget(v: unknown): v is ReminderTarget {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  if (t.kind === 'none') return true
  if (t.kind === 'card') return isStr(t.id) && t.id !== ''
  if (t.kind === 'chat') return isStr(t.chatId) && t.chatId !== '' && (t.itemId === undefined || isStr(t.itemId))
  return false
}

/** A strict shape check: the store drops a record that fails it rather than trust it. */
export function isReminder(v: unknown): v is Reminder {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (!isStr(r.id) || r.id === '' || !isStr(r.text) || !isNum(r.at)) return false
  if (!isTarget(r.target) || !isStr(r.setBy) || !VIAS.includes(r.via as ReminderVia)) return false
  if (!isNum(r.createdAt) || !isNum(r.updatedAt)) return false
  if (r.firedAt !== null && !isNum(r.firedAt)) return false
  if (typeof r.late !== 'boolean' || !isNum(r.snoozes)) return false
  if (r.done === null) return true
  if (typeof r.done !== 'object' || r.done === undefined) return false
  const d = r.done as Record<string, unknown>
  return isNum(d.at) && HOWS.includes(d.how as ReminderDoneHow)
}

export const isOpen = (r: Reminder): boolean => r.done === null
/** Fired and still open: it waits in the Inbox. */
export const isDue = (r: Reminder): boolean => isOpen(r) && r.firedAt !== null

// Same boundary rule as /later: `/reminders` is another command's name.
const LEAD = new RegExp(`^/${REMIND_NAME}(?=\\s|$)`)

/** What follows a leading `/remind` (trimmed). Null when the text is not that command. */
export function remindRest(text: string): string | null {
  const m = LEAD.exec(text)
  return m ? text.slice(m[0].length).trim() : null
}

const DEFAULT_CLOCK = { h: REMIND_DEFAULT_HOUR, mi: 0 }

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
}
const MONTH_DAY = /^([a-z]+)\s+(\d{1,2})(?=\s|$)/i
const NEXT_WEEK = /^next\s+week(?=\s|$)/i
const WEEKDAY_WORD = /^(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*$/i

// The day-of-month is real in that year (Feb 30 is not).
const daysIn = (y: number, mo: number): number => new Date(Date.UTC(y, mo, 0)).getUTCDate()

// Monday 09:00 of the next week: a week from today when today is Monday.
function nextMonday(now: number, tz: string, h = REMIND_DEFAULT_HOUR): number {
  const w = wallClock(now, tz)
  const dow = new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()
  const k = (1 - dow + 7) % 7 || 7
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day + k))
  return zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, 0, tz)
}

/** `/later`'s time-first reading plus `next week` and `<mon> <day> [clock]`, with 09:00 for a day alone. */
function readWhenRemind(src: string, now: number, tz: string): { at: number; rest: string } | { error: string } {
  src = src.trimStart()
  const nw = NEXT_WEEK.exec(src)
  if (nw) return { at: nextMonday(now, tz), rest: src.slice(nw[0].length).trim() }
  const md = MONTH_DAY.exec(src)
  const mo = md ? MONTHS[md[1]!.toLowerCase()] : undefined
  if (md && mo !== undefined) {
    const day = Number(md[2])
    let rest = src.slice(md[0].length).trimStart()
    let clock = DEFAULT_CLOCK
    const c = readClock(rest)
    if (c === 'bad') return { error: LATER_ERRORS.badTime }
    if (c !== null) {
      clock = { h: c.h, mi: c.mi }
      rest = rest.slice(c.len)
    }
    const w = wallClock(now, tz)
    // Before today's date means next year; today's own date with the time gone is "passed".
    let year = w.year
    if (mo < w.month || (mo === w.month && day < w.day)) year++
    if (day < 1 || day > daysIn(year, mo)) return { error: LATER_ERRORS.badTime }
    const at = zonedToUtc(year, mo, day, clock.h, clock.mi, tz)
    if (at <= now) return { error: LATER_ERRORS.passed }
    return { at, rest: rest.trim() }
  }
  return readWhen(src, now, tz, { defaultClock: DEFAULT_CLOCK })
}

const AT_LEAD = /^at\s+/i
const when = (src: string, now: number, tz: string) => readWhenRemind(src.replace(AT_LEAD, ''), now, tz)

// What a time can start with, for the time-last scan: a time word, or a clock (`5pm`; a bare number is no time).
function startsATime(s: string): boolean {
  if (/^(?:at|in)\s/i.test(s) || NEXT_WEEK.test(s) || readClock(s) !== null) return true
  const word = /^[a-z]+/i.exec(s)?.[0].toLowerCase()
  if (!word) return false
  return word === 'today' || word === 'tomorrow' || MONTHS[word] !== undefined || WEEKDAY_WORD.test(word)
}

function mapError(e: string): string {
  const E = REMIND_ERRORS
  if (e === LATER_ERRORS.badTime) return E.badTime
  if (e === LATER_ERRORS.passed) return E.passed
  return E.noTime
}

const FIRST = /^(?:me\s+to|me|to)\s+/i

/** When the reminder fires (read in `timeZone`) and what it says, from what follows `/remind`. */
export function parseRemind(rest: string, now: number, timeZone: string): { at: number; text: string } | { error: string } {
  const src = rest.trim().replace(FIRST, '')
  // Before any scan: the time-last scan below costs more the longer the input is.
  if (src.length > REMINDER_TEXT_MAX + 64) return { error: REMIND_ERRORS.tooLong }
  let at: number | null = null
  let text = ''
  let failure: string | null = null
  // Time first. A time that reads but fails on its value (a clock of 25:00) is that error, not a missing time.
  const first = when(src, now, timeZone)
  if ('at' in first) {
    at = first.at
    text = first.rest
  } else if (first.error !== LATER_ERRORS.noTime) {
    failure = first.error
  }
  if (at === null && failure === null) {
    // Time last: a suffix from a time word to the end that reads whole. The longest one wins, so `at 5pm tomorrow` and
    // `mon 9am` are read as one time, not as `tomorrow` and `9am` with the rest left in the text.
    for (let i = 1; i < src.length; i++) {
      if (!/\s/.test(src[i - 1]!) || /\s/.test(src[i]!)) continue
      const suffix = src.slice(i)
      if (!startsATime(suffix)) continue
      const r = when(suffix, now, timeZone)
      if ('error' in r) {
        if (r.error !== LATER_ERRORS.noTime) failure ??= r.error
        continue
      }
      if (r.rest !== '') continue
      at = r.at
      text = src
        .slice(0, i)
        .trim()
        .replace(/\s+at$/i, '')
        .trim()
      break
    }
  }
  if (at === null) return { error: mapError(failure ?? LATER_ERRORS.noTime) }
  if (text === '') return { error: REMIND_ERRORS.noText }
  if (text.length > REMINDER_TEXT_MAX) return { error: REMIND_ERRORS.tooLong }
  if (at <= now) return { error: REMIND_ERRORS.passed }
  if (at - now > REMINDER_MAX_MS) return { error: REMIND_ERRORS.tooFar }
  return { at, text }
}

export type SnoozePreset = '20m' | '1h' | '3h' | 'tomorrow' | 'next-week'
/** What a preset reads as in front of the text: `/remind` parses it, so a preset reminder is added like a typed one. */
export const SNOOZE_PHRASES: Record<SnoozePreset, string> = {
  '20m': 'in 20m',
  '1h': 'in 1h',
  '3h': 'in 3h',
  tomorrow: 'tomorrow 9am',
  'next-week': 'next week'
}
export const SNOOZE_PRESETS: readonly SnoozePreset[] = ['20m', '1h', '3h', 'tomorrow', 'next-week']

/** The instant a snooze preset lands on; the day presets are 09:00 in `timeZone`. */
export function snoozeAt(p: SnoozePreset, now: number, timeZone: string): number {
  if (p === '20m') return now + 20 * 60_000
  if (p === '1h') return now + 3_600_000
  if (p === '3h') return now + 3 * 3_600_000
  if (p === 'next-week') return nextMonday(now, timeZone)
  const w = wallClock(now, timeZone)
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day + 1))
  return zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), REMIND_DEFAULT_HOUR, 0, timeZone)
}

/** "Tomorrow at 09:00", or "Due since 09:00" once fired (the time it was due, which a late one passed while the server was down). */
export function reminderWhen(r: Reminder, now: number, timeZone: string): string {
  const day = dayAt(r.at, now, timeZone)
  if (r.firedAt === null) return day.charAt(0).toUpperCase() + day.slice(1)
  // Today's own day needs no name: "today at 09:00" becomes "09:00".
  return `Due since ${day.startsWith('today at ') ? day.slice('today at '.length) : day}`
}

/** The app path a reminder points at: its chat, its card, or the Inbox when it has no target. */
export function reminderPath(t: ReminderTarget): string {
  if (t.kind === 'chat') return `${CHAT_PREFIX}${encodeURIComponent(t.chatId)}`
  if (t.kind === 'card') return `${TODOS}/${encodeURIComponent(t.id)}`
  return INBOX
}
