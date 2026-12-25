import { useMemo } from 'react'
import type { ChatConflict } from '@zumibot/shared/conflicts'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { conflictChipView } from '../state/conflicts'
import { MenuIcon } from './MenuIcon'

/**
 * Warning icon beside `GitChip` when another live chat in a different worktree of the same repo edits overlapping files.
 * Only the icon shows: a click toggles the side panel's Conflicts view (ConflictsPanel), where the details have room.
 */
export function ConflictChip({
  chat,
  conflicts,
  allChats,
  agents,
  offline,
  open,
  onToggle
}: {
  chat: ChatMeta
  conflicts: readonly ChatConflict[]
  allChats: readonly ChatMeta[]
  agents: readonly AgentSummary[]
  offline: boolean
  open: boolean
  onToggle: () => void
}) {
  const view = useMemo(() => conflictChipView(chat, conflicts, allChats, agents, offline), [chat, conflicts, allChats, agents, offline])
  if (!view) return null
  return (
    <button
      type="button"
      className={`picker set conflict-chip chat-conflict${open ? ' open' : ''}`}
      data-testid="chat-conflict"
      aria-pressed={open}
      aria-label={view.label}
      data-tip={view.title}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={onToggle}
    >
      <MenuIcon name="alertTriangle" className="menu-icon conflict-icon" />
    </button>
  )
}
