// The composer's `/remind` line: when it would remind, read as the server will read it (docs/architecture/reminders.md).
import {
  REMIND_ERRORS,
  REMINDER_TEXT_MAX,
  isOpen,
  parseRemind,
  remindRest,
  reminderWhen,
  type Reminder,
  type SnoozePreset
} from '@zumibot/shared/reminders'
import { dayAt } from './limitNotice'

export const REMIND_HINT = 'Say when, then what: /remind tomorrow 9am check the PR'
export const REMIND_FILES = 'A reminder cannot carry files'
export const REMIND_PICKS = 'A reminder cannot carry picked elements'

/** What the line under the box says while the text is a `/remind`: when it fires, or why it cannot. Null for any other text. */
export function remindPreview(text: string, now: number, timeZone: string): { text: string; error: boolean } | null {
  const rest = remindRest(text)
  if (rest === null) return null
  // Just typed: a hint, not yet a mistake.
  if (rest === '') return { text: REMIND_HINT, error: false }
  const r = parseRemind(rest, now, timeZone)
  if ('error' in r) return { text: r.error, error: true }
  return { text: `Reminds you ${dayAt(r.at, now, timeZone)}`, error: false }
}

/** Why Send must not go with this `/remind` (shown as the box's notice), else null; null for any other text too. */
export function remindSendError(text: string, now: number, timeZone: string): string | null {
  const p = remindPreview(text, now, timeZone)
  if (p === null) return null
  if (p.error) return p.text
  return remindRest(text) === '' ? REMIND_ERRORS.noTime : null
}

/** The Snooze menu's words, one per preset. */
export const SNOOZE_LABELS: Record<SnoozePreset, string> = {
  '20m': 'In 20 min',
  '1h': 'In 1 hour',
  '3h': 'In 3 hours',
  tomorrow: 'Tomorrow 9:00',
  'next-week': 'Next Monday 9:00'
}

/** The Reminders section's rows: open and not yet fired, soonest first (a tie by id, so the order never flickers). */
export function upcoming(list: readonly Reminder[]): Reminder[] {
  return list.filter((r) => isOpen(r) && r.firedAt === null).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// Moved to shared (the channels use it too); re-exported so frontend imports stay.
export { reminderWhen } from '@zumibot/shared/reminders'

const byWhen = (a: Reminder, b: Reminder): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** A message reminder's default text: its first non-empty line, cut to the cap; a message with no text (an attachment) gets a stand-in. */
export function messageReminderText(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '')
  return line === undefined ? 'Check this message' : line.trim().slice(0, REMINDER_TEXT_MAX)
}

/** The line under the menu's Custom box: when it reminds (the time words alone, the default text follows), or why it cannot. Null while empty. */
export function customTimeLine(value: string, now: number, timeZone: string): { text: string; error: boolean } | null {
  if (value.trim() === '') return null
  return remindPreview(`/remind ${value.trim()} x`, now, timeZone)
}

/** The open reminders on this chat's items, the soonest per item (a chip under a message shows one). */
export function remindersByItem(list: readonly Reminder[], chatId: string): Map<string, Reminder> {
  const out = new Map<string, Reminder>()
  for (const r of [...list].sort(byWhen)) {
    if (!isOpen(r) || r.target.kind !== 'chat' || r.target.chatId !== chatId || r.target.itemId === undefined) continue
    if (!out.has(r.target.itemId)) out.set(r.target.itemId, r)
  }
  return out
}

/** The soonest open reminder on a card, or null. */
export function cardReminder(list: readonly Reminder[], cardId: string): Reminder | null {
  return [...list].sort(byWhen).find((r) => isOpen(r) && r.target.kind === 'card' && r.target.id === cardId) ?? null
}

/** What a card's bell slot shows: nothing set (the bell), or the chip's words; `due` once it fired (it waits in the Inbox). */
export function cardReminderView(
  r: Reminder | null,
  now: number,
  tz: string
): { kind: 'none' } | { kind: 'set'; label: string; due: boolean } {
  if (r === null) return { kind: 'none' }
  return { kind: 'set', label: reminderWhen(r, now, tz), due: r.firedAt !== null }
}
