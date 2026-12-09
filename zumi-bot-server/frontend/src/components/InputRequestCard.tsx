import { useState, type FormEvent } from 'react'
import type { ChatItem } from '@zumibot/shared/types'
import { inputValueError } from '@zumibot/shared/terminalInput'
import { visibleText } from '@zumibot/shared/visibleText'
import { api } from '../api'
import { errorMessage } from '../errors'
import { inputCardView } from '../state/terminalInput'
import { mentionLabel } from '../state/agentNames'

/** A program the agent ran (sudo, ssh, git) asks for input, or a command opened a login link. The answer is never kept here. */
export function InputRequestCard({ item }: { item: Extract<ChatItem, { type: 'input-request' }> }) {
  const r = item.request
  const view = inputCardView(r)
  const pending = r.status === 'pending'
  const [value, setValue] = useState(''),
    [shown, setShown] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const answer = async (v: string | null): Promise<void> => {
    if (busy) return
    const bad = v === null ? null : inputValueError(v)
    if (bad) {
      setError(bad)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.inputAnswer(r.chatId, r.id, v)
      // Gone from the page as soon as it is sent: nothing keeps the value once the program has it.
      setValue('')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    void answer(value)
  }
  if (r.kind === 'link')
    return (
      <section
        className="input-request"
        data-testid="input-request"
        data-status={r.status}
        aria-label={`Link from ${mentionLabel(item.agent)}`}
      >
        <p>
          <strong>{mentionLabel(item.agent)}</strong>: a command wants to open this page, usually to sign in.
        </p>
        <p className="input-request-link">
          <a href={r.url} target="_blank" rel="noopener noreferrer">
            {visibleText(r.url ?? '')}
          </a>
        </p>
      </section>
    )
  return (
    <section
      className={`input-request${pending ? ' pending' : ''}`}
      data-testid="input-request"
      data-status={r.status}
      data-request-id={r.id}
      aria-label={`${view.title} for ${mentionLabel(item.agent)}`}
    >
      <p>
        <strong>{view.title}</strong> for a command <strong>{mentionLabel(item.agent)}</strong> ran.
      </p>
      {r.command && (
        <pre className="input-request-command">
          <code>{visibleText(r.command)}</code>
        </pre>
      )}
      {pending && (
        <form className="input-request-form" onSubmit={submit}>
          <label className="input-request-prompt" htmlFor={`input-request-${r.id}`}>
            {visibleText(r.prompt) || 'Answer'}
          </label>
          <div className="input-request-row">
            <input
              id={`input-request-${r.id}`}
              className="field mono"
              type={view.masked && !shown ? 'password' : 'text'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete={view.masked ? 'current-password' : 'off'}
              spellCheck={false}
              autoFocus
              disabled={busy}
              data-testid="input-request-value"
            />
            {view.masked && (
              <button type="button" className="btn" aria-pressed={shown} onClick={() => setShown((s) => !s)}>
                {shown ? 'Hide' : 'Show'}
              </button>
            )}
          </div>
          <div className="input-request-buttons">
            <button type="submit" className="btn primary" disabled={busy}>
              Send
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => void answer(null)}>
              Cancel
            </button>
          </div>
          <p className="input-request-note">Goes only to the program. The agent never sees it, and ZumiBot does not keep it.</p>
        </form>
      )}
      <p className="input-request-outcome" data-testid="input-request-outcome" aria-live="polite">
        {view.outcome ?? ''}
      </p>
      {error && (
        <p role="alert" className="browser-error">
          {error}
        </p>
      )}
    </section>
  )
}
