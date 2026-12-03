import { openTodos, emptyTodos } from '@zumibot/shared/todos'
import { SNOOZE_PRESETS, type ReminderTarget, type ReminderVia, type SnoozePreset } from '@zumibot/shared/reminders'
import { isTimeZone } from '@zumibot/shared/schedule'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

// `todos.list` is the board read: a card target must be open on it.
export type RemindersHandlerDeps = Pick<HandlerDeps, 'reminders'> & { todos: Pick<HandlerDeps['todos'], 'list'> }

const obj = (v: unknown, what: string): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError(`${what} must be an object`)
  return v as Record<string, unknown>
}

function zone(v: unknown): string {
  const tz = str(v, 'timeZone')
  if (!isTimeZone(tz)) throw new TypeError('timeZone must be a time zone')
  return tz
}

function target(v: unknown): ReminderTarget {
  const t = obj(v, 'target')
  if (t.kind === 'none') return { kind: 'none' }
  // `itemId` is the message a Remind me about this came from: without it the chip under the message never finds its reminder.
  if (t.kind === 'chat')
    return { kind: 'chat', chatId: str(t.chatId, 'chatId'), ...(t.itemId === undefined ? {} : { itemId: str(t.itemId, 'itemId') }) }
  if (t.kind === 'card') return { kind: 'card', id: str(t.id, 'id') }
  throw new TypeError('target must be none, chat or card')
}

// The ways a person sets one; `channel` and `agent` come from their own paths, never this call.
const VIAS: readonly ReminderVia[] = ['composer', 'inbox', 'message', 'card']
function via(v: unknown): ReminderVia {
  if (!VIAS.includes(v as ReminderVia)) throw new TypeError('via must be composer, inbox, message or card')
  return v as ReminderVia
}

function how(v: unknown): SnoozePreset | { when: string } {
  if (typeof v === 'string') {
    if (!(SNOOZE_PRESETS as readonly string[]).includes(v)) throw new TypeError('preset must be a snooze preset')
    return v as SnoozePreset
  }
  return { when: str(obj(v, 'snooze').when, 'when') }
}

/** The reminders:* RPC methods (docs/architecture/reminders.md). */
export function createRemindersHandlers(d: RemindersHandlerDeps): AreaHandlers {
  return {
    'reminders:list': () => d.reminders.list(),
    // `text` is what follows /remind; the service parses it. With `when` (the menus), `text` is the text alone.
    'reminders:add': async (o) => {
      const a = obj(o, 'reminder')
      const rest = str(a.text, 'text')
      const when = a.when === undefined ? undefined : str(a.when, 'when')
      const t = target(a.target)
      const v = via(a.via)
      const timeZone = zone(a.timeZone)
      // Same test as the sweep, so a card that would be closed at once is never accepted.
      if (t.kind === 'card') {
        const { items } = await d.todos.list(null)
        if (!openTodos({ ...emptyTodos(), items }).some((i) => i.id === t.id)) throw new Error('That card is done or gone')
      }
      return d.reminders.add({ rest, ...(when === undefined ? {} : { when }), target: t, via: v, timeZone })
    },
    'reminders:edit': (id, o) => {
      const a = obj(o, 'edit')
      const text = a.text === undefined ? undefined : str(a.text, 'text')
      const when = a.when === undefined ? undefined : str(a.when, 'when')
      return d.reminders.edit(str(id, 'id'), { text, when, timeZone: zone(a.timeZone) })
    },
    'reminders:snooze': (id, preset, tz) => d.reminders.snooze(str(id, 'id'), how(preset), zone(tz)),
    'reminders:done': (id) => d.reminders.done(str(id, 'id')),
    'reminders:cancel': (id) => d.reminders.cancel(str(id, 'id'))
  }
}
