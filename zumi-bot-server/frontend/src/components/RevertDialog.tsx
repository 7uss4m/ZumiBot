import { useEffect, useRef, useState } from 'react'
import type { RevertPreview, RevertResult } from '@zumibot/shared/fileRevert'
import { displayName } from '@zumibot/shared/frontmatter'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { nextTrapIndex } from '../net/folderPicker'
import {
  askedLine,
  commandsLine,
  confirmLabel,
  dialogTitle,
  initialSelection,
  laterLine,
  orderedPreviewRows,
  rowStatusText,
  togglePath
} from '../state/revertDialog'

interface Props {
  chat: Pick<ChatMeta, 'id' | 'group'>
  fromItemId: string
  /** Pre-selected paths from the Files panel; omitted ticks every non-skip row. */
  initialPaths?: ReadonlySet<string>
  onClose: () => void
  onReverted: (result: RevertResult) => void
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)'
const failure = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)

/** Preview and confirmation modal for reverting files to before a reply (or before all changes in the chat). */
export function RevertDialog({ chat, fromItemId, initialPaths, onClose, onReverted }: Props) {
  const [preview, setPreview] = useState<RevertPreview | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    setPreview(null)
    setError(null)
    void api.files.revertPreview(chat.id, fromItemId).then(
      (p) => {
        if (!live) return
        setPreview(p)
        setSelected(initialSelection(p, initialPaths))
      },
      (e: unknown) => {
        if (!live) return
        setError(failure(e, 'Could not load revert preview.'))
      }
    )
    return () => {
      live = false
    }
  }, [chat.id, fromItemId, initialPaths])

  const keys = useRef({ onClose, submitting })
  keys.current = { onClose, submitting }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        if (keys.current.submitting) return
        e.preventDefault()
        e.stopPropagation()
        keys.current.onClose()
      } else if (e.key === 'Tab') {
        const els = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const to = nextTrapIndex(els.length, els.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (to !== null) {
          e.preventDefault()
          els[to].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const confirm = (): void => {
    if (submitting || preview === null || selected.size === 0) return
    setSubmitting(true)
    setError(null)
    void api.files.revert(chat.id, fromItemId, [...selected]).then(
      (res) => {
        setSubmitting(false)
        onReverted(res)
      },
      (e: unknown) => {
        setSubmitting(false)
        setError(failure(e, 'Could not revert files.'))
      }
    )
  }

  const title = dialogTitle(fromItemId)
  const later = preview ? laterLine(preview.laterReplies) : null
  const rows = preview ? orderedPreviewRows(preview.rows) : []
  const isRoom = chat.group !== undefined

  return (
    <div
      className="modal-backdrop revert-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal revert-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="revert-title"
        aria-busy={submitting || (preview === null && error === null)}
        data-testid="revert-dialog"
      >
        <h2 id="revert-title" className="modal-title">
          {title}
        </h2>
        {later !== null && (
          <p className="revert-later" data-testid="revert-later">
            {later}
          </p>
        )}

        {preview === null && error === null ? (
          <div className="file-note" role="status" data-testid="revert-loading">
            <span className="spinner" aria-hidden="true" /> Checking files…
          </div>
        ) : preview !== null && rows.length === 0 ? (
          <p className="revert-empty" data-testid="revert-empty">
            No files to revert.
          </p>
        ) : preview !== null ? (
          <div className="revert-list" data-testid="revert-list">
            {rows.map((row) => {
              const skipped = row.status === 'skip'
              return (
                <label
                  key={row.path}
                  className={skipped ? 'revert-row skipped' : 'revert-row'}
                  data-testid="revert-row"
                  data-status={row.status}
                  data-path={row.path}
                >
                  <input
                    type="checkbox"
                    checked={!skipped && selected.has(row.path)}
                    disabled={skipped || submitting}
                    onChange={() => setSelected((prev) => togglePath(prev, row.path))}
                  />
                  <span className="revert-path" data-tip={row.path}>
                    {row.shown}
                  </span>
                  {isRoom && row.agent !== undefined && (
                    <span className="revert-agent" data-testid="revert-agent">
                      {displayName(row.agent)}
                    </span>
                  )}
                  <span className="revert-status">{rowStatusText(row)}</span>
                </label>
              )
            })}
          </div>
        ) : null}

        {preview?.ranCommands && (
          <p className="revert-warn" data-testid="revert-warn-commands" role="note">
            ⚠ {commandsLine}
          </p>
        )}
        {preview?.askedAgents.map((agent) => (
          <p key={agent} className="revert-warn" data-testid="revert-warn-asked" role="note">
            ⚠ {askedLine(displayName(agent))}
          </p>
        ))}

        {error !== null && (
          <p className="revert-error" role="alert" data-testid="revert-error">
            {error}
          </p>
        )}

        <div className="modal-buttons">
          <button type="button" className="btn" data-testid="revert-cancel" disabled={submitting} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn danger"
            data-testid="revert-confirm"
            disabled={submitting || preview === null || selected.size === 0}
            onClick={confirm}
          >
            {submitting ? 'Reverting…' : confirmLabel(selected.size)}
          </button>
        </div>
      </div>
    </div>
  )
}
