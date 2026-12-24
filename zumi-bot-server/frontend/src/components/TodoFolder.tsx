import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { agentAssignee, taskMoved, type TodoItem } from '@zumibot/shared/todos'
import { api } from '../api'
import { folderName } from '../state/sidebarTree'
import { useAnchoredMenu } from '../useAnchoredMenu'
import { MenuIcon } from './MenuIcon'

/**
 * The card's folder, where agents work on it, assigned or mentioned in a comment. Without one a click opens the folder
 * picker; with one, a menu to change or clear it. An agent's card must have a folder, so Clear waits for it to be unassigned.
 */
export function FolderPill({ item, onPick }: { item: TodoItem; onPick: (folder: string | null) => void }) {
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const { place, open, close } = useAnchoredMenu(button, menu)
  const folder = item.folder ?? null
  const choose = (): void => {
    api.app.pickFolder(null).then(
      (f) => {
        if (f && f !== folder) onPick(f)
      },
      () => undefined
    )
  }
  return (
    <div className="assignee-menu folder-pill">
      <button
        ref={button}
        type="button"
        className="assignee-menu-button big"
        data-testid="todo-card-folder"
        aria-haspopup={folder ? 'menu' : 'dialog'}
        aria-expanded={folder ? place !== null : undefined}
        aria-label={folder ? `Folder: ${folder}` : 'Pick the folder agents work in'}
        data-tip={folder ?? 'Pick the folder agents work in'}
        onClick={() => {
          if (!folder) choose()
          else if (place) close()
          else open()
        }}
      >
        <span className="todo-person">
          <MenuIcon name="folder" className="folder-pill-icon" />
          <span>{folder ?? 'Folder'}</span>
        </span>
        <svg className="assignee-menu-caret" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.5 4 5 6.5 7.5 4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {place &&
        folder &&
        createPortal(
          <div
            ref={menu}
            className="menu picker-menu search-select-menu assignee-menu-list"
            role="menu"
            data-testid="todo-card-folder-menu"
            style={{ left: place.left, top: place.top, bottom: place.bottom, minWidth: place.minWidth, maxHeight: place.maxHeight }}
          >
            <button
              type="button"
              role="menuitem"
              data-testid="todo-card-folder-change"
              onClick={() => {
                close(true)
                choose()
              }}
            >
              <span className="menu-text">Change…</span>
            </button>
            {!agentAssignee(item) && (
              <button
                type="button"
                role="menuitem"
                data-testid="todo-card-folder-clear"
                onClick={() => {
                  close(true)
                  onPick(null)
                }}
              >
                <span className="menu-text">Clear</span>
              </button>
            )}
          </div>,
          document.body
        )}
    </div>
  )
}

/** Shown while the agent's chat is in the folder the card had before. */
export function FolderMovedHint({ item }: { item: TodoItem }) {
  if (!taskMoved(item) || item.done !== null) return null
  return (
    <p className="todo-card-hint" data-testid="todo-card-folder-moved">
      Its agent worked in another folder until now. The next start, message or mention opens a new chat in {folderName(item.folder!)}.
    </p>
  )
}
