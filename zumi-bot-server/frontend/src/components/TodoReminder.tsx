import { useCallback, useState, type CSSProperties, type MouseEvent } from 'react'
import type { Reminder } from '@zumibot/shared/reminders'
import { browserZone } from '../state/later'
import { cardReminderView } from '../state/reminders'
import { RemindMenu } from './RemindMenu'

const MENU_WIDTH = 220

/** The card's reminder slot: a bell while none is open, else a chip (`⏰ when`) whose menu moves, finishes or cancels it. */
export function CardReminder({
  cardId,
  title,
  reminder,
  disabled
}: {
  cardId: string
  title: string
  reminder: Reminder | null
  disabled: boolean
}) {
  const [anchor, setAnchor] = useState<CSSProperties | null>(null)
  const close = useCallback(() => setAnchor(null), [])
  const view = cardReminderView(reminder, Date.now(), browserZone())
  const toggle = (e: MouseEvent<HTMLButtonElement>): void => {
    if (anchor) {
      close()
      return
    }
    const r = e.currentTarget.getBoundingClientRect()
    // Fixed to the window like the message bell's menu; useFitInViewport keeps it on a phone's screen.
    setAnchor({ left: Math.max(8, Math.min(r.left, window.innerWidth - MENU_WIDTH - 8)), top: r.bottom + 4 })
  }
  return (
    <>
      {view.kind === 'set' && reminder ? (
        <button
          type="button"
          className={view.due ? 'card-reminder due' : 'card-reminder'}
          data-testid="card-reminder"
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          disabled={disabled}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={toggle}
        >
          <span aria-hidden="true">⏰</span> {view.label}
        </button>
      ) : (
        <button
          type="button"
          className="card-remind"
          data-testid="card-remind"
          aria-label="Remind me about this card"
          data-tip="Remind me about this card"
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          disabled={disabled}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={toggle}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M4 11V7.25a4 4 0 0 1 8 0V11l1.25 1.25H2.75zM6.5 14a1.6 1.6 0 0 0 3 0"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
      {anchor &&
        (reminder ? (
          <RemindMenu mode="manage" reminder={reminder} anchor={anchor} onDone={close} />
        ) : (
          <RemindMenu text={title} target={{ kind: 'card', id: cardId }} via="card" anchor={anchor} onDone={close} />
        ))}
    </>
  )
}
