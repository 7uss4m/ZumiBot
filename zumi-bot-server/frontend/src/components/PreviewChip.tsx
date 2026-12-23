import { useState } from 'react'
import { PREVIEW_LIMITS, previewSlotsFullText, type PreviewMode, type PreviewView } from '@zumibot/shared/preview'
import { api } from '../api'
import { openPreview } from '../net/usePreviews'
import { chipView, linkRows } from '../state/preview'
import { lineTime } from '../state/welcomeBack'
import { Dialog } from './Dialog'
import { MakePublicDialog } from './MakePublicDialog'

export function PreviewChip({
  preview,
  command,
  connected,
  now,
  mode,
  slotsInUse,
  slotsFree,
  publicVia,
  tunnelAvailable
}: {
  preview: PreviewView
  command: string
  connected: boolean
  now: number
  mode: PreviewMode
  slotsInUse: number
  slotsFree: boolean
  publicVia: 'proxy' | 'tunnel' | null
  tunnelAvailable: boolean
}) {
  const [menu, setMenu] = useState(false)
  const [making, setMaking] = useState(false)
  const [qr, setQr] = useState<string | null>(null)
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const view = chipView(preview, mode, preview.port, slotsInUse)
  const rows = linkRows(preview, now)
  const run = (action: () => Promise<unknown>) => {
    setError(null)
    setBusy(true)
    action()
      .catch(() => setError('Could not complete preview action.'))
      .finally(() => setBusy(false))
  }
  return (
    <div className="process-actions" data-testid="preview-chip">
      {mode === 'direct' ? (
        <a className="btn small" href={`http://127.0.0.1:${preview.port}`} target="_blank" rel="noopener noreferrer">
          {view.label}
        </a>
      ) : view.action === 'setup' ? (
        <a className="btn small" href="https://docs.zumibot.run/projects/live-preview/" target="_blank" rel="noopener noreferrer">
          {view.label} · {view.note}
        </a>
      ) : (
        <button
          className="btn small"
          disabled={!connected || busy || view.action !== 'open'}
          onClick={() => run(() => openPreview(preview.id))}
        >
          {view.label}
        </button>
      )}
      {view.note && view.action !== 'setup' && <span className="file-note">{view.note}</span>}
      {(view.action === 'open' || publicVia === 'tunnel') && (
        <button className="btn small" aria-label="Preview options" onClick={() => setMenu(true)}>
          …
        </button>
      )}
      {error && (
        <span className="file-note error" role="alert">
          {error}
        </span>
      )}
      {menu && !making && (
        <Dialog
          title="Preview links"
          testId="preview-menu"
          onClose={() => {
            setMenu(false)
            setCreated(null)
            setQr(null)
          }}
        >
          <div className="process-actions">
            <button
              className="btn small"
              disabled={!preview.url || busy}
              onClick={() => run(() => navigator.clipboard.writeText(preview.url!))}
            >
              Copy link
            </button>
            <button
              className="btn small"
              disabled={!connected || busy}
              onClick={() =>
                run(async () => {
                  const result = await api.previews.qr({ id: preview.id })
                  setQr(`data:image/svg+xml,${encodeURIComponent(result.svg)}`)
                })
              }
            >
              Show QR
            </button>
            {preview.main && (
              <button
                className="btn small"
                disabled={
                  !connected ||
                  busy ||
                  (mode === 'port' && !slotsFree) ||
                  rows.filter((r) => r.canRevoke).length >= PREVIEW_LIMITS.publicPerPreview
                }
                onClick={() => setMaking(true)}
              >
                {mode === 'port' && !slotsFree ? previewSlotsFullText(slotsInUse) : 'Make public…'}
              </button>
            )}
          </div>
          {qr && <img src={qr} alt="Private preview link QR code" />}
          {created && (
            <div className="file-note">
              Public link created. Copy now; the server never returns this link again.
              <button className="btn small" onClick={() => run(() => navigator.clipboard.writeText(created))}>
                Copy
              </button>
            </div>
          )}
          {rows.length > 0 && <p>The server never returns the token again. Copy is available only right after creation.</p>}
          {rows.map((row) => (
            <div key={row.id} className="file-note">
              <span>
                Made {lineTime(row.createdAt, now)} · {row.expiresText}
              </span>
              {row.canRevoke && (
                <button
                  className="btn small"
                  disabled={!connected || busy}
                  onClick={() => run(() => api.previews.revoke({ id: preview.id, linkId: row.id }))}
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
          {error && (
            <p className="file-note error" role="alert">
              {error}
            </p>
          )}
        </Dialog>
      )}
      {making && (
        <MakePublicDialog
          publicVia={publicVia}
          tunnelAvailable={tunnelAvailable}
          preview={preview}
          command={command}
          onClose={() => setMaking(false)}
          onCreated={(url) => {
            setCreated(url)
            setMaking(false)
          }}
        />
      )}
    </div>
  )
}
