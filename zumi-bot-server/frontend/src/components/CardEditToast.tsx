import { useEffect } from 'react'
import type { CardFailure } from '../state/cardEdits'

const TOAST_MS = 10_000

/** A card change the server refused, in the toast "Add to board" uses, over whatever page is up. A click opens the card. */
export function CardEditToast({
  failure,
  onOpen,
  onDismiss
}: {
  /** The oldest one still untold; the next shows once it goes. */
  failure: CardFailure
  onOpen: (id: string) => void
  onDismiss: (id: string) => void
}) {
  const { key, id, title, reason } = failure
  useEffect(() => {
    const t = setTimeout(() => onDismiss(id), TOAST_MS)
    return () => clearTimeout(t)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps -- a redraw must not restart its time
  const open = (): void => {
    onDismiss(id)
    onOpen(id)
  }
  return (
    <div className="send-board-toast opens" role="alert" data-testid="card-edit-toast" data-todo-id={id} onClick={open}>
      <span>
        “{title}” didn't get updated: {reason}
      </span>
      <button type="button" className="inbox-link" data-testid="card-edit-toast-open">
        Open card →
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Dismiss"
        onClick={(e) => {
          e.stopPropagation()
          onDismiss(id)
        }}
      >
        ✕
      </button>
    </div>
  )
}
