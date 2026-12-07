import { createContext, useContext, useState } from 'react'
import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import type { PeerReplyItem } from '../state/inbox'
import { draftProblem, sendOf, type PeerReplyPress } from '../state/peerReply'
import { Markdown } from './Markdown'

type Answer = PeerReplyPress

/** The open chat's answer, for the card drawn in its thread (the Inbox passes its own `onAnswer`). */
export const PeerReplyContext = createContext<((itemId: string, a: Answer) => Promise<void>) | null>(null)

interface Props {
  item: PeerReplyItem
  /** The press. A promise (the chat's own send) keeps the buttons off until it settles; the Inbox holds the card itself and returns nothing. */
  onAnswer?: (a: Answer) => Promise<void> | void
}

/**
 * A reply to another person's server, waiting for the owner's OK: Send, Edit and send, or Decline. The same card in the asked
 * chat and in the Inbox; its text goes through the Markdown renderer, which already keeps another server's text inert.
 */
export function PeerReplyCard({ item, onAnswer }: Props) {
  const inChat = useContext(PeerReplyContext)
  // Component state, not derived from the item: pushes re-render the list but keep this card's key, so an edit in progress survives.
  const [draft, setDraft] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = item.state === 'pending'
  // A card with nowhere to send its answer (no handler, no chat) must not look pressable.
  const off = busy || (onAnswer === undefined && inChat === null)
  const problem = editing && draft !== null ? draftProblem(draft, item.text) : null

  const press = (a: Answer): void => {
    const sent = onAnswer ? onAnswer(a) : inChat?.(item.id, a)
    if (!(sent instanceof Promise)) return
    setBusy(true)
    // A failure is shown by the caller; the card is pressable again.
    sent.catch(() => setBusy(false))
  }

  return (
    <div
      className={`approval peer-reply ${pending ? 'pending' : 'done'}`}
      data-testid="peer-reply-card"
      data-state={item.state}
      data-item-id={item.id}
    >
      <div className="plan-head">
        {pending ? `Send reply to ${item.to}` : item.state === 'sent' ? `Reply sent to ${item.to}` : `Reply to ${item.to} declined`}
      </div>
      {pending && editing ? (
        <div className="plan-feedback-form">
          <textarea
            className="question-other-input plan-feedback-input"
            data-testid="peer-reply-input"
            rows={6}
            maxLength={ASK_REPLY_MAX}
            autoFocus
            aria-label={`Reply to ${item.to}`}
            value={draft ?? item.text}
            onChange={(e) => setDraft(e.target.value)}
          />
          {problem !== null && (
            <div className="approval-line muted" data-testid="peer-reply-problem">
              {problem}
            </div>
          )}
          <div className="approval-actions">
            <button
              type="button"
              className="btn primary"
              data-testid="peer-reply-send-edit"
              disabled={off || problem !== null}
              onClick={() => press(sendOf(item.text, draft))}
            >
              Send
            </button>
            <button
              type="button"
              className="btn"
              data-testid="peer-reply-cancel"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setDraft(null)
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Focusable so a keyboard user can scroll a long reply. */}
          <div className="plan-body" tabIndex={0} data-testid="peer-reply-body">
            <Markdown text={item.text} />
          </div>
          {pending && (
            <div className="approval-actions">
              <button
                type="button"
                className="btn primary"
                data-testid="peer-reply-send"
                disabled={off}
                onClick={() => press({ kind: 'peerReply', send: true })}
              >
                Send
              </button>
              <button
                type="button"
                className="btn"
                data-testid="peer-reply-edit"
                disabled={off}
                onClick={() => {
                  setDraft(item.text)
                  setEditing(true)
                }}
              >
                Edit and send
              </button>
              <button
                type="button"
                className="btn"
                data-testid="peer-reply-decline"
                disabled={off}
                onClick={() => press({ kind: 'peerReply', decline: true })}
              >
                Decline
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
