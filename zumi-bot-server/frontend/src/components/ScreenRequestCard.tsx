import { useEffect, useState } from 'react'
import type { ChatItem } from '@zumibot/shared/types'
import { visibleText } from '@zumibot/shared/visibleText'
import { api } from '../api'
import { errorMessage } from '../errors'
import { canShareScreen } from '../screenCapture'
import { islandBridge } from '../net/island'
import { cardView, noDisplayMediaNote } from '../state/screenShare'
import { mentionLabel } from '../state/agentNames'
import { useScreenCapture } from '../useScreenCapture'

// The island page has its own bridge, not zumibotDesktop.
const inDesktopShell = (): boolean => 'zumibotDesktop' in window || islandBridge !== null

/** An agent asks to see the user's screen. Each frame needs a click here: Share screen the first time, Allow after that. */
export function ScreenRequestCard({ item }: { item: Extract<ChatItem, { type: 'screen-request' }> }) {
  const capture = useScreenCapture()
  const r = item.request
  const counting = capture.countdown(r.chatId)
  const view = cardView({
    status: r.status,
    hasDisplayMedia: canShareScreen(),
    held: capture.held(r.chatId),
    countingDown: counting?.requestId === r.id ? counting.secondsLeft : null,
    ...(r.width !== undefined ? { width: r.width } : {}),
    ...(r.height !== undefined ? { height: r.height } : {}),
    ...(r.source !== undefined ? { source: r.source } : {})
  })
  const pending = r.status === 'pending'
  // A look answered without this click (Deny, another tab, timeout) must not get a frame from a countdown or picker still open.
  useEffect(() => {
    if (!pending) capture.settled(r.chatId, r.id)
  }, [pending, capture, r.chatId, r.id])
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const deny = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.screenAnswer(r.chatId, r.id, 'deny')
      capture.settled(r.chatId, r.id)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const captureError = pending && (view.kind === 'share' || view.kind === 'allow') ? capture.error(r.chatId) : null
  return (
    <section
      className={`screen-request${pending ? ' pending' : ''}`}
      data-testid="screen-request"
      data-status={r.status}
      data-request-id={r.id}
      aria-label={`Screen request from ${mentionLabel(item.agent)}`}
    >
      <p>
        <strong>{mentionLabel(item.agent)}</strong> wants to look at your screen.
      </p>
      <p className="screen-request-reason">{visibleText(r.reason)}</p>
      {view.kind === 'noDisplayMedia' && <p className="screen-request-note">{noDisplayMediaNote(inDesktopShell())}</p>}
      {view.kind === 'counting' && (
        <p className="screen-request-note" role="status">
          {view.secondsLeft}… switch to your app
        </p>
      )}
      {pending && (
        <div className="screen-request-buttons">
          {view.kind === 'share' && (
            <button type="button" className="btn small primary" onClick={() => void capture.share(r.chatId, r.id)}>
              Share screen
            </button>
          )}
          {view.kind === 'allow' && (
            <button type="button" className="btn small primary" onClick={() => void capture.allow(r.chatId, r.id)}>
              Allow
            </button>
          )}
          {view.kind === 'counting' && (
            <>
              <button type="button" className="btn small primary" onClick={() => void capture.takeNow(r.chatId)}>
                Take now
              </button>
              <button type="button" className="btn small ghost" onClick={() => void capture.cancel(r.chatId, r.id)}>
                Cancel
              </button>
            </>
          )}
          {view.canDeny && (
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => void deny()}>
              Deny
            </button>
          )}
        </div>
      )}
      {/* In the page from the start, empty while the card waits, so the outcome is announced when it lands. */}
      <p className="screen-request-outcome" data-testid="screen-request-outcome" aria-live="polite">
        {view.outcome ?? ''}
      </p>
      {(error ?? captureError) && (
        <p role="alert" className="browser-error">
          {error ?? captureError}
        </p>
      )}
    </section>
  )
}
