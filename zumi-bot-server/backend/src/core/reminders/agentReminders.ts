import { dayAt } from '@zumibot/shared/dayAt'
import type { ReminderTarget } from '@zumibot/shared/reminders'
import type { RemindFields } from '../todos/todoTools'
import type { ReminderService } from './reminderService'

/** What the agent's `remind` tool reaches: the reminder it set, and the sentence the agent reads back. */
export interface TodoReminders {
  add(chatId: string, agent: string, call: RemindFields): Promise<{ text: string; at: number; answer: string }>
}

export const CARD_GONE = 'That card is done or gone'

export interface AgentRemindersDeps {
  reminders: Pick<ReminderService, 'add'>
  /** The page's zone (settings), else the server's. */
  timeZone(): Promise<string>
  /** The board's open card ids: a card target must be one, as for reminders:add. */
  openCardIds(): Promise<Set<string>>
  now(): number
}

/**
 * An agent's `remind` (docs/architecture/reminders.md): the calling chat is the target, or the card it names. `when` is read
 * apart from the text, as the menus send it, so time words in the text stay text.
 */
export function agentReminders(d: AgentRemindersDeps): TodoReminders {
  return {
    async add(chatId, agent, call) {
      let target: ReminderTarget = { kind: 'chat', chatId }
      if (call.cardId !== undefined) {
        if (!(await d.openCardIds()).has(call.cardId)) throw new Error(CARD_GONE)
        target = { kind: 'card', id: call.cardId }
      }
      const timeZone = await d.timeZone()
      const r = await d.reminders.add({ rest: call.text, when: call.when, timeZone, target, via: 'agent', setBy: agent })
      const answer = `Reminder set for ${dayAt(r.at, d.now(), timeZone)} (${timeZone}): ${r.text}. ZumiBot notifies the user then on every device, even after this chat ends; tell the user that time.`
      return { text: r.text, at: r.at, answer }
    }
  }
}
