import { useEffect, useState } from 'react'
import { secondsLeft } from '../state/undoSend'

interface Props {
  until: number
  onUndo: () => void
}

/**
 * Over the composer while a sent message waits: Undo puts it back in the box before the turn starts. Keyed by `until`
 * where it is drawn, so each held message gets a fresh countdown and bar.
 */
export function UndoSendPill({ until, onUndo }: Props) {
  const [now, setNow] = useState(() => Date.now())
  // Fixed at mount: changing a running animation's duration on each tick would make the bar jump.
  const [drain] = useState(() => Math.max(0, until - Date.now()))
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [])
  const left = secondsLeft(until, now)
  return (
    <div className="undo-send" role="status" data-testid="undo-send">
      <span className="undo-send-bar" style={{ animationDuration: `${drain}ms` }} />
      <span className="undo-send-text">Sending{left > 0 ? ` in ${left}s` : '…'}</span>
      <button
        type="button"
        className="undo-send-btn"
        data-testid="undo-send-btn"
        onClick={onUndo}
        data-tip="Put the message back in the box"
      >
        Undo
      </button>
    </div>
  )
}
