import { useState } from 'react'
import type { ChatItem } from '@zumibot/shared/types'
import { api } from '../api'
import { openPreview, usePreviews } from '../net/usePreviews'
import { previewOfferView } from '../state/preview'
import { CLOUDFLARED_INSTALL, MakePublicDialog } from './MakePublicDialog'
import { useConnected } from '../useConnected'

export function PreviewOfferCard({ item, chatId }: { item: Extract<ChatItem, { type: 'previewOffer' }>; chatId: string }) {
  const connected = useConnected()
  const previews = usePreviews(chatId, connected)
  const view = previewOfferView(item, previews.list, previews.publicVia, previews.tunnelAvailable)
  const [command, setCommand] = useState('')
  const [making, setMaking] = useState(false)
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<unknown>) => {
    setError(null)
    action().catch(() => setError('Could not complete preview action.'))
  }
  return (
    <div className="bubble" data-testid="preview-offer">
      <p>{view.ended ? 'Ended' : 'Dev server is running.'}</p>
      {!view.ended && view.preview && (
        <>
          <div className="process-actions">
            {previews.mode === 'direct' && view.preview.state === 'live' ? (
              <a className="btn small" href={`http://127.0.0.1:${view.preview.port}`} target="_blank" rel="noopener noreferrer">
                Open
              </a>
            ) : (
              <button className="btn small" disabled={!connected || !view.canOpen} onClick={() => run(() => openPreview(item.previewId))}>
                Open
              </button>
            )}
            <button
              className="btn small"
              disabled={!connected || Boolean(view.publicReason)}
              onClick={() =>
                run(async () => {
                  const process = (await api.processes.list(chatId)).find((p) => p.id === item.processId)
                  if (!process) throw new Error('Ended')
                  setCommand(process.command)
                  setMaking(true)
                })
              }
            >
              Make public…
            </button>
          </div>
          {view.publicReason && (
            <p className="file-note">
              {view.publicReason}
              {view.publicReason === 'cloudflared not found' && (
                <>
                  {' '}
                  <a href={CLOUDFLARED_INSTALL} target="_blank" rel="noopener noreferrer">
                    Install cloudflared
                  </a>
                </>
              )}
            </p>
          )}
          {making && (
            <MakePublicDialog
              preview={view.preview}
              command={command}
              publicVia={previews.publicVia}
              tunnelAvailable={previews.tunnelAvailable}
              onClose={() => setMaking(false)}
              onCreated={(url) => {
                setCreated(url)
                setMaking(false)
              }}
            />
          )}
          {created && (
            <p>
              Public link created. Copy now.
              <button className="btn small" onClick={() => run(() => navigator.clipboard.writeText(created))}>
                Copy
              </button>
            </p>
          )}
        </>
      )}
      {error && (
        <p className="file-note error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
