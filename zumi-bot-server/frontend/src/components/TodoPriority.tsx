import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { PRIORITY_LABEL, TODO_PRIORITIES, type TodoItem, type TodoPriority } from '@zumibot/shared/todos'
import { useAnchoredMenu } from '../useAnchoredMenu'
import { MenuIcon } from './MenuIcon'

/** The picker's rows: no priority first, then urgent to low. */
export const PRIORITY_OPTIONS: readonly (TodoPriority | null)[] = [null, ...TODO_PRIORITIES]
export const priorityName = (p: TodoPriority | null | undefined): string => (p ? PRIORITY_LABEL[p] : 'None')

/** A 16px line icon in the text colour: a dash for none, a box with a mark for urgent, rising bars for the rest. */
export function PriorityIcon({ priority }: { priority: TodoPriority | null | undefined }) {
  const bars = priority === 'high' ? 3 : priority === 'medium' ? 2 : priority === 'low' ? 1 : 0
  return (
    <svg className="priority-icon" viewBox="0 0 16 16" aria-hidden="true">
      {priority === 'urgent' ? (
        <>
          <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" />
          <path d="M8 5v3.4M8 10.6v.01" fill="none" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" />
        </>
      ) : bars === 0 ? (
        <path d="M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="1.5 2.5" />
      ) : (
        [0, 1, 2].map((i) => (
          <rect
            key={i}
            x={2.5 + i * 4.2}
            y={10 - i * 3}
            width="2.6"
            height={4 + i * 3}
            rx="0.8"
            fill="currentColor"
            opacity={i < bars ? 1 : 0.28}
          />
        ))
      )}
    </svg>
  )
}

/** A card's priority as a tinted tag, like the status tag; nothing for a card without one. */
export function PriorityTag({ priority, testId }: { priority: TodoPriority | undefined; testId?: string }) {
  if (!priority) return null
  return (
    <span className="board-tag priority" data-priority={priority} data-testid={testId}>
      <PriorityIcon priority={priority} />
      {PRIORITY_LABEL[priority]}
    </span>
  )
}

/**
 * The priority pill as a menu: None, Urgent, High, Medium or Low, picked in place. `onPick` gets the new priority (null:
 * none); picking the current one does nothing. `hero` is the card's big pill, else a cell's small tag. Portalled like
 * the assignee menu, so a drawer's scrolling body cannot clip it.
 */
export function PriorityMenu({
  item,
  buttonTestId,
  hero = false,
  disabled = false,
  onPick
}: {
  item: Pick<TodoItem, 'priority'>
  buttonTestId: string
  hero?: boolean
  disabled?: boolean
  onPick: (p: TodoPriority | null) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const { place, open, close } = useAnchoredMenu(button, menu)
  const cur = item.priority ?? null
  const pick = (p: TodoPriority | null): void => {
    close(true)
    if (p !== cur) onPick(p)
  }
  return (
    <div className="assignee-menu">
      <button
        ref={button}
        type="button"
        className={hero ? 'assignee-menu-button big priority-menu-button' : 'assignee-menu-button priority-menu-button'}
        data-testid={buttonTestId}
        data-priority={cur ?? 'none'}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={place !== null}
        aria-label={`Priority: ${priorityName(cur)}`}
        data-tip="Change priority"
        draggable={false}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          if (place) close()
          else open()
        }}
      >
        {hero ? (
          <span className="todo-person priority-hero" data-priority={cur ?? 'none'}>
            <PriorityIcon priority={cur} />
            <span>{cur ? PRIORITY_LABEL[cur] : 'Priority'}</span>
          </span>
        ) : cur ? (
          <PriorityTag priority={cur} />
        ) : (
          <span className="board-pill nobody">none</span>
        )}
        <svg className="assignee-menu-caret" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.5 4 5 6.5 7.5 4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {place &&
        createPortal(
          <div
            ref={menu}
            className="menu picker-menu search-select-menu assignee-menu-list"
            role="menu"
            data-testid="priority-menu"
            style={{ left: place.left, top: place.top, bottom: place.bottom, minWidth: place.minWidth, maxHeight: place.maxHeight }}
            // React events still bubble to the card or row the button sits in, which would open its drawer or drag it.
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {PRIORITY_OPTIONS.map((p) => (
              <button
                key={p ?? 'none'}
                type="button"
                role="menuitemradio"
                aria-checked={p === cur}
                data-testid="priority-menu-item"
                data-priority={p ?? 'none'}
                className="priority-menu-item"
                onClick={() => pick(p)}
              >
                <span className="priority-menu-icon" data-priority={p ?? 'none'}>
                  <PriorityIcon priority={p} />
                </span>
                <span className="menu-text">{priorityName(p)}</span>
                {p === cur && <MenuIcon name="check" className="menu-icon menu-current" />}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}
