import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { OUTLINE_QUERY_MAX, type OutlineRow } from '@zumibot/shared/outline'
import { outlineStore, useOutlineState, type Outline } from '../net/useOutline'
import { useNow } from '../net/useNow'
import { browserZone } from '../state/later'
import { activeRow, focusAfter, outlineDays, type OutlineDay } from '../state/outline'
import { SideBackButton } from './SidePanelMenu'

interface Props {
  outline: Outline
  onJump: (itemId: string) => void
  onBack: () => void
  onClose: () => void
}

// Typing asks the server once it rests.
const FILTER_MS = 150

const Row = memo(function Row({
  row,
  time,
  active,
  tabbable,
  onJump
}: {
  row: OutlineRow
  time: string
  active: boolean
  tabbable: boolean
  onJump: (itemId: string) => void
}) {
  return (
    <li>
      <button
        type="button"
        className={active ? 'outline-row active' : 'outline-row'}
        data-testid="outline-row"
        data-row-id={row.id}
        aria-current={active ? 'location' : undefined}
        tabIndex={tabbable ? 0 : -1}
        onClick={() => onJump(row.id)}
      >
        <span className="outline-body">
          {row.card !== undefined && (
            <span className="outline-card" dir="auto">
              Card: {row.card}
            </span>
          )}
          <span className="outline-text" dir="auto">
            {row.text}
          </span>
        </span>
        <time className="outline-time" dateTime={new Date(row.ts).toISOString()}>
          {time}
        </time>
      </button>
    </li>
  )
})

// Apart and memoized: the app redraws at every key typed and every streamed word, and a long chat has a thousand rows.
const Days = memo(function Days({
  days,
  active,
  stop,
  onJump
}: {
  days: readonly OutlineDay[]
  active: string | null
  stop: string | null
  onJump: (itemId: string) => void
}) {
  return days.map((day) => (
    <section key={`${day.key}:${day.rows[0].row.id}`} aria-label={day.label}>
      <h3 className="outline-day">{day.label}</h3>
      <ul className="outline-rows">
        {day.rows.map(({ row, time }) => (
          <Row key={row.id} row={row} time={time} active={row.id === active} tabbable={row.id === stop} onJump={onJump} />
        ))}
      </ul>
    </section>
  ))
})

/** The user's own messages in the chat, as its chapters: where the reader is, and a way to any of them. */
export function OutlinePanel({ outline, onJump, onBack, onClose }: Props) {
  const { rows, shown, items, start } = outline
  const reading = useOutlineState((s) => s.reading)
  const failed = useOutlineState((s) => s.failed)
  const note = useOutlineState((s) => s.note)
  const applied = useOutlineState((s) => s.query)
  const [typed, setTyped] = useState(applied)
  const [focused, setFocused] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (typed.trim() === '') {
      outlineStore.setQuery('')
      return
    }
    const t = setTimeout(() => outlineStore.setQuery(typed), FILTER_MS)
    return () => clearTimeout(t)
  }, [typed])

  const active = useMemo(
    () => (rows === null || reading === undefined ? null : activeRow(rows, items, start, reading)),
    [rows, items, start, reading]
  )
  const zone = browserZone()
  const now = useNow(60_000, true)
  const days = useMemo(() => outlineDays(shown ?? [], now, zone), [shown, now, zone])
  const ids = useMemo(() => (shown ?? []).map((r) => r.id), [shown])
  // One Tab stop for the whole list: the row last moved to, else the current one.
  const stop = [focused, active].find((id) => id !== null && ids.includes(id)) ?? ids[0] ?? null

  // Opens on the current row, then keeps it in view as the chat scrolls. By hand: scrollIntoView could move the page too.
  const centred = useRef(false)
  useLayoutEffect(() => {
    const box = list.current
    if (!box || active === null) return
    const el = box.querySelector(`[data-row-id="${CSS.escape(active)}"]`)
    if (!el) return
    const b = box.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    if (!centred.current) box.scrollTop += r.top - b.top - (b.height - r.height) / 2
    else if (r.top < b.top + EDGE_PX) box.scrollTop += r.top - b.top - EDGE_PX
    else if (r.bottom > b.bottom - EDGE_PX) box.scrollTop += r.bottom - b.bottom + EDGE_PX
    centred.current = true
  }, [active, shown === null, applied])

  const jump = useRef(onJump)
  jump.current = onJump
  const [go] = useState(() => (id: string): void => {
    setFocused(id)
    jump.current(id)
  })
  const focusRow = (id: string | null): void => {
    if (id === null) return
    setFocused(id)
    list.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)?.focus()
  }
  const onListKey = (e: KeyboardEvent): void => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const at = (e.target as Element).getAttribute('data-row-id')
    const to = at === null ? null : focusAfter(ids, at, e.key)
    if (to === null) return
    e.preventDefault()
    focusRow(to)
  }
  const onFilterKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusRow(stop)
    } else if (e.key === 'Escape' && typed !== '') {
      e.preventDefault()
      setTyped('')
    }
  }

  const loading = shown === null && !failed
  const filtering = applied !== ''
  return (
    <aside className="files-panel side-panel outline-panel" data-testid="outline-panel" aria-label="Outline">
      <header className="files-head">
        <span className="side-head-title">
          <SideBackButton onBack={onBack} />
          <span className="files-title">Outline</span>
        </span>
        <button type="button" className="icon-btn" data-testid="outline-close" aria-label="Close outline" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="outline-filter">
        <input
          className="field"
          type="search"
          dir="auto"
          data-testid="outline-filter"
          aria-label="Filter your messages"
          placeholder="Filter your messages"
          autoComplete="off"
          maxLength={OUTLINE_QUERY_MAX}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={onFilterKey}
        />
      </div>
      {note !== null && (
        <div className="file-note outline-note" role="alert" data-testid="outline-note">
          {note}
        </div>
      )}
      <div className="side-list outline-list" ref={list} onKeyDown={onListKey} data-testid="outline-list">
        {loading && (
          <div className="file-note" role="status">
            Loading…
          </div>
        )}
        {shown === null && failed && (
          <div className="file-note" role="alert">
            Couldn't load this chat's outline.{' '}
            <button type="button" className="btn small" data-testid="outline-retry" onClick={() => void outlineStore.reload()}>
              Retry
            </button>
          </div>
        )}
        {shown !== null && shown.length === 0 && (
          <div className="file-note" role="status" data-testid="outline-empty">
            {filtering ? 'No message of yours matches.' : "You haven't sent a message in this chat yet."}
          </div>
        )}
        <Days days={days} active={active} stop={stop} onJump={go} />
      </div>
    </aside>
  )
}

// Room for a day's sticky heading above the current row.
const EDGE_PX = 34
