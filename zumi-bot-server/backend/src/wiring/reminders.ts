import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isPrivateChat } from '@zumibot/shared/privateChat'
import type { Reminder } from '@zumibot/shared/reminders'
import type { NotifyService } from '../core/notify/notifyService'
import { REMINDERS_FILE, ReminderStore } from '../core/reminders/reminderStore'
import { ReminderService } from '../core/reminders/reminderService'
import type { ChatStore } from '../core/store/chatStore'
import type { WiringContext } from './context'

export interface RemindersNeeds {
  notify: Pick<NotifyService, 'reminder'>
  chats: Pick<ChatStore, 'get'>
}

/** `/remind` (docs/architecture/reminders.md): the store, loaded now, and the service. Its timer starts at `recover()`. */
export async function wireReminders(ctx: Pick<WiringContext, 'dataDir' | 'broadcast'>, needs: RemindersNeeds) {
  const log = (line: string): void => console.error(line)
  const store = new ReminderStore(join(ctx.dataDir, REMINDERS_FILE), { log })
  // A read error other than a missing file throws here, so start-up fails loudly instead of running on an empty list.
  await store.load()
  // The service only catches a sync throw; an async rejection from the notifier must not become an unhandled one. The id only.
  const deliver = (r: Reminder): void => {
    const fail = (): void => log(`reminders: delivery failed for ${r.id}`)
    try {
      void Promise.resolve(needs.notify.reminder(r)).catch(fail)
    } catch {
      fail()
    }
  }
  const reminders = new ReminderService({
    store,
    deliver,
    isPrivate: async (id) => isPrivateChat(await needs.chats.get(id)),
    // An empty payload: a reminder's text never rides an event, the tab asks reminders:list.
    changed: () => ctx.broadcast({ event: 'reminders:changed', payload: {} }),
    now: Date.now,
    newId: randomUUID,
    log
  })
  return { reminders }
}
