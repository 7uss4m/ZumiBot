import { displayName } from '@zumibot/shared/agentName'
import type { Dialect } from '@zumibot/shared/channelText'
import { shiftHeadText, shiftLineText } from '@zumibot/shared/channelText'
import type { ShiftOutcome } from '@zumibot/shared/nightShift'
import { agentAssignee, statusOf, type TodoItem } from '@zumibot/shared/todos'
import type { NotifyShiftReport } from '../notify/notifyService'
import type { Button, ButtonPress, ChannelAdapter, OutText } from './adapter'
import type { ButtonAction, ButtonTokens } from './buttons'

// The morning report on a channel: a head message, then one message per card that needs the user, with Approve and Retry
// where they apply. A press re-reads the card and refuses with a sentence when it moved; a reply to a line goes to that
// card's agent. Only the user's own press acts, and Approve only moves the card to Done: it never merges anything.
// See docs/architecture/night-shift.md, Telegram and Slack.

export type ShiftAction = Extract<ButtonAction, { kind: 'shift' }>

export interface ShiftCardsDep {
  /** The live card, or null when the board no longer holds it. */
  card(id: string): Promise<TodoItem | null>
  approve(id: string): Promise<void>
  retry(id: string): Promise<void>
  reply(id: string, text: string): Promise<void>
}

export interface ShiftDeps {
  adapter(): ChannelAdapter | null
  dialect: Dialect
  buttons: ButtonTokens
  cards: ShiftCardsDep
  /** A report line belongs to a card: a reply to it routes there. */
  remember(conv: string, msg: string, todoId: string): Promise<void>
  scrub(text: string): string
  log(line: string): void
}

export const REMOVED = 'Card removed'
export const ALREADY_DONE = 'Already done'
export const CHANGED = 'The card changed since the report'
export const EXPIRED = 'This button expired. Open the report in the app.'
export const SHIFT_LINES_MAX = 15 // the outbox sends about one a second: a long report is cut, the rest stays in the Inbox
const REPLY_ERROR_MAX = 500
const BUTTONS_FOR: Partial<Record<ShiftOutcome, ShiftAction['act'][]>> = { review: ['approve', 'retry'], failed: ['retry'] }
const LABEL = { approve: 'Approve', retry: 'Retry' } as const
const DONE_LINE = { approve: '✓ Approved', retry: '↻ Retrying' } as const

/** What the card's status must still be for the line to be acted on: a failed line is any card not parked elsewhere. */
const stillShown = (shown: ShiftOutcome, item: TodoItem): boolean => {
  const s = statusOf(item)
  return shown === 'review' ? s === 'review' : s !== 'review' && s !== 'blocked' && s !== 'done'
}

export class ChannelShift {
  // In memory, like the tokens: what a line showed, to refuse a press after the card moved. Missing: no check beyond the live card.
  private lines = new Map<string, { outcome: ShiftOutcome; text: OutText }>()

  constructor(private readonly d: ShiftDeps) {}

  private plain(text: string): OutText {
    return { html: this.d.dialect.escape(text), plain: text }
  }

  /** The head, then the lines. False when nothing could go (no adapter). A line that fails to send is logged, never stops the rest. */
  async send(conv: string, r: NotifyShiftReport): Promise<boolean> {
    const a = this.d.adapter()
    if (!a) return false
    await a.send(conv, shiftHeadText(r.entry, r.url, this.d.dialect))
    const shown = r.lines.slice(0, SHIFT_LINES_MAX)
    for (const l of shown) {
      try {
        const text = shiftLineText(l, this.d.dialect, r.url)
        const group = `shift:${r.entry.id}:${l.todoId}`
        const buttons: Button[] = (BUTTONS_FOR[l.outcome] ?? []).map((act) => ({
          label: LABEL[act],
          token: this.d.buttons.issue(conv, group, { kind: 'shift', todoId: l.todoId, act }, true)
        }))
        const id = await a.send(conv, text, buttons.length > 0 ? { buttons: [buttons] } : undefined)
        if (id === '') continue
        this.lines.set(`${conv}\0${id}`, { outcome: l.outcome, text })
        await this.d.remember(conv, id, l.todoId)
      } catch {
        this.d.log('channels: a Night Shift report line was not sent')
      }
    }
    const more = r.lines.length - shown.length
    if (more > 0)
      await a
        .send(conv, this.plain(`${more} more cards in the report.${r.url ? ` ${r.url}` : ''}`))
        .catch(() => this.d.log('channels: a Night Shift report line was not sent'))
    return true
  }

  /** A press of Approve or Retry, checked against the live card. */
  async press(p: ButtonPress, action: ShiftAction): Promise<void> {
    const a = this.d.adapter()
    if (!a) return
    const refuse = async (sentence: string): Promise<void> => {
      await a.ackPress(p, sentence)
      // The line is stale: its other button must not look alive.
      if (p.msg) await a.clearButtons(p.conv, p.msg).catch(() => undefined)
    }
    let item: TodoItem | null
    try {
      item = await this.d.cards.card(action.todoId)
    } catch {
      item = null
    }
    if (!item || item.removed !== null) return refuse(REMOVED)
    if (item.done !== null) return refuse(ALREADY_DONE)
    const line = p.msg ? this.lines.get(`${p.conv}\0${p.msg}`) : undefined
    if (line && !stillShown(line.outcome, item)) return refuse(CHANGED)
    // Acknowledged first: a Retry can take seconds, and Telegram expects the answer quickly.
    await a.ackPress(p)
    try {
      if (action.act === 'approve') await this.d.cards.approve(action.todoId)
      else await this.d.cards.retry(action.todoId)
    } catch (err) {
      await a.send(p.conv, this.plain(this.d.scrub(err instanceof Error ? err.message : 'That did not work.').slice(0, REPLY_ERROR_MAX)))
      // The press burned the line's tokens: buttons left on it would only read as expired.
      if (p.msg) await a.clearButtons(p.conv, p.msg).catch(() => undefined)
      return
    }
    if (!p.msg) return
    const text = line?.text ?? this.plain(item.text)
    const edited: OutText = {
      html: `${text.html}\n${this.d.dialect.escape(DONE_LINE[action.act])}`,
      plain: `${text.plain}\n${DONE_LINE[action.act]}`
    }
    await a.edit(p.conv, p.msg, edited, null).catch(() => undefined)
  }

  /** A reply to a report line: the text goes to the card's agent. Answers "Sent to @agent", or why it could not. */
  async reply(conv: string, todoId: string, text: string): Promise<void> {
    const a = this.d.adapter()
    if (!a) return
    try {
      await this.d.cards.reply(todoId, text)
    } catch (err) {
      await a.send(conv, this.plain(this.d.scrub(err instanceof Error ? err.message : 'That did not work.').slice(0, REPLY_ERROR_MAX)))
      return
    }
    const item = await this.d.cards.card(todoId).catch(() => null)
    const agent = item ? (item.task?.agent ?? agentAssignee(item)) : null
    await a.send(conv, this.plain(agent ? `Sent to @${displayName(agent)}` : 'Sent'))
  }
}
