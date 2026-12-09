import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { ChatRating, Rating } from '@zumibot/shared/ratings'
import { notePlaceholder, noteToSend, RATING_EMOJI, rateClick, ratingChipText } from '../state/ratings'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { ThumbDownIcon, ThumbUpIcon } from './MessageIcons'

// The rating popover's width (.rating-note), kept inside the window like .remind-menu.
const NOTE_WIDTH = 280

function anchorFor(el: HTMLElement): CSSProperties {
  const r = el.getBoundingClientRect()
  const left = Math.max(8, Math.min(r.left, window.innerWidth - NOTE_WIDTH - 8))
  // Opens upward unless too close to the top of the window (RemindControl's rule).
  return r.top > 240 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 }
}

export function RatingNotePopover({
  rating,
  initial,
  anchor,
  onSave,
  onRemove,
  onClose
}: {
  rating: Rating
  initial: string | null
  anchor: CSSProperties
  onSave: (note: string | null) => Promise<void>
  onRemove: () => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState(initial ?? '')
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  useDismiss(true, onClose, ref)
  useFitInViewport(ref, anchor)

  useEffect(() => {
    area.current?.focus()
  }, [])

  // Esc closes only this popover without leaking to side panels or drawers.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    const onScroll = (): void => {
      if (document.activeElement !== area.current) onClose()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [onClose])

  const { note, problem } = noteToSend(draft)
  const save = async (): Promise<void> => {
    if (busy || problem !== null) return
    setBusy(true)
    try {
      await onSave(note)
      onClose()
    } finally {
      setBusy(false)
    }
  }
  const remove = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await onRemove()
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      ref={ref}
      className="menu rating-note"
      role="dialog"
      aria-label={`Rated ${RATING_EMOJI[rating]}`}
      data-testid="rating-note"
      style={anchor}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="rating-note-head">Rated {RATING_EMOJI[rating]}</div>
      <textarea
        ref={area}
        className="rating-note-input"
        data-testid="rating-note-input"
        rows={3}
        placeholder={notePlaceholder(rating)}
        value={draft}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            void save()
          }
        }}
      />
      {problem && (
        <p className="rating-note-problem" role="alert" data-testid="rating-note-problem">
          {problem}
        </p>
      )}
      <div className="rating-note-actions">
        <button type="button" className="rating-note-remove" data-testid="rating-remove" disabled={busy} onClick={() => void remove()}>
          Remove rating
        </button>
        <button
          type="button"
          className="rating-note-save"
          data-testid="rating-note-save"
          disabled={busy || problem !== null}
          onClick={() => void save()}
        >
          Save note
        </button>
      </div>
    </div>
  )
}

/** Thumbs up and thumbs down buttons in the agent message hover toolbar, plus the note popover. */
export function RateButtons({
  current,
  onRate,
  onOpenChange
}: {
  current: ChatRating | null
  onRate: (rating: Rating | null, note: string | null) => Promise<void>
  onOpenChange: (open: boolean) => void
}) {
  const [popover, setPopover] = useState<{ rating: Rating; anchor: CSSProperties } | null>(null)
  // The thumb's own set: a quick Save must land after it, or the server may store the bare rating last.
  const pending = useRef<Promise<void>>(Promise.resolve())
  const close = useCallback(() => {
    setPopover(null)
    onOpenChange(false)
  }, [onOpenChange])

  const click = (clicked: Rating, el: HTMLElement): void => {
    const step = rateClick(current?.rating ?? null, clicked)
    if (step.kind === 'clear') {
      close()
      void onRate(null, null)
      return
    }
    const first = onRate(step.rating, null)
    pending.current = first.catch(() => undefined)
    void first
    setPopover({ rating: step.rating, anchor: anchorFor(el) })
    onOpenChange(true)
  }

  const upActive = current?.rating === 'up'
  const downActive = current?.rating === 'down'
  const upLabel = upActive ? 'Remove rating' : 'Good reply'
  const downLabel = downActive ? 'Remove rating' : 'Bad reply'

  return (
    <>
      <button
        type="button"
        className={upActive ? 'msg-action active' : 'msg-action'}
        data-testid="rate-up-button"
        aria-label={upLabel}
        data-tip={upLabel}
        aria-pressed={upActive}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => click('up', e.currentTarget)}
      >
        <ThumbUpIcon />
      </button>
      <button
        type="button"
        className={downActive ? 'msg-action active' : 'msg-action'}
        data-testid="rate-down-button"
        aria-label={downLabel}
        data-tip={downLabel}
        aria-pressed={downActive}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => click('down', e.currentTarget)}
      >
        <ThumbDownIcon />
      </button>
      {popover && (
        <RatingNotePopover
          key={popover.rating}
          rating={popover.rating}
          initial={null}
          anchor={popover.anchor}
          onSave={async (note) => {
            await pending.current
            await onRate(popover.rating, note)
          }}
          onRemove={async () => {
            await pending.current
            await onRate(null, null)
          }}
          onClose={close}
        />
      )}
    </>
  )
}

/** Chip under a rated reply showing the thumb and start of its note; clicking reopens the note popover. */
export function RatingChip({
  rating,
  onEdit
}: {
  rating: ChatRating
  onEdit: (rating: Rating | null, note: string | null) => Promise<void>
}) {
  const [anchor, setAnchor] = useState<CSSProperties | null>(null)
  const close = useCallback(() => setAnchor(null), [])
  return (
    <>
      <button
        type="button"
        className="rating-chip"
        data-testid="rating-chip"
        data-tip="Edit rating"
        // Only while its own popover is up (so a click toggles it); otherwise an open toolbar popover must see the press and close.
        onMouseDown={(e) => {
          if (anchor) e.stopPropagation()
        }}
        onClick={(e) => {
          if (anchor) {
            close()
            return
          }
          setAnchor(anchorFor(e.currentTarget))
        }}
      >
        {ratingChipText(rating)}
      </button>
      {anchor && (
        <RatingNotePopover
          key={`${rating.rating}:${rating.updatedAt}`}
          rating={rating.rating}
          initial={rating.note}
          anchor={anchor}
          onSave={(note) => onEdit(rating.rating, note)}
          onRemove={() => onEdit(null, null)}
          onClose={close}
        />
      )}
    </>
  )
}
