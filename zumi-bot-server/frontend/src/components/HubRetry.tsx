import { useEffect, useRef, useState } from 'react'
import type { PeersView } from '@zumibot/shared/peers'
import { api } from '../api'

/** Retry beside "Hub (...) is unreachable.": asks the hub again (with its own retries); see docs/architecture/hub.md. */
export function HubRetry({ onView }: { onView?: (v: PeersView) => void }) {
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const retry = (): void => {
    setBusy(true)
    api.peers
      .retryHub()
      .then(
        (v) => onView?.(v),
        () => undefined // the sentence beside the button still says it
      )
      .finally(() => {
        if (live.current) setBusy(false)
      })
  }
  return (
    <button type="button" className="btn small" data-testid="hub-retry" disabled={busy} onClick={retry}>
      {busy ? 'Retrying…' : 'Retry'}
    </button>
  )
}
