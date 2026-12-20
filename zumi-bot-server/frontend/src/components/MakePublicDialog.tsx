import { useState } from 'react'
import { PREVIEW_ACK_TEXT, PREVIEW_PUBLIC_TTLS, type PreviewView, type PublicTtl } from '@zumibot/shared/preview'
import { api } from '../api'
import { publicDialogView } from '../state/preview'
import { Dialog } from './Dialog'

export function MakePublicDialog({
  preview,
  command,
  onClose,
  onCreated
}: {
  preview: PreviewView
  command: string
  onClose: () => void
  onCreated: (url: string) => void
}) {
  const [ttl, setTtl] = useState<PublicTtl | null>(null)
  const [ack, setAck] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const view = publicDialogView({ ttl, ack, password })
  const submit = () => {
    if (!view.canSubmit || !ttl || busy) return
    setBusy(true)
    api.previews.makePublic({ id: preview.id, ttl, password: password || undefined, ack: true }).then(
      ({ url }) => {
        setPassword('')
        onCreated(url)
      },
      (e: unknown) => {
        setError(e instanceof Error && e.message ? e.message : 'Could not create public link.')
        setBusy(false)
      }
    )
  }
  return (
    <Dialog title="Make public" testId="make-public-dialog" onClose={busy ? () => {} : onClose}>
      <p>Anyone with this link can use the running app, including its data and actions.</p>
      <p>127.0.0.1:{preview.port}</p>
      <pre className="confirm-detail">{command}</pre>
      <fieldset disabled={busy}>
        <legend>Expiry</legend>
        {PREVIEW_PUBLIC_TTLS.map((value) => (
          <label key={value}>
            <input type="radio" name="preview-ttl" checked={ttl === value} onChange={() => setTtl(value)} />
            {value === 'process' ? 'Until the process ends' : value}
          </label>
        ))}
      </fieldset>
      <label>
        Optional password
        <input type="password" autoComplete="new-password" value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <label>
        <input type="checkbox" checked={ack} disabled={busy} onChange={(e) => setAck(e.target.checked)} />
        {PREVIEW_ACK_TEXT}
      </label>
      {view.error && <p className="file-note">{view.error}</p>}
      {error && (
        <p role="alert" className="file-note error">
          {error}
        </p>
      )}
      <div className="modal-buttons">
        <button className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button className="btn" disabled={busy || !view.canSubmit} onClick={submit}>
          {busy ? 'Creating…' : 'Make public'}
        </button>
      </div>
    </Dialog>
  )
}
