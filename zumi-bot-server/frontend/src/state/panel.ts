import { isArchived } from '@zumibot/shared/archive'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { listedChats } from './unread'
import { titleMatches } from './sidebarTree'

// What the side panel's list shows, apart from React (docs/architecture/chrome-extension.md).

export const NOT_IN_PANEL = 'That is not available in the side panel. Open the chat in ZumiBot to do it.'
export const isNotInPanel = (e: unknown): boolean => e instanceof Error && e.message === NOT_IN_PANEL
/** The panel's socket knows only part of the methods, and answers the others as unknown. */
export const panelError = (e: unknown): unknown =>
  e instanceof Error && e.message.startsWith('Unknown method') ? new Error(NOT_IN_PANEL) : e

const SHOWN = 50
/** Recent chats and rooms, newest first; a search looks through all of them. */
export function panelChats(chats: readonly ChatMeta[], agents: readonly AgentSummary[], query: string): ChatMeta[] {
  const q = query.trim().toLowerCase()
  return listedChats(chats, agents)
    .filter(
      (c) => !isArchived(c) && !c.asked && !c.embed && (q === '' || titleMatches(c, agents, q) || c.agentName.toLowerCase().includes(q))
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SHOWN)
}

const LAST = 'zumibot-panel-chat'
// Storage can throw in a framed page (site data blocked): the panel then opens on its list.
export function lastPanelChat(): string | null {
  try {
    return localStorage.getItem(LAST)
  } catch {
    return null
  }
}
export function rememberPanelChat(id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(LAST)
    else localStorage.setItem(LAST, id)
  } catch {
    // Only a convenience.
  }
}
