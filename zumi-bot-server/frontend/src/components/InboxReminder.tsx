import { useState } from 'react'
import { SNOOZE_PRESETS, type Reminder, type SnoozePreset } from '@zumibot/shared/reminders'
import { api } from '../api'
import { errorMessage } from '../errors'
import { browserZone } from '../state/later'
import { SNOOZE_LABELS, reminderWhen } from '../state/reminders'

interface Props {
  reminder: Reminder
  now: number
  /** Open the chat a chat-target reminder points at. */
  onOpenChat: (chatId: string) => void
  /** Open the card a card-target reminder points at. */
  onOpenTodo: (todoId: string) => void
  /** A failed press broadcasts nothing: ask for the fresh list, so a reminder gone elsewhere leaves. */
  onReload: () => void
}

/** One fired reminder in Waiting: Done, Snooze ▾ (five presets) and, for a chat or card target, Open. A failure shows on the row. */
export function InboxReminder({ reminder, now, onOpenChat, onOpenTodo, onReload }: Props) {
  const [menu, setMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Kept after a success: the row stays until `reminders:changed` refetches, and a second press would hit a closed reminder.
  const run = async (send: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await send()
      setMenu(false)
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
      onReload()
    }
  }
  const target = reminder.target
  return (
    <article className="inbox-card inbox-reminder" data-testid="inbox-reminder" data-key={`reminder:${reminder.id}`}>
      <header className="inbox-card-head">
        <span className="inbox-head-source">
          <span className="inbox-av" aria-hidden="true">
            ⏰
          </span>
          <span className="inbox-card-where">
            <b>Reminder</b> · <span className="inbox-card-age">{reminderWhen(reminder, now, browserZone())}</span>
          </span>
        </span>
      </header>
      <p className="inbox-reminder-text" data-testid="reminder-text">
        {reminder.text}
      </p>
      <div className="inbox-reminder-actions">
        <button
          type="button"
          className="btn small primary"
          data-testid="reminder-done"
          disabled={busy}
          onClick={() => void run(() => api.reminders.done(reminder.id))}
        >
          Done
        </button>
        <button
          type="button"
          className="btn small"
          data-testid="reminder-snooze"
          aria-expanded={menu}
          aria-haspopup="menu"
          disabled={busy}
          onClick={() => setMenu((m) => !m)}
        >
          Snooze ▾
        </button>
        {(target.kind === 'chat' || target.kind === 'card') && (
          <button
            type="button"
            className="btn small ghost"
            data-testid="reminder-open"
            onClick={() => (target.kind === 'chat' ? onOpenChat(target.chatId) : onOpenTodo(target.id))}
          >
            Open
          </button>
        )}
      </div>
      {menu && (
        <div className="inbox-reminder-menu" role="menu" data-testid="reminder-snooze-menu">
          {SNOOZE_PRESETS.map((p: SnoozePreset) => (
            <button
              key={p}
              type="button"
              role="menuitem"
              className="inbox-reminder-pick"
              data-testid={`reminder-snooze-${p}`}
              disabled={busy}
              onClick={() => void run(() => api.reminders.snooze(reminder.id, p, browserZone()))}
            >
              {SNOOZE_LABELS[p]}
            </button>
          ))}
        </div>
      )}
      {error !== null && (
        <p className="inbox-error" data-testid="inbox-error" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}
