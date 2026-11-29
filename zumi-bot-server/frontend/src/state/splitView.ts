import { popoutPath } from '@zumibot/shared/popout'

// Split view: a second chat beside the main one, on wide screens. The pane embeds that chat's popout page, so it has its
// own socket, draft and side panel and needs no second copy of App's single-chat state.

const KEY = 'zumibot.splitChat'

/** Below this width the pane is hidden (CSS uses the same width): two chats need room. */
export const SPLIT_WIDE_QUERY = '(min-width: 1200px)'

export function loadSplitChat(): string | null {
  try {
    return localStorage.getItem(KEY) || null
  } catch {
    return null
  }
}

export function saveSplitChat(chatId: string | null): void {
  try {
    if (chatId === null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, chatId)
  } catch {
    // storage unavailable: the pane just isn't remembered
  }
}

/** The pane's address; an iframe on the popout page of the chat. */
export const splitSrc = (chatId: string): string => popoutPath(chatId)

/** A chat gone from the list (deleted) leaves no pane behind. Null while the list is still empty (not loaded). */
export const splitStillValid = (chatId: string | null, chatIds: readonly string[]): string | null =>
  chatId !== null && (chatIds.length === 0 || chatIds.includes(chatId)) ? chatId : null
