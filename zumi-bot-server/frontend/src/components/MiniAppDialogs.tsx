import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import { api } from '../api'
import { buildMiniAppTrustGroups, createMiniAppPermissionsController, runMiniAppDelete } from '../state/miniAppPermissions'
import { ConfirmDialog } from './ConfirmDialog'

export function MiniAppPermissionsDialog({
  app,
  chats,
  workflows,
  onUpdated,
  onError,
  onClose
}: {
  app: PinnedMiniApp
  chats: readonly ChatMeta[]
  workflows: readonly Workflow[]
  onUpdated: (app: PinnedMiniApp) => void
  onError: (e: unknown) => void
  onClose: () => void
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const cbRef = useRef({ onUpdated, onError })
  cbRef.current = { onUpdated, onError }
  const ctrlRef = useRef<ReturnType<typeof createMiniAppPermissionsController> | null>(null)
  if (ctrlRef.current === null) {
    ctrlRef.current = createMiniAppPermissionsController({
      updateTrust: (id, trust) => api.miniapps.update(id, { trust }),
      onUpdated: (next) => cbRef.current.onUpdated(next),
      onError: (err) => cbRef.current.onError(err),
      onBusyChange: setBusyKey
    })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const groups = buildMiniAppTrustGroups(app.trust, chats, workflows)

  const dialog = (
    <div
      className="modal-backdrop"
      data-testid="miniapp-permissions-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="miniapp-permissions-title"
        data-testid="miniapp-permissions-dialog"
      >
        <h2 id="miniapp-permissions-title" className="modal-title">
          Permissions — {app.title}
        </h2>
        <p className="modal-message">
          Pre-trusted chats and workflows skip confirmation dialogs when triggered by a click inside this Mini-App.
        </p>
        {groups.length === 0 ? (
          <p className="miniapp-permissions-empty" data-testid="miniapp-permissions-empty">
            No pre-trusted chats or workflows yet. Every prompt, question, or workflow run will ask for confirmation.
          </p>
        ) : (
          groups.map((group) => (
            <div key={group.kind} className="miniapp-permissions-group">
              <div className="miniapp-permissions-heading">{group.heading}</div>
              <div className="miniapp-trust-list">
                {group.rows.map((row) => (
                  <div key={row.key} className="miniapp-trust-row" data-testid={row.rowTestId} {...{ [row.attrName]: row.targetId }}>
                    <span className="miniapp-trust-label" data-tip={row.label}>
                      {row.label}
                    </span>
                    <button
                      type="button"
                      className="btn small"
                      data-testid={row.revokeTestId}
                      disabled={busyKey !== null}
                      onClick={() => void ctrlRef.current?.revoke(app, row.kind, row.targetId)}
                    >
                      {busyKey === row.key ? 'Revoking…' : 'Revoke'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
        <div className="modal-buttons">
          <button type="button" className="btn primary" data-testid="miniapp-permissions-close" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog
}

export function MiniAppDeleteDialog({
  app,
  onDeleted,
  onError,
  onClose
}: {
  app: PinnedMiniApp
  onDeleted: () => void
  onError: (e: unknown) => void
  onClose: () => void
}) {
  const [deleting, setDeleting] = useState(false)

  const confirm = (
    <ConfirmDialog
      title="Delete Mini-App"
      message={`Delete "${app.title}"? This removes the pinned Mini-App, its saved state, data feed, and any refresh schedule.`}
      buttons={[
        { label: 'Cancel', value: 'cancel' },
        { label: deleting ? 'Deleting…' : 'Delete', value: 'delete', danger: true }
      ]}
      initialFocus="cancel"
      onResolve={(choice) => {
        if (deleting) return
        void runMiniAppDelete(
          { remove: (id) => api.miniapps.remove(id), onDeleted, onError, onClose, onBusyChange: setDeleting },
          app.id,
          choice
        )
      }}
    />
  )

  return typeof document !== 'undefined' ? createPortal(confirm, document.body) : confirm
}
