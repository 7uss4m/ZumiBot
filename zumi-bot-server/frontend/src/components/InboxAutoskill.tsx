import { useState } from 'react'
import type { AutoskillKind, AutoskillSuggestion } from '@zumibot/shared/autoskill'
import type { AgentSummary } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { mentionLabel } from '../state/agentNames'
import { AUTOSKILL_KIND_LABEL, autoskillKinds } from '../state/autoskill'

interface Props {
  suggestion: AutoskillSuggestion
  agents: readonly AgentSummary[]
  /** Sends the pick to Zumi Bot; resolves false when nothing could be sent (every example chat is gone). */
  onMake: (s: AutoskillSuggestion, kind: AutoskillKind) => Promise<boolean>
  /** A failed press broadcasts nothing: ask for the fresh list, so an offer gone elsewhere leaves. */
  onReload: () => void
}

/** One Autoskill offer in Waiting: the request, its steps and the user's own words, then Make skill, Make /command or Dismiss. */
export function InboxAutoskill({ suggestion: s, agents, onMake, onReload }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const kinds = autoskillKinds(s, agents)
  // Kept after a success: the row stays until `autoskill:changed` refetches, and a second press would find it gone.
  const run = async (send: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await send()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
      onReload()
    }
  }
  const make = (kind: AutoskillKind) =>
    run(async () => {
      if (!(await onMake(s, kind))) throw new Error('The chats it came from are gone.')
      await api.autoskill.accept(s.id)
    })
  return (
    <article className="inbox-card inbox-autoskill" data-testid="inbox-autoskill" data-key={`autoskill:${s.id}`}>
      <header className="inbox-card-head">
        <span className="inbox-head-source">
          <span className="inbox-av" aria-hidden="true">
            ✨
          </span>
          <span className="inbox-card-where">
            <b>Autoskill</b> · you asked for this in {s.chatIds.length} chats
            {s.agent !== null && <> with {mentionLabel(s.agent)}</>}
          </span>
        </span>
      </header>
      <p className="inbox-autoskill-name" data-testid="autoskill-name">
        <code>{s.name}</code> — {s.summary}
      </p>
      <ol className="inbox-autoskill-steps">
        {s.steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      {s.examples.length > 0 && (
        <ul className="inbox-autoskill-examples" aria-label="What you typed">
          {s.examples.map((ex, i) => (
            <li key={i}>“{ex}”</li>
          ))}
        </ul>
      )}
      <div className="inbox-reminder-actions">
        {kinds.map((k, i) => (
          <button
            key={k}
            type="button"
            className={i === 0 ? 'btn small primary' : 'btn small'}
            data-testid={`autoskill-make-${k}`}
            disabled={busy}
            onClick={() => void make(k)}
          >
            {AUTOSKILL_KIND_LABEL[k]}
          </button>
        ))}
        <button
          type="button"
          className="btn small ghost"
          data-testid="autoskill-dismiss"
          disabled={busy}
          onClick={() => void run(() => api.autoskill.dismiss(s.id))}
        >
          Dismiss
        </button>
      </div>
      {error !== null && (
        <p className="inbox-error" data-testid="inbox-error" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}
