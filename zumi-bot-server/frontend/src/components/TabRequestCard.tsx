import { useState } from 'react'
import type { ChatItem } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { mentionLabel } from '../state/agentNames'
import { TAB_OUTCOME } from '../state/webTab'

/** An agent asks to use the tab its message came with. One Allow holds until the reply ends. */
export function TabRequestCard({ item }: { item: Extract<ChatItem, { type: 'tab-request' }> }) {
  const r = item.request
  const pending = r.status === 'pending'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = async (allow: boolean): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.tabAnswer(r.chatId, r.id, allow)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className={`screen-request${pending ? ' pending' : ''}`}
      data-testid="tab-request"
      data-status={r.status}
      data-request-id={r.id}
      aria-label={`Tab request from ${mentionLabel(item.agent ?? r.agent)}`}
    >
      <p>
        <strong>{mentionLabel(item.agent ?? r.agent)}</strong> wants to use this tab: <strong>{r.site}</strong>
      </p>
      {pending && (
        <>
          <p className="screen-request-note">It can read the page, click and type until this reply ends.</p>
          <div className="screen-request-buttons">
            <button type="button" className="btn small primary" data-testid="tab-allow" disabled={busy} onClick={() => void answer(true)}>
              Allow
            </button>
            <button type="button" className="btn small ghost" data-testid="tab-deny" disabled={busy} onClick={() => void answer(false)}>
              Deny
            </button>
          </div>
        </>
      )}
      <p className="screen-request-outcome" data-testid="tab-request-outcome" aria-live="polite">
        {TAB_OUTCOME[r.status]}
      </p>
      {error && (
        <p role="alert" className="browser-error">
          {error}
        </p>
      )}
    </section>
  )
}
