import { useState, type KeyboardEvent } from 'react'
import { api } from '../api'
import type { ChatMeta } from '@zumibot/shared/types'
import { supportBar, supportReplyProblem } from '../state/embeds'

/**
 * Takes the composer's place in a website visitor's chat: a plain-text box for a reply as "Support team" (no files, `/` commands
 * or mentions: the visitor sees plain text), and, while the owner is the one answering, the way back to the agent. The first
 * reply makes the owner the one answering (the server stops a running turn); Hand back gives the chat to the agent again.
 * What the bar offers is decided in state/embeds.ts.
 */
export function WebsiteBar({
  chat,
  disabled = false
}: {
  chat: Pick<ChatMeta, 'id' | 'embed' | 'agentName' | 'archivedAt' | 'unarchivedAt'>
  disabled?: boolean
}) {
  const bar = supportBar(chat)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = supportReplyProblem(text)

  const run = async (act: () => Promise<unknown>, done?: () => void): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await act()
      done?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }
  const send = (): void => {
    if (problem !== null || busy || disabled) return
    void run(
      () => api.chats.send(chat.id, text.trim()),
      () => setText('')
    )
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter sends, Shift+Enter is a new line; Enter that confirms an IME choice is not a send.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  if (bar.archived)
    return (
      <div className="web-reply" data-testid="website-bar" data-archived="true">
        <div className="web-reply-head" role="status" data-testid="website-banner">
          {bar.banner}
        </div>
      </div>
    )
  return (
    <div className="web-reply" data-testid="website-bar" data-human={bar.human ? 'true' : 'false'}>
      <div className="web-reply-head" role="status">
        <span className="web-reply-banner" data-testid="website-banner">
          {bar.banner}
        </span>
        {bar.handBack !== null && (
          <button
            type="button"
            className="btn small"
            data-testid="website-hand-back"
            disabled={busy || disabled}
            onClick={() => void run(() => api.chats.handBack(chat.id))}
          >
            {bar.handBack}
          </button>
        )}
      </div>
      <div className="web-reply-row">
        <textarea
          className="field web-reply-input"
          data-testid="website-reply"
          aria-label={bar.placeholder}
          placeholder={`${bar.placeholder}...`}
          rows={2}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="btn primary"
          data-testid="website-send"
          disabled={problem !== null || busy || disabled}
          onClick={send}
        >
          {bar.human ? 'Send' : 'Reply as Support team'}
        </button>
      </div>
      {error !== null && (
        <div className="field-error" role="alert" data-testid="website-error">
          {error}
        </div>
      )}
    </div>
  )
}
