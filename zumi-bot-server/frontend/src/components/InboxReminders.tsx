import { useEffect, useRef, useState } from 'react'
import type { Reminder, ReminderTarget } from '@zumibot/shared/reminders'
import { api } from '../api'
import { errorMessage } from '../errors'
import { browserZone } from '../state/later'
import { REMIND_HINT, remindPreview, remindSendError, reminderWhen, upcoming } from '../state/reminders'

interface Props {
  reminders: readonly Reminder[]
  /** Open the card a card-target reminder points at. */
  onOpenTodo: (todoId: string) => void
  /** A failed press broadcasts nothing: ask for the fresh list. */
  onReload: () => void
  /** A request to focus the New reminder box (the palette's New reminder), 0 for none: taken once, then `onFocused`. */
  focusRequest?: number
  onFocused?: () => void
}

/** The Reminders chip's section: a New reminder box, then the upcoming ones, each with Edit, Cancel and, for a card, Open. */
export function InboxReminders({ reminders, onOpenTodo, onReload, focusRequest = 0, onFocused }: Props) {
  const [value, setValue] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // Cancels sent: held until the row leaves (the refetch follows the broadcast by a moment), freed only by a failure.
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set())
  const newInput = useRef<HTMLInputElement>(null)
  // Once per request: the parent only passes it while this section shows, and clears it here, so a later visit to the
  // Inbox does not steal focus.
  useEffect(() => {
    if (focusRequest === 0) return
    newInput.current?.focus()
    onFocused?.()
  }, [focusRequest, onFocused])
  const rows = upcoming(reminders)
  const tz = browserZone()
  const now = Date.now()
  const preview = value.trim() === '' ? null : remindPreview(`/remind ${value}`, now, tz)

  const add = async (): Promise<void> => {
    const bad = remindSendError(`/remind ${value}`, now, tz)
    if (bad !== null) {
      setAddError(bad)
      return
    }
    setAdding(true)
    setAddError(null)
    try {
      await api.reminders.add({ text: value.trim(), target: { kind: 'none' }, via: 'inbox', timeZone: tz })
      setValue('')
    } catch (e) {
      setAddError(errorMessage(e))
    } finally {
      setAdding(false)
    }
  }
  const fail = (id: string, e: unknown): void => {
    setErrors((prev) => ({ ...prev, [id]: errorMessage(e) }))
    onReload()
  }
  const cancel = (id: string): void => {
    if (cancelling.has(id)) return
    setErrors(({ [id]: _old, ...rest }) => rest)
    setCancelling((prev) => new Set(prev).add(id))
    api.reminders.cancel(id).catch((e: unknown) => {
      setCancelling((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      fail(id, e)
    })
  }
  return (
    <>
      <div className="inbox-reminder-new">
        <input
          ref={newInput}
          type="text"
          className="inbox-reminder-input"
          data-testid="reminder-new"
          aria-label="New reminder"
          placeholder={REMIND_HINT.replace('/remind ', '')}
          value={value}
          disabled={adding}
          onChange={(e) => {
            setValue(e.target.value)
            setAddError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void add()
            }
          }}
        />
        {addError !== null ? (
          <p className="inbox-error" data-testid="reminder-new-error" role="alert">
            {addError}
          </p>
        ) : (
          preview !== null && (
            <p className={preview.error ? 'inbox-reminder-preview error' : 'inbox-reminder-preview'} data-testid="reminder-preview">
              {preview.text}
            </p>
          )
        )}
      </div>
      {rows.length === 0 && (
        <div className="file-note" data-testid="reminders-empty">
          No upcoming reminders.
        </div>
      )}
      {rows.map((r) =>
        editing === r.id ? (
          <ReminderEdit
            key={r.id}
            reminder={r}
            onDone={() => setEditing(null)}
            onFail={(e) => fail(r.id, e)}
            error={errors[r.id] ?? null}
          />
        ) : (
          <article key={r.id} className="inbox-card inbox-reminder-row" data-testid="reminder-row">
            <div className="inbox-reminder-when">{reminderWhen(r, now, tz)}</div>
            <p className="inbox-reminder-text">{r.text}</p>
            <div className="inbox-reminder-actions">
              <button
                type="button"
                className="btn small"
                data-testid="reminder-edit"
                onClick={() => {
                  setErrors(({ [r.id]: _old, ...rest }) => rest)
                  setEditing(r.id)
                }}
              >
                Edit
              </button>
              <OpenCard target={r.target} onOpenTodo={onOpenTodo} />
              <button
                type="button"
                className="btn small ghost"
                data-testid="reminder-cancel"
                disabled={cancelling.has(r.id)}
                onClick={() => cancel(r.id)}
              >
                Cancel
              </button>
            </div>
            {errors[r.id] !== undefined && (
              <p className="inbox-error" data-testid="inbox-error" role="alert">
                {errors[r.id]}
              </p>
            )}
          </article>
        )
      )}
    </>
  )
}

/** Open for a card target: the board, with the card open. */
function OpenCard({ target, onOpenTodo }: { target: ReminderTarget; onOpenTodo: (todoId: string) => void }) {
  if (target.kind !== 'card') return null
  return (
    <button type="button" className="btn small ghost" data-testid="reminder-open" onClick={() => onOpenTodo(target.id)}>
      Open
    </button>
  )
}

/** An inline edit: a new time (empty keeps the time) and the text. */
function ReminderEdit({
  reminder,
  onDone,
  onFail,
  error
}: {
  reminder: Reminder
  onDone: () => void
  onFail: (e: unknown) => void
  error: string | null
}) {
  const [when, setWhen] = useState('')
  const [text, setText] = useState(reminder.text)
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    setBusy(true)
    const w = when.trim()
    try {
      await api.reminders.edit(reminder.id, { text: text.trim(), ...(w === '' ? {} : { when: w }), timeZone: browserZone() })
      onDone()
    } catch (e) {
      onFail(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <article className="inbox-card inbox-reminder-row editing" data-testid="reminder-editing">
      <input
        type="text"
        className="inbox-reminder-input"
        data-testid="reminder-edit-when"
        aria-label="New time"
        placeholder="New time, e.g. tomorrow 9am (empty keeps it)"
        value={when}
        disabled={busy}
        onChange={(e) => setWhen(e.target.value)}
      />
      <input
        type="text"
        className="inbox-reminder-input"
        data-testid="reminder-edit-text"
        aria-label="Reminder text"
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void save()
          }
        }}
      />
      <div className="inbox-reminder-actions">
        <button
          type="button"
          className="btn small primary"
          data-testid="reminder-edit-save"
          disabled={busy || text.trim() === ''}
          onClick={() => void save()}
        >
          Save
        </button>
        <button type="button" className="btn small ghost" data-testid="reminder-edit-cancel" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
      {error !== null && (
        <p className="inbox-error" data-testid="inbox-error" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}
