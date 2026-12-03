// Reminders on a chat channel: the button tokens, the fired message and the reply sentences. Pure.
// See docs/architecture/reminders.md.
import { safeUrl, type ChannelPart, type Dialect } from './channelText'
import { dayAt } from './dayAt'
import { reminderWhen, type Reminder } from './reminders'

export type ReminderAct = 'done' | 'cancel' | '20m' | '1h' | 'tomorrow'
const ACTS: readonly ReminderAct[] = ['done', 'cancel', '20m', '1h', 'tomorrow']

/** Telegram's `callback_data` limit, in bytes; Slack's button value takes far more. */
export const REMINDER_TOKEN_MAX = 64
/** A reminder id is a UUID (36), so `r:<id>:tomorrow` is 47 bytes; anything past 48 would not fit with the longest act. */
const ID_RE = /^[A-Za-z0-9-]{1,48}$/

/** `r:<id>:<act>`, or null when the id is not one a token can carry or the token would not fit. */
export function reminderToken(id: string, act: ReminderAct): string | null {
  if (!ID_RE.test(id)) return null
  const t = `r:${id}:${act}`
  return new TextEncoder().encode(t).length > REMINDER_TOKEN_MAX ? null : t
}

export function parseReminderToken(s: string): { id: string; act: ReminderAct } | null {
  const parts = s.split(':')
  if (parts.length !== 3 || parts[0] !== 'r') return null
  const [, id, act] = parts as [string, string, string]
  if (!ID_RE.test(id) || !ACTS.includes(act as ReminderAct)) return null
  return { id, act: act as ReminderAct }
}

/** The one source of the buttons' labels. */
export const FIRED_ACTS: { label: string; act: ReminderAct }[] = [
  { label: 'Done', act: 'done' },
  { label: '20 min', act: '20m' },
  { label: '1 hour', act: '1h' },
  { label: 'Tomorrow', act: 'tomorrow' }
]
export const LIST_ACTS: { label: string; act: ReminderAct }[] = [
  { label: 'Done', act: 'done' },
  { label: 'Cancel', act: 'cancel' }
]
/** `/reminders` shows this many; the rest stays in the Inbox. */
export const REMINDER_LIST_MAX = 10

const LATE_LINE = 'Late: ZumiBot was off when it came due.'

/** The fired message: the text, a Late line when the server was down past it, and an Open link when the app has a public address. */
export function reminderFiredText(r: Reminder, link: string | null, d: Dialect): ChannelPart {
  const url = link !== null ? safeUrl(link) : null
  const head = `⏰ ${r.text}`
  return {
    html: [d.escape(head), ...(r.late ? [d.escape(LATE_LINE)] : []), ...(url ? [d.link(url, 'Open')] : [])].join('\n'),
    plain: [head, ...(r.late ? [LATE_LINE] : []), ...(url ? [`Open: ${url}`] : [])].join('\n')
  }
}

/** One row of `/reminders`: when, in bold, then the text. */
export function reminderLineText(r: Reminder, now: number, tz: string, d: Dialect): ChannelPart {
  const when = reminderWhen(r, now, tz)
  return { html: `${d.bold(d.escape(when))}\n${d.escape(r.text)}`, plain: `${when}\n${r.text}` }
}

export const REMINDER_REPLY = {
  done: 'Done',
  cancelled: 'Cancelled',
  alreadyDone: 'Already done',
  alreadyCancelled: 'Already cancelled',
  gone: 'That reminder is gone',
  failed: 'That did not work.',
  none: 'No open reminders.',
  directOnly: 'Reminders are listed in your direct chat with the bot.',
  stale: 'That button is no longer active.'
} as const

export const snoozedLine = (at: number, now: number, tz: string): string => `Snoozed until ${dayAt(at, now, tz)}`
export const remindedLine = (at: number, text: string, now: number, tz: string): string => `Reminding you ${dayAt(at, now, tz)}: ${text}`
export const remindUsage = (prefix: string): string => `Say when, then what: ${prefix}remind tomorrow 9am check the PR`
