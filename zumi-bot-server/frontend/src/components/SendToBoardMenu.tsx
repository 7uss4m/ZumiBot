import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { displayName } from '@zumibot/shared/frontmatter'
import { PRIORITY_LABEL, TODO_DESC_MAX, TODO_PRIORITIES, TODO_TEXT_MAX, type TodoItem, type TodoPriority } from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { ASSIGN_ME, ASSIGN_NOBODY, givableAgents } from '../state/todoCard'
import {
  buildCreateInput,
  canQueueNightShift,
  isQueuedForNightShift,
  prefillSendToBoard,
  type SendToBoardDraft,
  type SendToBoardSource
} from '../state/sendToBoard'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'

export const SEND_BOARD_WIDTH = 340
/** Approximate popover height for deciding whether to anchor above or below the trigger. */
export const SEND_BOARD_HEIGHT = 380

interface Props {
  source: SendToBoardSource
  chat: Pick<ChatMeta, 'id' | 'cwd' | 'worktree' | 'agentName' | 'group'>
  agents: readonly AgentSummary[]
  anchor: CSSProperties
  onClose: () => void
  onCreated: (item: TodoItem, queued: boolean, nightShiftOn: boolean | null) => void
}

const SHORT_PRIORITY: Record<TodoPriority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Med',
  low: 'Low'
}

/**
 * Anchored popover for turning a chat message (or highlighted text) into a task board card
 * or queuing it directly for Night Shift, pre-filled with title, notes, agent, folder, and chat link.
 */
