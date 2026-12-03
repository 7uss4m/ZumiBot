import { safeUrl, type Dialect } from '@zumibot/shared/channelText'
import {
  FIRED_ACTS,
  LIST_ACTS,
  REMINDER_LIST_MAX,
  REMINDER_REPLY,
  remindedLine,
  reminderFiredText,
  reminderLineText,
  reminderToken,
  remindUsage,
  snoozedLine,
  type ReminderAct
} from '@zumibot/shared/channelReminders'
import { INBOX } from '@zumibot/shared/appPaths'
import {
  REMINDER_GONE,
  isOpen,
  isRemindRefusal,
  reminderPath,
  type Reminder,
  type ReminderTarget,
  type SnoozePreset
} from '@zumibot/shared/reminders'
import type { Button, ButtonPress, ChannelAdapter, OutText } from './adapter'

// Reminders on a channel: the fired message with its buttons, and what a press does. The buttons carry `r:<id>:<act>` tokens
// (shared/channelReminders.ts), not the in-memory ButtonTokens, so they survive a restart. Ids only in logs, never the text.
// See docs/architecture/reminders.md.

export interface ChannelRemindersDep {
  get(id: string): Reminder | null
  list(): Reminder[]
  add(o: { rest: string; timeZone: string; target: ReminderTarget; via: 'channel' }): Promise<Reminder>
  snooze(id: string, how: SnoozePreset, timeZone: string): Promise<Reminder>
  done(id: string): Promise<void>
  cancel(id: string): Promise<void>
}

export interface ChannelRemindersDeps {
  /** Null once the channel is closed. */
  adapter(): ChannelAdapter | null
  dialect: Dialect
  /** '/' or '!' */
  prefix: string
  reminders: ChannelRemindersDep
  timeZone(): Promise<string>
  /** The app's public address for a path; null in Local mode. */
  appUrl(path: string): string | null
  scrub(text: string): string
  now(): number
  log(line: string): void
}

export class ChannelReminders {
  constructor(private readonly d: ChannelRemindersDeps) {}

  private plain(text: string): OutText {
    return { html: this.d.dialect.escape(text), plain: text }
  }

  /** The fired message. False with no adapter. Not remembered: a reply to it is an ordinary message to the current chat. */
  async send(conv: string, r: Reminder): Promise<boolean> {
    const a = this.d.adapter()
    if (!a) return false
    const text = reminderFiredText({ ...r, text: this.d.scrub(r.text) }, this.d.appUrl(reminderPath(r.target)), this.d.dialect)
    const buttons: Button[] = []
    for (const { label, act } of FIRED_ACTS) {
      const token = reminderToken(r.id, act)
      if (token !== null) buttons.push({ label, token })
    }
    // One token that does not fit drops every button: half a row would read as a bug.
    await a.send(conv, text, buttons.length === FIRED_ACTS.length ? { buttons: [buttons] } : undefined)
    return true
  }

  /** `/remind <rest>`: the service parses the time and its own sentences explain a refusal. */
  async add(conv: string, rest: string, target: ReminderTarget): Promise<void> {
    const a = this.d.adapter()
    if (!a) return
    if (rest === '') return void (await a.send(conv, this.plain(remindUsage(this.d.prefix))))
    let line: string
    try {
      const tz = await this.d.timeZone()
      const r = await this.d.reminders.add({ rest, timeZone: tz, target, via: 'channel' })
      line = remindedLine(r.at, this.d.scrub(r.text), this.d.now(), tz)
    } catch (err) {
      // Only the service's own sentences are shown; any other error (a disk path) says "did not work". What the user typed stays out of the log.
      this.d.log('channels: /remind refused')
      line = err instanceof Error && isRemindRefusal(err.message) ? err.message : REMINDER_REPLY.failed
    }
    await a.send(conv, this.plain(line))
  }

  /** `/reminders`: the open ones, soonest first, one message each with Done and Cancel. Call it on the send queue so the rows stay together. */
  async list(conv: string): Promise<void> {
    const a = this.d.adapter()
    if (!a) return
    const open = this.d.reminders.list().filter(isOpen)
    if (open.length === 0) return void (await a.send(conv, this.plain(REMINDER_REPLY.none)))
    const shown = open.slice(0, REMINDER_LIST_MAX)
    const n = open.length
    // Before the head line: a failure here sends no head with no rows after it, and never rejects the send queue.
    let tz: string
    try {
      tz = await this.d.timeZone()
    } catch {
      this.d.log('channels: /reminders could not read the time zone')
      return void (await a.send(conv, this.plain(REMINDER_REPLY.failed)).catch(() => undefined))
    }
    await a.send(
      conv,
      this.plain(
        n > REMINDER_LIST_MAX
          ? `You have ${n} open reminders, the next ${REMINDER_LIST_MAX}:`
          : `You have ${n} open reminder${n === 1 ? '' : 's'}:`
      )
    )
    const now = this.d.now()
    for (const r of shown) {
      try {
        const buttons: Button[] = []
        for (const { label, act } of LIST_ACTS) {
          const token = reminderToken(r.id, act)
          if (token !== null) buttons.push({ label, token })
        }
        const text = reminderLineText({ ...r, text: this.d.scrub(r.text) }, now, tz, this.d.dialect)
        await a.send(conv, text, buttons.length === LIST_ACTS.length ? { buttons: [buttons] } : undefined)
      } catch {
        this.d.log(`channels: reminder row not sent ${r.id}`)
      }
    }
    const more = n - shown.length
    if (more > 0) {
      const link = this.d.appUrl(INBOX)
      const url = link !== null ? safeUrl(link) : null
      await a
        .send(conv, this.plain(`${more} more in the Inbox.${url ? `\nOpen: ${url}` : ''}`))
        .catch(() => this.d.log('channels: reminder row not sent'))
    }
  }

  async press(p: ButtonPress, t: { id: string; act: ReminderAct }): Promise<void> {
    const a = this.d.adapter()
    if (!a) return
    // Acknowledged first, with no text: Telegram wants the answer fast.
    if (!p.direct) return a.ackPress(p, REMINDER_REPLY.stale)
    await a.ackPress(p)
    const clear = async (): Promise<void> => {
      if (p.msg) await a.clearButtons(p.conv, p.msg).catch(() => undefined)
    }
    const say = async (line: string): Promise<void> => void (await a.send(p.conv, this.plain(line)))
    const closed = async (line: string): Promise<void> => {
      await clear()
      await say(line)
    }
    const r = this.d.reminders.get(t.id)
    if (r === null) return closed(REMINDER_REPLY.gone)
    if (r.done !== null) return closed(r.done.how === 'cancelled' ? REMINDER_REPLY.alreadyCancelled : REMINDER_REPLY.alreadyDone)
    let reply: string
    try {
      if (t.act === 'done') {
        await this.d.reminders.done(t.id)
        reply = REMINDER_REPLY.done
      } else if (t.act === 'cancel') {
        await this.d.reminders.cancel(t.id)
        reply = REMINDER_REPLY.cancelled
      } else {
        const tz = await this.d.timeZone()
        const next = await this.d.reminders.snooze(t.id, t.act, tz)
        reply = snoozedLine(next.at, this.d.now(), tz)
      }
    } catch (err) {
      // Closed between the read and the act: the same answer as a late press.
      if (err instanceof Error && err.message === REMINDER_GONE) return closed(REMINDER_REPLY.alreadyDone)
      this.d.log(`channels: reminder press failed for ${t.id}`)
      // The buttons stay, so the user can try again.
      await say(REMINDER_REPLY.failed).catch(() => undefined)
      return
    }
    await clear()
    await say(reply)
  }
}
