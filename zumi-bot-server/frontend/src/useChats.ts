import { useSyncExternalStore } from 'react'
import { api } from './api'
import { screenCapture } from './screenCapture'
import { createChatsStore, type ChatsState } from './state/chatsStore'
import { loadDrafts, sessionDrafts } from './state/draftStore'
import { quiet, setError } from './useAppStatus'

// Unsent text saved at an expiry sign-out, read once at load ('new' = the new-chat screen's text).
const restoredDrafts = loadDrafts(sessionDrafts())

// One store for the page: chats, agents, loaded views, drafts, files/picks, approvals, pending sends and peer ask state.
export const chatsStore = createChatsStore({
  listChats: () => api.chats.list(),
  chatItems: (chatId, before, until) => api.chats.items(chatId, before, until),
  pendingApprovals: () => api.chats.pending(),
  onChatPush: (cb) => api.chats.onPush(cb),
  // The whole list: applyAgentsLoaded keeps the Voice Assistant out of every picker but lets its chat open.
  listAgents: () => api.agents.list(),
  onAgentsChanged: (cb) => api.agents.onChanged(cb),
  gitFolder: (cwd) => api.app.gitFolder(cwd),
  restoredDrafts,
  onAgentRenamed: (renamed) => {
    // The island's picks are the shell's: it carries a pick over to the new name.
    for (const r of renamed) api.desktop?.island?.renameAgent(r.from, r.to)
  },
  getHeldCaptures: () => screenCapture.heldChats(),
  onChatStopped: (chatId) => screenCapture.chatStopped(chatId),
  onQuietError: quiet,
  onError: setError
})

export function useChats(): ChatsState {
  return useSyncExternalStore(chatsStore.subscribe, chatsStore.getState)
}