export function SendToBoardMenu({ source, chat, agents, anchor, onClose, onCreated }: Props) {
  const [draft, setDraft] = useState<SendToBoardDraft>(() => prefillSendToBoard({ source, chat, agents }))
  const [nightShiftOn, setNightShiftOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const close = useCallback(() => onClose(), [onClose])

  useDismiss(true, close, ref)
  useFitInViewport(ref, anchor)

  // Focus title on open so the user can edit or press Enter immediately.
  useEffect(() => {
    titleInput.current?.focus()
    titleInput.current?.select()
  }, [])

  // Check whether Night Shift is enabled (or currently running) so hints and the toast stay honest.
  useEffect(() => {
    let alive = true
    void api.nightShift.get().then(
      (v) => {
        if (alive) setNightShiftOn(v.settings.enabled || v.active !== null)
      },
      () => {}
    )
    return () => {
      alive = false
    }
  }, [])

  // If an agent is selected and the chat had no folder, fetch that agent's default new-chat folder.
  useEffect(() => {
    if (draft.folder !== '' || !draft.assignee || draft.assignee === 'user') return
    let alive = true
    void api.app.newChatFolder(draft.assignee).then(
      (f) => {
        if (alive && f) setDraft((prev) => (prev.folder === '' ? { ...prev, folder: f } : prev))
      },
      () => {}
    )
    return () => {
      alive = false
    }
  }, [draft.assignee, draft.folder])

  // Capture-phase Esc closes only this popover without disturbing panels underneath.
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

  const assignable = useMemo(() => givableAgents(agents), [agents])
  const isAgent = draft.assignee !== null && draft.assignee !== 'user'
  const nightReady = canQueueNightShift(draft.assignee, draft.folder)
  const canCreate = draft.title.trim() !== '' && (!isAgent || draft.folder.trim() !== '') && !busy

  const submit = async (mode: 'board' | 'nightShift'): Promise<void> => {
    if (busy) return
    if (draft.title.trim() === '') {
      setError('A card needs a title.')
      titleInput.current?.focus()
      return
    }
    if (mode === 'nightShift' && !nightReady) {
      setError('Pick an agent and folder to queue for Night Shift.')
      return
    }
    if (isAgent && draft.folder.trim() === '') {
      setError('Pick the folder its chat runs in.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payload = buildCreateInput(draft, mode, { chatId: source.chatId, itemId: source.itemId })
      const item = await api.todos.create(payload)
      onCreated(item, isQueuedForNightShift(payload), nightShiftOn)
      onClose()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  const pickFolder = async (): Promise<void> => {
    try {
      const picked = await api.app.pickFolder(draft.folder || null)
      if (picked) {
        setDraft((prev) => ({ ...prev, folder: picked }))
        setError(null)
      }
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const selectValue = draft.assignee === null ? ASSIGN_NOBODY : draft.assignee === 'user' ? ASSIGN_ME : draft.assignee

  return createPortal(
    <div
      ref={ref}
      className="menu send-board-menu"
      role="dialog"
      aria-label="Send to board"
      data-testid="send-to-board-menu"
      style={anchor}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="send-board-head">
        <span className="send-board-title">Send to Board</span>
        <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
          ✕
        </button>
      </div>

      <label className="send-board-field">
        <span className="send-board-label">Title</span>
        <input
          ref={titleInput}
          type="text"
          className="send-board-input"
          data-testid="send-to-board-title"
          placeholder="Task title…"
          value={draft.title}
          maxLength={TODO_TEXT_MAX}
          disabled={busy}
          onChange={(e) => {
            setDraft((prev) => ({ ...prev, title: e.target.value }))
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (canCreate) void submit('board')
            }
          }}
        />
      </label>

      <label className="send-board-field">
        <span className="send-board-label">Notes</span>
        <textarea
          className="send-board-textarea"
          data-testid="send-to-board-notes"
          placeholder="Optional notes for the agent…"
          rows={3}
          value={draft.notes}
          maxLength={TODO_DESC_MAX}
          disabled={busy}
          onChange={(e) => {
            setDraft((prev) => ({ ...prev, notes: e.target.value }))
            setError(null)
          }}
        />
      </label>

      <div className="send-board-row">
        <label className="send-board-field grow">
          <span className="send-board-label">Agent</span>
          <select
            className="send-board-select"
            data-testid="send-to-board-assignee"
            value={selectValue}
            disabled={busy}
            onChange={(e) => {
              const v = e.target.value
              const next = v === ASSIGN_NOBODY ? null : v === ASSIGN_ME ? 'user' : v
              setDraft((prev) => ({ ...prev, assignee: next }))
              setError(null)
            }}
          >
            <option value={ASSIGN_NOBODY}>Unassigned</option>
            <option value={ASSIGN_ME}>You</option>
            {assignable.map((a) => (
              <option key={a.name} value={a.name}>
                @{displayName(a.name)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {isAgent && (
        <div className="send-board-field">
          <span className="send-board-label">Folder</span>
          <div className="send-board-folder">
            <span className="send-board-folder-path" data-testid="send-to-board-folder" data-tip={draft.folder || 'No folder selected'}>
              {draft.folder || 'No folder selected'}
            </span>
            <button
              type="button"
              className="send-board-folder-btn"
              data-testid="send-to-board-folder-pick"
              disabled={busy}
              onClick={() => void pickFolder()}
            >
              Change…
            </button>
          </div>
        </div>
      )}

      <div className="send-board-field">
        <span className="send-board-label">Priority</span>
        <div className="send-board-priorities" role="group" aria-label="Priority">
          <button
            type="button"
            className={draft.priority === null ? 'send-board-pill active' : 'send-board-pill'}
            data-testid="send-to-board-priority-none"
            disabled={busy}
            onClick={() => setDraft((prev) => ({ ...prev, priority: null }))}
          >
            None
          </button>
          {TODO_PRIORITIES.map((p) => (
            <button
              key={p}
              type="button"
              className={draft.priority === p ? 'send-board-pill active' : 'send-board-pill'}
              data-priority={p}
              data-testid={`send-to-board-priority-${p}`}
              aria-label={PRIORITY_LABEL[p]}
              disabled={busy}
              onClick={() => setDraft((prev) => ({ ...prev, priority: p }))}
            >
              {SHORT_PRIORITY[p]}
            </button>
          ))}
        </div>
        <span className="send-board-hint" data-testid="send-to-board-priority-hint">
          {draft.priority === null
            ? 'Setting a priority queues the card for Night Shift.'
            : !nightReady
              ? 'Assign an agent and folder for Night Shift to pick it up.'
              : nightShiftOn === false
                ? 'Queues for Night Shift (currently off on this machine).'
                : 'Queues this card for Night Shift.'}
        </span>
      </div>

      {error && (
        <p className="send-board-error" role="alert" data-testid="send-to-board-error">
          {error}
        </p>
      )}

      <div className="send-board-actions">
        <button
          type="button"
          className="send-board-btn"
          data-testid="send-to-board-submit"
          disabled={!canCreate}
          onClick={() => void submit('board')}
        >
          Create card
        </button>
        <button
          type="button"
          className="send-board-btn primary"
          data-testid="send-to-night-shift-submit"
          disabled={busy || draft.title.trim() === '' || !nightReady}
          data-tip={
            !nightReady
              ? 'Assign an agent and folder to queue for Night Shift'
              : nightShiftOn === false
                ? 'Queues card with priority (Night Shift is currently off)'
                : 'Creates card with priority so Night Shift picks it up'
          }
          onClick={() => void submit('nightShift')}
        >
          Night Shift
        </button>
      </div>
    </div>,
    document.body
  )
}
