import { useCallback, useRef, useState } from 'react'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { coveringInvites, sharedChip } from '../state/invites'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { useInvites } from '../useInvites'
import { MenuIcon } from './MenuIcon'

/**
 * The chat header's "Shared with Ali" chip. Its menu revokes each live invite that covers the chat. `row`: it has no title
 * row to sit in (a phone or a pop-out), so it brings its own.
 */
export function SharedChip({ chat, row = false }: { chat: Pick<ChatMeta, 'id' | 'invite'>; row?: boolean }) {
  const live = useInvites()
  const label = sharedChip(chat, live)
  if (label === null) return null
  const chip = <Chip chat={chat} label={label} />
  return row ? <div className="chat-top shared-top">{chip}</div> : chip
}

function Chip({ chat, label }: { chat: Pick<ChatMeta, 'id' | 'invite'>; label: string }) {
  const live = useInvites()
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback(() => {
    setPos(null)
    setError(null)
  }, [])
  const menuRef = useRef<HTMLDivElement>(null)
  useDismiss(pos !== null, close, menuRef)
  useFitInViewport(menuRef, pos)
  const covering = coveringInvites(chat, live)
  const inner = (
    <>
      <MenuIcon name="users" className="glyph" />
      <span className="shared-chip-text">{label}</span>
    </>
  )
  // An ended invite has nothing left to revoke.
  if (covering.length === 0) {
    return (
      <span className="shared-chip" data-testid="shared-chip">
        {inner}
      </span>
    )
  }
  const revoke = (id: string): void => {
    setError(null)
    api.invites.revoke(id).then(close, (e: unknown) => setError(errorMessage(e)))
  }
  return (
    <>
      <button
        type="button"
        className={pos ? 'shared-chip open' : 'shared-chip'}
        data-testid="shared-chip"
        aria-haspopup="menu"
        aria-expanded={pos !== null}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (pos) return close()
          const r = e.currentTarget.getBoundingClientRect()
          setPos({ left: r.left, top: r.bottom + 4 })
        }}
      >
        {inner}
      </button>
      {pos && (
        <div
          ref={menuRef}
          className="menu"
          role="menu"
          aria-label="Shared with"
          data-testid="shared-chip-menu"
          style={{ left: pos.left, top: pos.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {covering.map((i) => (
            <button
              key={i.id}
              type="button"
              role="menuitem"
              className="danger"
              data-testid="shared-chip-revoke"
              onClick={() => revoke(i.id)}
            >
              <MenuIcon name="lock" />
              Revoke {i.guestName}
            </button>
          ))}
          {error !== null && (
            <div className="check-error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </>
  )
}
