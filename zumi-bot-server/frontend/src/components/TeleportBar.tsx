import { useState } from 'react'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { cameFrom, offerLine, teleportBar, unlockMessage, type Progresses } from '../state/teleport'
import { ConfirmDialog } from './ConfirmDialog'
import { MenuIcon } from './MenuIcon'

interface BarProps {
  chat: ChatMeta
  step: Progresses[string] | undefined
  disabled: boolean
  onBringBack: () => void
}

/** Takes the composer's place while a chat is on its way or on another server. */
export function TeleportBar({ chat, step, disabled, onBringBack }: BarProps) {
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const bar = teleportBar(chat, step)
  if (!bar || !chat.teleport) return null
  const label = chat.teleport.peer.label
  const act = (call: Promise<unknown>): void => {
    setError(null)
    call.catch((e: unknown) => setError(errorMessage(e)))
  }
  return (
    <div className="asked-bar teleport-bar" data-testid="teleport-bar" data-state={chat.teleport.state}>
      <span className="asked-bar-text" role="status">
        {bar.text}
      </span>
      {bar.progress !== undefined && (
        <span
          className={bar.progress === null ? 'teleport-progress busy' : 'teleport-progress'}
          role="progressbar"
          aria-label={bar.text}
          aria-valuemin={0}
          aria-valuemax={100}
          {...(bar.progress === null ? {} : { 'aria-valuenow': Math.round(bar.progress * 100) })}
        >
          <span style={bar.progress === null ? undefined : { width: `${bar.progress * 100}%` }} />
        </span>
      )}
      {error !== null && (
        <span className="teleport-error" role="alert">
          {error}
        </span>
      )}
      <span className="teleport-actions">
        {bar.href !== null && (
          <a className="btn small" data-testid="teleport-open" href={bar.href} target="_blank" rel="noopener noreferrer">
            Open there
          </a>
        )}
        {bar.bringBack && (
          <button type="button" className="btn small primary" data-testid="teleport-back" disabled={disabled} onClick={onBringBack}>
            Bring back…
          </button>
        )}
        {bar.cancel && (
          <button
            type="button"
            className="btn small"
            data-testid="teleport-cancel"
            disabled={disabled}
            onClick={() =>
              act(api.teleport.cancel(chat.id).then((ok) => ok || setError('Too late to cancel: the chat has already moved.')))
            }
          >
            Cancel
          </button>
        )}
        {bar.unlock && (
          <button
            type="button"
            className="btn small ghost"
            data-testid="teleport-unlock"
            disabled={disabled}
            onClick={() => setAsking(true)}
          >
            Unlock here…
          </button>
        )}
      </span>
      {asking && (
        <ConfirmDialog
          title="Use this chat here?"
          message={unlockMessage(label)}
          buttons={[
            { label: 'Unlock here', value: 'unlock', danger: true },
            { label: 'Cancel', value: 'cancel' }
          ]}
          initialFocus="cancel"
          onResolve={(v) => {
            setAsking(false)
            if (v === 'unlock') act(api.teleport.unlock(chat.id))
          }}
        />
      )}
    </div>
  )
}

/** Over the composer of a chat that waits for the other server to collect it. */
export function TeleportOffer({ chat, disabled }: { chat: ChatMeta; disabled: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const line = offerLine(chat.teleport)
  if (!line) return null
  return (
    <div className="teleport-offer" data-testid="teleport-offer">
      <span className={line.problem || error !== null ? 'bad' : undefined} role="status">
        {error ?? line.text}
      </span>
      <button
        type="button"
        className="btn small"
        data-testid="teleport-offer-cancel"
        disabled={disabled}
        onClick={() => void api.teleport.cancel(chat.id).catch((e: unknown) => setError(errorMessage(e)))}
      >
        {line.problem ? 'Dismiss' : 'Cancel'}
      </button>
    </div>
  )
}

/** Where a chat that is live here came from; opens the dialog to send it back. */
export function TeleportChip({ chat, disabled, onMove }: { chat: ChatMeta; disabled: boolean; onMove: () => void }) {
  const text = cameFrom(chat.teleport)
  if (text === null) return null
  return (
    <button
      type="button"
      className="picker set"
      data-testid="teleport-chip"
      data-tip="Move back or to another server"
      disabled={disabled}
      onClick={onMove}
    >
      <MenuIcon name="globe" />
      <span className="picker-text">{text}</span>
    </button>
  )
}
