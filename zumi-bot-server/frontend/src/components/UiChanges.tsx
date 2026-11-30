import { useId, useState } from 'react'
import type { PickCard } from '@zumibot/shared/picks'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { compareImages, groupCards, statusLine, type CompareMode } from '../state/pickCards'
import { usePickCards } from '../usePickCards'
import { PickCompare } from './PickCompare'

interface Props {
  chat: ChatMeta
  /** Opens that agent's Browser panel in Pick mode; the next pick replaces the card's target. */
  onPickAgain: (card: PickCard) => void
}

const TITLE_MAX = 60
const titleOf = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > TITLE_MAX ? one.slice(0, TITLE_MAX - 1) + '…' : one || 'Message'
}

function Card({ chat, card, onPickAgain }: { chat: ChatMeta; card: PickCard; onPickAgain: Props['onPickAgain'] }) {
  const [mode, setMode] = useState<CompareMode>('before')
  const [referenceId, setReferenceId] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const name = useId()
  const hasRef = card.references.length > 0
  const shown = compareImages(chat.id, card, hasRef ? mode : 'before', referenceId)
  const refLabel = card.references.find((r) => r.pickId === (referenceId ?? card.references[0]?.pickId))?.label ?? 'Reference'
  const reshoot = (): void => {
    setBusy(true)
    setRefusal(null)
    api.picks.reshoot(chat.id, card.pickId).then(
      () => setBusy(false),
      (e: unknown) => {
        setRefusal(errorMessage(e))
        setBusy(false)
      }
    )
  }
  const status = refusal ?? statusLine(card)
  return (
    <div className="pick-card" data-testid="pick-card" data-state={card.state}>
      <div className="pick-card-head">
        <span className="pick-card-label" data-tip={card.page}>
          ◎ {card.label}
          {card.page && <span className="pick-card-page"> · {card.page.replace(/^https?:\/\//, '')}</span>}
        </span>
        <span className="pick-card-actions">
          {card.state === 'failed' && (
            <button type="button" className="btn small" data-testid="pick-again" onClick={() => onPickAgain(card)}>
              Pick again
            </button>
          )}
          <button
            type="button"
            className="btn small"
            data-testid="pick-reshoot"
            // Not off while shooting: a card a restart cut short is repaired by the server, and a shot really in flight
            // makes the click a quiet no-op there.
            disabled={busy}
            onClick={reshoot}
          >
            Re-shoot
          </button>
        </span>
      </div>
      <PickCompare left={shown.left} right={shown.right} leftLabel={hasRef && mode === 'reference' ? refLabel : 'Before'} />
      {card.after !== null && (
        <div className="pick-mode" role="radiogroup" aria-label="Compare">
          <label>
            <input type="radio" name={name} checked={mode === 'before' || !hasRef} onChange={() => setMode('before')} /> Before ↔ After
          </label>
          <label data-tip={hasRef ? undefined : 'Pick a reference element with the message to compare against it'}>
            <input
              type="radio"
              name={name}
              disabled={!hasRef}
              checked={mode === 'reference' && hasRef}
              onChange={() => setMode('reference')}
            />{' '}
            Reference ↔ After
          </label>
          {card.references.length > 1 && (
            <select
              className="pick-ref-select"
              aria-label="Which reference"
              disabled={mode !== 'reference'}
              value={referenceId ?? card.references[0].pickId}
              onChange={(e) => setReferenceId(e.target.value)}
            >
              {card.references.map((r) => (
                <option key={r.pickId} value={r.pickId}>
                  {r.label}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {status && (
        <div className={card.state === 'failed' || refusal !== null ? 'pick-status error' : 'pick-status'} role="status">
          {status}
        </div>
      )}
    </div>
  )
}

function Group({ chat, cards, onPickAgain }: { chat: ChatMeta; cards: PickCard[]; onPickAgain: Props['onPickAgain'] }) {
  return (
    <section className="pick-group" data-testid="pick-group">
      <div className="pick-group-title" data-tip={cards[0].messageText}>
        “{titleOf(cards[0].messageText)}”
      </div>
      {cards.map((c) => (
        <Card key={c.pickId} chat={chat} card={c} onPickAgain={onPickAgain} />
      ))}
    </section>
  )
}

/** The Changes panel's comparison of what the user pointed at, before and after the agent's turn. Nothing to show, nothing drawn. */
export function UiChanges({ chat, onPickAgain }: Props) {
  const { cards, error } = usePickCards(chat)
  if (cards.length === 0) return null
  const { recent, earlier } = groupCards(cards)
  return (
    <div className="ui-changes" data-testid="ui-changes">
      <div className="files-section">UI changes</div>
      {error !== null && (
        <div className="changes-error" role="alert">
          Couldn't refresh: {error}
        </div>
      )}
      {recent.map((g) => (
        <Group key={g[0].messageId} chat={chat} cards={g} onPickAgain={onPickAgain} />
      ))}
      {earlier.length > 0 && (
        <details className="pick-earlier">
          <summary>Earlier ({earlier.length})</summary>
          {earlier.map((g) => (
            <Group key={g[0].messageId} chat={chat} cards={g} onPickAgain={onPickAgain} />
          ))}
        </details>
      )}
    </div>
  )
}
