import { MESSAGE_NOT_FOUND } from '../../core/workflows/workflowMessages'
import { bool, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type InboxHandlerDeps = Pick<HandlerDeps, 'inbox' | 'inboxChanged' | 'nightShift'>

/** The inbox:* RPC methods: the Inbox's Messages and Night Shift reports. */
export function createInboxHandlers(d: InboxHandlerDeps): AreaHandlers {
  // A report's id is not a message's: the message store first, then the night shift's, only when the first did not know the id.
  const reportFallback = async (message: () => Promise<void>, report: () => Promise<void> | undefined): Promise<void> => {
    try {
      await message()
    } catch (e) {
      const next = e instanceof Error && e.message === MESSAGE_NOT_FOUND ? report() : undefined
      if (!next) throw e
      await next
    }
  }
  return {
    'inbox:messages': async () => {
      const list = await d.inbox.list()
      return d.nightShift ? { ...list, reports: await d.nightShift.reports() } : list
    },
    'inbox:archive': async (id, on) => {
      const mid = str(id, 'id'),
        archived = bool(on, 'on')
      await reportFallback(
        () => d.inbox.setArchived(mid, archived),
        () => d.nightShift?.setArchived(mid, archived)
      )
      d.inboxChanged()
    },
    'inbox:remove': async (id) => {
      const mid = str(id, 'id')
      await reportFallback(
        () => d.inbox.remove(mid),
        () => d.nightShift?.remove(mid)
      )
      d.inboxChanged()
    },
    'inbox:restore': async (id) => {
      const mid = str(id, 'id')
      await reportFallback(
        () => d.inbox.restore(mid),
        () => d.nightShift?.restore(mid)
      )
      d.inboxChanged()
    },
    'inbox:seen': async (at) => {
      if (typeof at !== 'number' || !Number.isFinite(at)) throw new TypeError('at must be a number')
      // A client clock ahead of the server's must never mark later messages seen in advance.
      await d.inbox.markSeen(Math.min(at, Date.now()))
      d.inboxChanged()
    }
  }
}
