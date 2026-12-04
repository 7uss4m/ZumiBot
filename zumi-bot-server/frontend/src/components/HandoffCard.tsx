import { useState } from 'react'
import { UNTITLED_CHAT, UNTITLED_ROOM } from '@zumibot/shared/roomClone'
import type { RoomHandoff } from '@zumibot/shared/types'
import { handoffPreview } from '../state/cloneRoom'
import { Markdown, MentionScope } from './Markdown'
import { MenuIcon } from './MenuIcon'

interface Props {
  handoff: RoomHandoff
  /** The room it was cloned from (or the chat it continues) is still listed: its name opens it. */
  sourceExists: boolean
  /** A continued single chat's note rather than a cloned room's. */
  chat?: boolean
  onOpenSource: () => void
}

/**
 * The note a cloned room's members (or a continued chat's agent) read, at the top of the room. Not a message: no
 * actions, never unread, not in the Files panel.
 */
export function HandoffCard({ handoff, sourceExists, onOpenSource, chat = false }: Props) {
  const [open, setOpen] = useState(false)
  const name = handoff.from.title.trim() || (chat ? UNTITLED_CHAT : UNTITLED_ROOM)
  return (
    <section className="handoff-card" data-testid="handoff-card" aria-label="Handoff note">
      <div className="handoff-head">
        <MenuIcon name="fileText" className="menu-icon handoff-icon" />
        <span className="handoff-title">
          Handoff from{' '}
          {sourceExists ? (
            <button
              type="button"
              className="handoff-source"
              data-testid="handoff-source"
              data-tip={chat ? 'Open that chat' : 'Open that room'}
              onClick={onOpenSource}
            >
              {name}
            </button>
          ) : (
            <span className="handoff-source-name">{name}</span>
          )}
        </span>
      </div>
      {open ? (
        // A plain note: @handles in it are not mentions here.
        <div className="handoff-body" dir="auto">
          <MentionScope.Provider value={null}>
            <Markdown text={handoff.text} />
          </MentionScope.Provider>
        </div>
      ) : (
        <p className="handoff-preview" dir="auto">
          {handoffPreview(handoff.text)}
        </p>
      )}
      <button type="button" className="handoff-toggle" data-testid="handoff-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Show less' : 'Show all'}
      </button>
    </section>
  )
}
