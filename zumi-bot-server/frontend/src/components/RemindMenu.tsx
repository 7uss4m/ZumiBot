import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { SNOOZE_PHRASES, SNOOZE_PRESETS, type Reminder, type ReminderTarget, type SnoozePreset } from '@zumibot/shared/reminders'
import { api } from '../api'
import { errorMessage } from '../errors'
import { browserZone } from '../state/later'
import { SNOOZE_LABELS, customTimeLine } from '../state/reminders'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'

interface BaseProps {
  /** Closes the menu: after a reminder is added or changed, or on any dismiss. */
  onDone: () => void
  /** Where the fixed popup hangs (the button's corner), as the reaction picker's is. */
  anchor: CSSProperties
}
type Props =
  | (BaseProps & {
      mode?: 'add'
      /** The reminder's text: the default (a message's first line, a card's title). */
      text: string
      target: ReminderTarget
      via: 'message' | 'card'
    })
  // A card's chip: Snooze (fired) or Move (not yet), Done and Cancel for the reminder it shows.
  | (BaseProps & { mode: 'manage'; reminder: Reminder })

/** The preset times and a Custom box for a reminder about a message or a card; in `manage` mode, the card chip's menu (docs/architecture/reminders.md). */
export function RemindMenu(props: Props) {
  const { onDone, anchor } = props
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const close = useCallback(() => onDone(), [onDone])
  useDismiss(true, close, ref)
  useFitInViewport(ref, anchor)

  // Esc closes only this menu: heard first (window, capture) and stopped, so the card drawer's and the side panel's own Esc
  // (on the document) never see it. useDismiss's Esc is bubble phase and leaves the key to them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])

  // Fixed to the window, so scrolling the messages would leave it behind; a phone scrolls the page when its keyboard opens, so not while typing.
  useEffect(() => {
    const onScroll = (): void => {
      if (document.activeElement !== input.current) close()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [close])

  // One request at a time. Stays open on a failure (the reason shows here), closes on success.
  const run = async (send: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await send()
      onDone()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  if (props.mode === 'manage') {
    const r = props.reminder
    return (
      <div
        ref={ref}
        className="menu remind-menu"
        role="menu"
        aria-label="Card reminder"
        data-testid="card-reminder-menu"
        style={anchor}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="menu-label">{r.firedAt !== null ? 'Snooze' : 'Move'}</div>
        {SNOOZE_PRESETS.map((s: SnoozePreset) => (
          <button
            key={s}
            type="button"
            role="menuitem"
            data-testid={`card-reminder-preset-${s}`}
            disabled={busy}
            onClick={() => void run(() => api.reminders.snooze(r.id, s, browserZone()))}
          >
            {SNOOZE_LABELS[s]}
          </button>
        ))}
        <button
          type="button"
          role="menuitem"
          data-testid="card-reminder-done"
          disabled={busy}
          onClick={() => void run(() => api.reminders.done(r.id))}
        >
          Done
        </button>
        <button
          type="button"
          role="menuitem"
          data-testid="card-reminder-cancel"
          disabled={busy}
          onClick={() => void run(() => api.reminders.cancel(r.id))}
        >
          Cancel reminder
        </button>
        {error && (
          <p className="remind-line error" role="alert" data-testid="remind-error">
            {error}
          </p>
        )}
      </div>
    )
  }

  // `when` is sent apart from the text: the server must not read time words at the start of the text as part of the time.
  const add = (when: string): Promise<void> =>
    run(() => api.reminders.add({ text: props.text, when, target: props.target, via: props.via, timeZone: browserZone() }))
  const typed = custom.trim()
  const line = customTimeLine(custom, Date.now(), browserZone())
  const canAdd = typed !== '' && !busy && !(line?.error ?? false)

  return (
    <div
      ref={ref}
      className="menu remind-menu"
      role="menu"
      aria-label="Remind me"
      data-testid="remind-menu"
      style={anchor}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="menu-label">Remind me</div>
      {SNOOZE_PRESETS.map((p: SnoozePreset) => (
        <button
          key={p}
          type="button"
          role="menuitem"
          data-testid={`remind-preset-${p}`}
          disabled={busy}
          onClick={() => void add(SNOOZE_PHRASES[p])}
        >
          {SNOOZE_LABELS[p]}
        </button>
      ))}
      <input
        ref={input}
        type="text"
        className="remind-custom"
        data-testid="remind-custom"
        aria-label="Custom time"
        placeholder="Custom… fri 3pm, dec 24"
        value={custom}
        disabled={busy}
        maxLength={60}
        onChange={(e) => {
          setCustom(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          if (canAdd) void add(typed)
        }}
      />
      {line && (
        <p className={line.error ? 'remind-line error' : 'remind-line'} data-testid="remind-custom-preview">
          {line.text}
        </p>
      )}
      {error && (
        <p className="remind-line error" role="alert" data-testid="remind-error">
          {error}
        </p>
      )}
    </div>
  )
}
