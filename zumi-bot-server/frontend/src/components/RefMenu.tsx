import { useEffect, useRef } from 'react'
import { statusOf } from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { lastSeenLabel } from '../state/notifications'
import { findAgent, memberAgents } from '../state/groupChat'
import { refOf, type RefOption } from '../state/refInput'
import { chatTitle } from '../state/sidebarTree'
import { BotIcon } from './BotIcon'
import { MemberStack } from './MemberStack'

interface Props {
  /** Chats first, then cards, as `refOptions` orders them: the groups below follow that order, so arrow keys follow the rows. */
  options: readonly RefOption[]
  /** Whose faces the chat rows draw. */
  agents: AgentSummary[]
  active: number
  onActive: (index: number) => void
  onPick: (option: RefOption) => void
}

/** A room's members as a stack, a single chat's agent as its icon (a deleted agent has the plain one). */
function ChatFace({ chat, agents }: { chat: ChatMeta; agents: AgentSummary[] }) {
  if (chat.group) return <MemberStack agents={memberAgents(chat.group.members, agents)} size={18} max={2} working={[]} />
  const a = findAgent(agents, chat.agentName)
  return (
    <BotIcon
      icon={a?.icon ?? null}
      color={a && a.error === null ? a.color : null}
      builtIn={a?.builtIn ?? false}
      working={false}
      size={18}
    />
  )
}

/** The `#` list of the composer: chats and board cards whose snapshot a pick attaches as a .md file. */
export function RefMenu({ options, agents, active, onActive, onPick }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  // Arrow keys can move past the menu's max height; keep the row they reach in view.
  useEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const now = Date.now()
  const row = (o: RefOption) => {
    const i = options.indexOf(o)
    const r = refOf(o)
    return (
      <button
        key={`${r.kind}:${r.id}`}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={i === active}
        className={i === active ? 'on' : undefined}
        data-testid="ref-option"
        data-ref-kind={r.kind}
        data-ref-id={r.id}
        onMouseEnter={() => onActive(i)}
        onClick={() => onPick(o)}
      >
        {o.kind === 'card' ? (
          <>
            <span className="todo-row-dot" data-col={statusOf(o.card)} aria-hidden="true" />
            <span className="picker-text">{o.card.text}</span>
          </>
        ) : (
          <>
            <ChatFace chat={o.chat} agents={agents} />
            <span className="picker-text">{chatTitle(o.chat, agents)}</span>
            <span className="ref-age">{lastSeenLabel(o.chat.updatedAt, now)}</span>
          </>
        )}
      </button>
    )
  }

  const chats = options.filter((o) => o.kind === 'chat')
  const cards = options.filter((o) => o.kind === 'card')
  const group = (label: string, rows: readonly RefOption[]) =>
    rows.length > 0 && (
      <div className="command-group" role="group" aria-label={label}>
        <div className="command-agent" aria-hidden="true">
          <span className="picker-text">{label}</span>
        </div>
        {rows.map(row)}
      </div>
    )

  // mousedown is held back so the text box keeps its focus (and caret) while a row is clicked.
  return (
    <div
      className="menu mention-menu ref-menu"
      role="listbox"
      aria-label="Reference a chat or card"
      data-testid="ref-menu"
      ref={ref}
      onMouseDown={(e) => e.preventDefault()}
    >
      {group('Chats', chats)}
      {group('Cards', cards)}
    </div>
  )
}
