import { askHandle } from '@zumibot/shared/agentAsk'
import { isVoiceAssistant } from '@zumibot/shared/liveVoice'
import type { PickChip } from '@zumibot/shared/picks'
import { ITEMS_PAGE, type AgentRename, type AgentSummary, type ChatMeta, type ItemsPage, type WirePush } from '@zumibot/shared/types'
import { applyPeerAsk, type PeerLiveMap } from './agentAsk'
import { applyApprovalCount, mergeApprovalCounts } from './approvals'
import {
  applyPush,
  emptyChatView,
  loadedPage,
  newChatView,
  prependPage,
  renameViewAuthors,
  skipPush,
  type ChatViewState,
  type ItemsPush
} from './chatView'
import { emptyDraftFiles, type DraftFiles } from './draftFiles'
import { loadFailed, loadStarted, onItemsPush, onLoaded, unsynced, type ItemSync } from './itemSync'
import { agentDefaultCwd, emptyNewChatDraft, renameDraftAgent, type NewChatDraft } from './newChat'
import { retried, type PendingSend, type UserItem } from './pendingSends'
import { createGate } from './resync'
import { undoneText } from './undoSend'
import { clearNotice, setNotice, type SendNotice } from './sendNotices'
import { applyAgentRenames, chatTitle } from './sidebarTree'

// One shared empty list, so a chat without picks does not re-render its composer on every App render.
export const NO_PICKS: PickChip[] = []

export interface NewGitState {
  cwd: string
  repo: boolean
  worktree: boolean
}

export interface ChatsState {
  // The agents a user may pick for a new chat, mention or route to: every list in the app reads this one.
  agents: AgentSummary[]
  // Agents never offered anywhere (the Voice Assistant, Live Voice's own agent), kept only so their existing chats open.
  hiddenAgents: AgentSummary[]
  // Chats Rename with AI is naming now, for their sidebar rows.
  naming: ReadonlySet<string>
  chats: ChatMeta[]
  chatViews: Record<string, ChatViewState>
  // Per chat, so they survive switching chats mid-turn and a late send rejection still has somewhere to land.
  drafts: Record<string, string>
  // Files waiting to go with each chat's next message, keyed by chat id ('new' for the new-chat screen).
  draftFiles: Record<string, DraftFiles>
  // Elements picked in the Browser panel waiting to go with each chat's next message (same lifetime as the files).
  draftPicks: Record<string, PickChip[]>
  sendErrors: Record<string, string>
  // The info line beside the send error: a workflow a chat's `/run-workflow` started. The chat's next send clears it.
  sendNotices: Record<string, SendNotice>
  // Chats loading an older page of their history (the user scrolled up to it).
  loadingOlder: Record<string, boolean>
  // Messages sent but not yet in their chat's items (drawn as sent at once), and ones that never got there.
  pendingSends: Record<string, PendingSend[]>
  // The agent message each chat's next message replies to, by message id.
  replies: Record<string, string>
  // Whether each chat shows its tool runs open: one toggle for every run in the chat.
  toolsOpen: Record<string, boolean>
  // The no-chat-open screen's text and picks; kept while other views are open, cleared once sent.
  newDraft: NewChatDraft
  // Pending approval requests per chat, from main's `approvals` pushes.
  approvals: Record<string, number>
  // What each running peer ask last said (the `peerAsk` pushes), per chat and handle; a chat that is not loaded needs no view.
  peerLive: PeerLiveMap
  chatsLoaded: boolean
  agentsLoaded: boolean
  // The picked folder's git state: read again whenever the folder changes (and once the socket is back). Errors give null.
  newGit: NewGitState | null
}

/** Builds initial chats state from restored unsent drafts ('new' = the new-chat screen's text). */
export function createInitialChatsState(restoredDrafts: Record<string, string> = {}): ChatsState {
  const { new: restoredNewText = '', ...restoredChatDrafts } = restoredDrafts
  return {
    agents: [],
    hiddenAgents: [],
    naming: new Set(),
    chats: [],
    chatViews: {},
    drafts: restoredChatDrafts,
    draftFiles: {},
    draftPicks: {},
    sendErrors: {},
    sendNotices: {},
    loadingOlder: {},
    pendingSends: {},
    replies: {},
    toolsOpen: {},
    newDraft: { ...emptyNewChatDraft, text: restoredNewText },
    approvals: {},
    peerLive: {},
    chatsLoaded: false,
    agentsLoaded: false,
    newGit: null
  }
}

export function upsertChat(list: ChatMeta[], meta: ChatMeta): ChatMeta[] {
  return list.some((c) => c.id === meta.id) ? list.map((c) => (c.id === meta.id ? meta : c)) : [...list, meta]
}

// Opening a chat or an editor leaves the new-chat screen's group mode; its text and picks stay.
export const leaveGroupMode = (d: NewChatDraft): NewChatDraft => (d.mode === 'single' ? d : { ...d, mode: 'single' })

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const { [key]: _removed, ...rest } = record
  return rest
}

function sameNumberRecord(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => b[k] === a[k])
}

function hasLiveView(v: ChatViewState): boolean {
  return v.streaming !== '' || v.thought !== '' || Object.keys(v.streamingBy).length > 0 || Object.keys(v.thoughtBy).length > 0
}

/** Takes the server's whole agent list: the Voice Assistant goes to `hiddenAgents`, the rest to `agents`. */
export function applyAgentsLoaded(state: ChatsState, list: AgentSummary[]): ChatsState {
  if (state.agents === list && state.agentsLoaded) return state
  const hidden = list.filter((a) => isVoiceAssistant(a))
  const agents = hidden.length === 0 ? list : list.filter((a) => !isVoiceAssistant(a))
  return { ...state, agents, hiddenAgents: hidden, agentsLoaded: true }
}

export function applyUpsertChat(state: ChatsState, meta: ChatMeta): ChatsState {
  if (state.chats.some((c) => c === meta)) return state
  return { ...state, chats: upsertChat(state.chats, meta) }
}

/** Applies a `chats:list` answer on connect (`first = true` keeps newer meta pushes) or reconnect (`first = false`). */
export function applyChatsListLoaded(state: ChatsState, list: ChatMeta[], first: boolean): ChatsState {
  // A meta push that landed before the list resolved is newer than the list's copy of that chat.
  const chats = first ? [...list.filter((c) => !state.chats.some((p) => p.id === c.id)), ...state.chats] : list
  return { ...state, chats, chatsLoaded: true }
}

/** Replaces the chat list without touching `chatsLoaded` (popout focus recheck). */
export function applyChatsReplaced(state: ChatsState, chats: ChatMeta[]): ChatsState {
  return state.chats === chats ? state : { ...state, chats }
}

export function applyApprovalsPush(state: ChatsState, p: Extract<WirePush, { kind: 'approvals' }>): ChatsState {
  const unchanged = p.pending > 0 ? state.approvals[p.chatId] === p.pending : !(p.chatId in state.approvals)
  if (unchanged) return state
  return { ...state, approvals: applyApprovalCount(state.approvals, p) }
}

export function applyClearApprovals(state: ChatsState): ChatsState {
  return Object.keys(state.approvals).length === 0 ? state : { ...state, approvals: {} }
}

export function applyMergedApprovals(state: ChatsState, counts: Record<string, number>, pushedSince: ReadonlySet<string>): ChatsState {
  const next = mergeApprovalCounts(state.approvals, counts, pushedSince)
  return sameNumberRecord(state.approvals, next) ? state : { ...state, approvals: next }
}

// A peer ask's state is for its card; it must not make an empty view for the chat.
export function applyPeerAskPush(state: ChatsState, p: Extract<WirePush, { kind: 'peerAsk' }>): ChatsState {
  const handle = askHandle(p.agent)
  const before = state.peerLive[p.chatId]?.[handle]
  const peerChatId = p.peerChatId ?? before?.peerChatId
  if (before && before.state === p.state && before.pending === p.pending && before.peerChatId === peerChatId) return state
  return { ...state, peerLive: applyPeerAsk(state.peerLive, p) }
}

export function applyItemsPush(state: ChatsState, p: ItemsPush, take: boolean): ChatsState {
  const cur = state.chatViews[p.chatId]
  const nextView = (take ? applyPush : skipPush)(cur ?? emptyChatView, p)
  if (cur !== undefined && nextView === cur) return state
  return { ...state, chatViews: { ...state.chatViews, [p.chatId]: nextView } }
}

export function applyViewPush(state: ChatsState, p: WirePush): ChatsState {
  const cur = state.chatViews[p.chatId]
  const nextView = applyPush(cur ?? emptyChatView, p)
  if (cur !== undefined && nextView === cur) return state
  return { ...state, chatViews: { ...state.chatViews, [p.chatId]: nextView } }
}

export function applyLoadedPage(state: ChatsState, chatId: string, page: ItemsPage): ChatsState {
  const cur = state.chatViews[chatId]
  const nextView = loadedPage(cur ?? emptyChatView, page)
  if (cur !== undefined && nextView === cur) return state
  return { ...state, chatViews: { ...state.chatViews, [chatId]: nextView } }
}

export function applyPrependPage(state: ChatsState, chatId: string, page: ItemsPage, before: string): ChatsState {
  const cur = state.chatViews[chatId]
  if (!cur) return state
  const nextView = prependPage(cur, page, before)
  if (nextView === cur) return state
  return { ...state, chatViews: { ...state.chatViews, [chatId]: nextView } }
}

export function applyLoadingOlder(state: ChatsState, chatId: string, loading: boolean): ChatsState {
  if (loading) {
    if (state.loadingOlder[chatId] === true) return state
    return { ...state, loadingOlder: { ...state.loadingOlder, [chatId]: true } }
  }
  const loadingOlder = omitKey(state.loadingOlder, chatId)
  return loadingOlder === state.loadingOlder ? state : { ...state, loadingOlder }
}

/** Strips live streaming and thinking fields from every loaded view (reconnect). */
export function applyStripLive(state: ChatsState): ChatsState {
  let changed = false
  const next: Record<string, ChatViewState> = {}
  for (const [id, v] of Object.entries(state.chatViews)) {
    if (hasLiveView(v)) {
      changed = true
      next[id] = { ...v, streaming: '', streamingBy: {}, thought: '', thoughtBy: {} }
    } else {
      next[id] = v
    }
  }
  return changed ? { ...state, chatViews: next } : state
}

/** Clears old approval counts and strips live fields in one snapshot on reconnect. */
export function applyReconnectReset(state: ChatsState): ChatsState {
  const approvalsChanged = Object.keys(state.approvals).length > 0
  const stripped = applyStripLive(state)
  if (!approvalsChanged && stripped === state) return state
  return { ...stripped, approvals: approvalsChanged ? {} : state.approvals }
}

/** Mirrors agent renames across chats, loaded group chat views, and the new-chat draft. */
export function applyRenamedAgents(state: ChatsState, renamed: readonly AgentRename[]): ChatsState {
  if (renamed.length === 0) return state
  const mappedChats = applyAgentRenames(state.chats, renamed)
  const chats = mappedChats.some((c, i) => c !== state.chats[i]) ? mappedChats : state.chats
  // A loaded group chat is not reloaded, so its messages follow the new name here.
  const chatViews = renameViewAuthors(state.chatViews, renamed)
  const newDraft = renameDraftAgent(state.newDraft, renamed)
  if (chats === state.chats && chatViews === state.chatViews && newDraft === state.newDraft) return state
  return { ...state, chats, chatViews, newDraft }
}

export function applySetNaming(state: ChatsState, chatId: string, on: boolean): ChatsState {
  if (on) {
    if (state.naming.has(chatId)) return state
    const next = new Set(state.naming)
    next.add(chatId)
    return { ...state, naming: next }
  }
  if (!state.naming.has(chatId)) return state
  const next = new Set(state.naming)
  next.delete(chatId)
  return { ...state, naming: next }
}

export function applySetDraft(state: ChatsState, chatId: string, text: string): ChatsState {
  if (state.drafts[chatId] === text) return state
  return { ...state, drafts: { ...state.drafts, [chatId]: text } }
}

export function applyUpdateDraft(
  state: ChatsState,
  chatId: string,
  change: (current: string | undefined) => string | undefined
): ChatsState {
  const current = state.drafts[chatId]
  const next = change(current)
  if (next === undefined) return applyRemoveDraft(state, chatId)
  return applySetDraft(state, chatId, next)
}

export function applyClearDraftIf(state: ChatsState, chatId: string, expected: string, remove = false): ChatsState {
  if (state.drafts[chatId] !== expected) return state
  return remove ? applyRemoveDraft(state, chatId) : applySetDraft(state, chatId, '')
}

export function applyRemoveDraft(state: ChatsState, chatId: string): ChatsState {
  const drafts = omitKey(state.drafts, chatId)
  return drafts === state.drafts ? state : { ...state, drafts }
}

export function applyUpdateFiles(state: ChatsState, key: string, change: (d: DraftFiles) => DraftFiles): ChatsState {
  const prev = state.draftFiles[key] ?? emptyDraftFiles
  const next = change(prev)
  if (next === prev && (key in state.draftFiles || next === emptyDraftFiles)) return state
  return { ...state, draftFiles: { ...state.draftFiles, [key]: next } }
}

export function applyUpdatePicks(state: ChatsState, key: string, change: (d: PickChip[]) => PickChip[]): ChatsState {
  const prev = state.draftPicks[key] ?? NO_PICKS
  const next = change(prev)
  if (next === prev && (key in state.draftPicks || next === NO_PICKS)) return state
  return { ...state, draftPicks: { ...state.draftPicks, [key]: next } }
}

export function applySetSendError(state: ChatsState, chatId: string, message: string): ChatsState {
  if (state.sendErrors[chatId] === message) return state
  return { ...state, sendErrors: { ...state.sendErrors, [chatId]: message } }
}

export function applyDismissSendError(state: ChatsState, chatId: string): ChatsState {
  const sendErrors = omitKey(state.sendErrors, chatId)
  return sendErrors === state.sendErrors ? state : { ...state, sendErrors }
}

export function applySetSendNotice(state: ChatsState, chatId: string, notice: SendNotice): ChatsState {
  if (state.sendNotices[chatId] === notice) return state
  return { ...state, sendNotices: setNotice(state.sendNotices, chatId, notice) }
}

export function applyDismissSendNotice(state: ChatsState, chatId: string): ChatsState {
  const sendNotices = clearNotice(state.sendNotices, chatId)
  return sendNotices === state.sendNotices ? state : { ...state, sendNotices }
}

export function applyClearSendFeedback(state: ChatsState, chatId: string): ChatsState {
  return applyDismissSendNotice(applyDismissSendError(state, chatId), chatId)
}

export function applyUpdatePending(state: ChatsState, chatId: string, change: (list: PendingSend[]) => PendingSend[]): ChatsState {
  const prev = state.pendingSends[chatId]
  const next = change(prev ?? [])
  if (next.length === 0) {
    const pendingSends = omitKey(state.pendingSends, chatId)
    return pendingSends === state.pendingSends ? state : { ...state, pendingSends }
  }
  if (next === prev) return state
  return { ...state, pendingSends: { ...state.pendingSends, [chatId]: next } }
}

export function applySetReply(state: ChatsState, chatId: string, itemId: string | null): ChatsState {
  if (itemId === null) {
    const replies = omitKey(state.replies, chatId)
    return replies === state.replies ? state : { ...state, replies }
  }
  if (state.replies[chatId] === itemId) return state
  return { ...state, replies: { ...state.replies, [chatId]: itemId } }
}

export function applyRestoreReply(state: ChatsState, chatId: string, itemId: string): ChatsState {
  if (chatId in state.replies) return state
  return { ...state, replies: { ...state.replies, [chatId]: itemId } }
}

export function applySetToolsOpen(state: ChatsState, chatId: string, open: boolean): ChatsState {
  if (state.toolsOpen[chatId] === open) return state
  return { ...state, toolsOpen: { ...state.toolsOpen, [chatId]: open } }
}

export function applySetNewDraft(state: ChatsState, next: NewChatDraft | ((prev: NewChatDraft) => NewChatDraft)): ChatsState {
  const newDraft = typeof next === 'function' ? next(state.newDraft) : next
  return newDraft === state.newDraft ? state : { ...state, newDraft }
}

export function applyLeaveGroupMode(state: ChatsState): ChatsState {
  const newDraft = leaveGroupMode(state.newDraft)
  return newDraft === state.newDraft ? state : { ...state, newDraft }
}

export function applyEnterGroupMode(state: ChatsState): ChatsState {
  if (state.newDraft.mode === 'group') return state
  return { ...state, newDraft: { ...state.newDraft, mode: 'group' } }
}

// The agent start screen keeps the draft's text and, for the same agent, its folder; it never opens the folder dialog.
/** The agent start screen keeps the draft's folder for the same agent, else opens on the agent's Default folder. */
export function applyShowAgentStart(state: ChatsState, agentName: string): ChatsState {
  const prev = state.newDraft
  const cwd = prev.agentName === agentName ? prev.cwd : agentDefaultCwd(state.agents, agentName)
  if (prev.mode === 'single' && prev.agentName === agentName && prev.cwd === cwd) return state
  return { ...state, newDraft: { ...prev, mode: 'single', agentName, cwd } }
}

export function applyNewGit(state: ChatsState, newGit: NewGitState | null): ChatsState {
  if (state.newGit === newGit) return state
  if (
    state.newGit !== null &&
    newGit !== null &&
    state.newGit.cwd === newGit.cwd &&
    state.newGit.repo === newGit.repo &&
    state.newGit.worktree === newGit.worktree
  )
    return state
  return { ...state, newGit }
}

export function applyChatCreated(state: ChatsState, meta: ChatMeta): ChatsState {
  return {
    ...state,
    chatViews: { ...state.chatViews, [meta.id]: newChatView },
    chats: upsertChat(state.chats, meta),
    newDraft: leaveGroupMode(state.newDraft)
  }
}

export function applyGroupCreated(state: ChatsState, meta: ChatMeta, btwText: string | null): ChatsState {
  let next: ChatsState = {
    ...state,
    chatViews: { ...state.chatViews, [meta.id]: newChatView },
    chats: upsertChat(state.chats, meta),
    newDraft: emptyNewChatDraft
  }
  if (btwText !== null) {
    next = applySetDraft(next, meta.id, btwText)
    const pendingFiles = next.draftFiles.new ?? emptyDraftFiles
    next = applyUpdateFiles(next, meta.id, () => pendingFiles)
  }
  return applyUpdateFiles(next, 'new', () => emptyDraftFiles)
}

export function applyConsumeNewDraft(state: ChatsState, btwTarget: { chatId: string; text: string } | null): ChatsState {
  let next = applySetNewDraft(state, emptyNewChatDraft)
  if (btwTarget !== null) {
    next = applySetDraft(next, btwTarget.chatId, btwTarget.text)
    // Uploads can settle while chat creation waits; transfer their current state.
    const pendingFiles = next.draftFiles.new ?? emptyDraftFiles
    next = applyUpdateFiles(next, btwTarget.chatId, () => pendingFiles)
  }
  return applyUpdateFiles(next, 'new', () => emptyDraftFiles)
}

export function applyConsumeIslandDraft(state: ChatsState, key: string, btwTarget: { chatId: string; text: string } | null): ChatsState {
  let next = applyRemoveDraft(state, key)
  if (btwTarget !== null) {
    next = applySetDraft(next, btwTarget.chatId, btwTarget.text)
    const pendingFiles = next.draftFiles[key] ?? emptyDraftFiles
    next = applyUpdateFiles(next, btwTarget.chatId, () => pendingFiles)
  }
  return applyUpdateFiles(next, key, () => emptyDraftFiles)
}

export function applyForkDraft(state: ChatsState, chatId: string, text: string, files: DraftFiles): ChatsState {
  return applyUpdateFiles(applySetDraft(state, chatId, text), chatId, () => files)
}

export interface BeginSendInput {
  asTask: boolean
  text: string
  item: UserItem
  fromComposer: boolean
  clearPicks: boolean
  /** An undo-send hold emptied the box already: what is in it now was typed since, not this message. */
  boxCleared?: boolean
}

/** The composer emptied for a sent message: text, files, reply and (when they went with it) picked elements. */
export function applyClearComposer(state: ChatsState, chatId: string, clearPicks: boolean): ChatsState {
  let next = applySetDraft(state, chatId, '')
  next = applyUpdateFiles(next, chatId, () => emptyDraftFiles)
  if (clearPicks) next = applyUpdatePicks(next, chatId, () => NO_PICKS)
  return applySetReply(next, chatId, null)
}

export function applyBeginSend(state: ChatsState, chatId: string, input: BeginSendInput): ChatsState {
  let next = applyUpdatePending(state, chatId, (list) =>
    input.asTask ? retried(list, input.text) : [...retried(list, input.text), { item: input.item, error: null }]
  )
  next = applyDismissSendError(next, chatId)
  next = applyDismissSendNotice(next, chatId)
  // ChatService.send settles only when the turn ends, so clear the draft now and restore it on rejection.
  if (input.fromComposer && !input.boxCleared) next = applyClearComposer(next, chatId, input.clearPicks)
  return next
}

export interface RestoreSendDraftInput {
  text: string
  replyTo?: string
  files: DraftFiles
  picks: PickChip[]
}

export function applyRestoreSendDraft(state: ChatsState, chatId: string, input: RestoreSendDraftInput): ChatsState {
  let next = applySetDraft(state, chatId, input.text)
  if (input.replyTo !== undefined) next = applyRestoreReply(next, chatId, input.replyTo)
  // Exactly as they were; not over files added since.
  if ((next.draftFiles[chatId]?.files.length ?? 0) === 0) next = applyUpdateFiles(next, chatId, () => input.files)
  if (input.picks.length > 0 && (next.draftPicks[chatId]?.length ?? 0) === 0) {
    next = applyUpdatePicks(next, chatId, () => input.picks)
  }
  return next
}

/** Undo send: the held message back in the box, ahead of anything typed, attached or picked since. */
export function applyUndoSend(state: ChatsState, chatId: string, input: RestoreSendDraftInput): ChatsState {
  let next = applySetDraft(state, chatId, undoneText(input.text, state.drafts[chatId] ?? ''))
  if (input.replyTo !== undefined) next = applyRestoreReply(next, chatId, input.replyTo)
  if (input.files.files.length > 0) {
    next = applyUpdateFiles(next, chatId, (d) => ({ files: [...input.files.files, ...d.files], error: d.error }))
  }
  if (input.picks.length > 0) {
    next = applyUpdatePicks(next, chatId, (d) => [...input.picks, ...d.filter((p) => !input.picks.some((h) => h.id === p.id))])
  }
  return next
}

/**
 * Removes a deleted chat from the store's slices. Matches App's deleteChat: removes chats, chatViews, drafts,
 * draftFiles, draftPicks, sendErrors, pendingSends, toolsOpen and approvals; leaves replies, sendNotices,
 * loadingOlder, peerLive, naming and olderTried as they are.
 */
export function applyDeleteChat(state: ChatsState, chatId: string): ChatsState {
  const chats = state.chats.some((c) => c.id === chatId) ? state.chats.filter((c) => c.id !== chatId) : state.chats
  const chatViews = omitKey(state.chatViews, chatId)
  const drafts = omitKey(state.drafts, chatId)
  const draftFiles = omitKey(state.draftFiles, chatId)
  const draftPicks = omitKey(state.draftPicks, chatId)
  const sendErrors = omitKey(state.sendErrors, chatId)
  const pendingSends = omitKey(state.pendingSends, chatId)
  const toolsOpen = omitKey(state.toolsOpen, chatId)
  const approvals = omitKey(state.approvals, chatId)
  if (
    chats === state.chats &&
    chatViews === state.chatViews &&
    drafts === state.drafts &&
    draftFiles === state.draftFiles &&
    draftPicks === state.draftPicks &&
    sendErrors === state.sendErrors &&
    pendingSends === state.pendingSends &&
    toolsOpen === state.toolsOpen &&
    approvals === state.approvals
  )
    return state
  return { ...state, chats, chatViews, drafts, draftFiles, draftPicks, sendErrors, pendingSends, toolsOpen, approvals }
}

export function formatChatError(state: Pick<ChatsState, 'chats' | 'agents'>, chatId: string, message: string): string {
  const chat = state.chats.find((c) => c.id === chatId)
  return `${chat ? chatTitle(chat, state.agents) : 'New chat'}: ${message}`
}

export function draftsSnapshot(state: Pick<ChatsState, 'drafts' | 'newDraft'>): Record<string, string> {
  return { ...state.drafts, new: state.newDraft.text }
}

export interface ChatsStoreDeps {
  listChats(): Promise<ChatMeta[]>
  chatItems(chatId: string, before?: string, until?: string): Promise<ItemsPage>
  pendingApprovals(): Promise<Record<string, number>>
  onChatPush(cb: (p: WirePush) => void): () => void
  listAgents(): Promise<AgentSummary[]>
  onAgentsChanged(cb: (renamed: AgentRename[]) => void): () => void
  gitFolder(cwd: string): Promise<{ repo: boolean; worktree: boolean }>
  /** Unsent drafts saved at an expiry sign-out ('new' = the new-chat screen's text). */
  restoredDrafts?: Record<string, string>
  /** Runs when agents are renamed (e.g. telling the desktop island bridge to carry picks over). */
  onAgentRenamed?(renamed: readonly AgentRename[]): void
  /** Chats currently holding a screen capture (checked against the server's list on connect/reconnect). */
  getHeldCaptures?(): readonly string[]
  /** Ends any active screen capture held for a chat that stopped or was deleted. */
  onChatStopped?(chatId: string): void
  /** Default error handler for loads that resync retries (e.g. appStatusStore.quiet). */
  onQuietError?(e: unknown): void
  /** Error strip writer for errors on chats that are not currently open. */
  onError?(message: string): void
}

export interface ChatsStore {
  getState(): ChatsState
  subscribe(listener: () => void): () => void
  refreshAgents(onError?: (e: unknown) => void): void
  loadItems(chatId: string, onError?: (e: unknown) => void): void
  ensureItems(chatId: string): void
  loadAsked(chatId: string): void
  loadOlder(chatId: string, until?: string, onError?: (e: unknown) => void): void
  olderTriedFor(chatId: string, count: number): number
  recordOlderTried(chatId: string, count: number, pages: number): void
  resyncApprovals(clear: boolean, onError?: (e: unknown) => void): void
  resync(first: boolean, openChatId: string | null, onError?: (e: unknown) => void): void
  reloadChatList(onError?: (e: unknown) => void): void
  renameAgents(renamed: readonly AgentRename[]): void
  upsertChat(meta: ChatMeta): void
  setNaming(chatId: string, on: boolean): void
  deleteChat(chatId: string): void
  chatCreated(meta: ChatMeta): void
  groupCreated(meta: ChatMeta, btwText: string | null): void
  consumeNewDraft(btwTarget: { chatId: string; text: string } | null): void
  consumeIslandDraft(key: string, btwTarget: { chatId: string; text: string } | null): void
  setForkDraft(chatId: string, text: string, files: DraftFiles): void
  setDraft(chatId: string, text: string): void
  updateDraft(chatId: string, change: (current: string | undefined) => string | undefined): void
  clearDraftIf(chatId: string, expected: string, remove?: boolean): void
  removeDraft(chatId: string): void
  updateFiles(key: string, change: (d: DraftFiles) => DraftFiles): void
  updatePicks(key: string, change: (d: PickChip[]) => PickChip[]): void
  setSendError(chatId: string, message: string): void
  dismissSendError(chatId: string): void
  failChat(chatId: string, message: string, openChatId?: string | null): void
  reportElsewhere(chatId: string, message: string, openChatId: string | null): void
  setSendNotice(chatId: string, notice: SendNotice): void
  dismissSendNotice(chatId: string): void
  clearSendFeedback(chatId: string): void
  updatePending(chatId: string, change: (list: PendingSend[]) => PendingSend[]): void
  beginSend(chatId: string, input: BeginSendInput): void
  restoreSendDraft(chatId: string, input: RestoreSendDraftInput): void
  clearComposer(chatId: string, clearPicks: boolean): void
  undoSend(chatId: string, input: RestoreSendDraftInput): void
  setReply(chatId: string, itemId: string | null): void
  setToolsOpen(chatId: string, open: boolean): void
  setNewDraft(next: NewChatDraft | ((prev: NewChatDraft) => NewChatDraft)): void
  leaveGroupMode(): void
  enterGroupMode(): void
  showAgentStart(agentName: string): void
  clearNewGit(): void
  refreshNewGit(cwd: string): Promise<void>
  draftsSnapshot(): Record<string, string>
}

const noop = (): void => {}

export function createChatsStore(deps: ChatsStoreDeps): ChatsStore {
  let state: ChatsState = createInitialChatsState(deps.restoredDrafts)
  const listeners = new Set<() => void>()
  let stop: (() => void) | null = null

  const loadedChats = new Set<string>() // chats whose items were requested this session
  const olderLoads = new Set<string>() // chats with an older page on its way
  const olderTried = new Map<string, { count: number; pages: number }>() // the Inbox's older pages per chat, per count
  const itemSyncs = new Map<string, ItemSync>() // which pushed list each chat's items are
  const syncOf = (chatId: string): ItemSync => itemSyncs.get(chatId) ?? unsynced
  let agentsRequest = 0
  const gates = { chatList: createGate(), items: createGate(), approvals: createGate() }
  // The chats an approvals push named since the last `chats:pending` request: their pushed counts are newer than its answer.
  let approvalPushes = new Set<string>()

  const quiet = deps.onQuietError ?? noop

  const set = (next: ChatsState): void => {
    if (next === state) return
    state = next
    for (const l of [...listeners]) l()
  }

  const getState = (): ChatsState => state

  const refreshAgents = (onError: (e: unknown) => void = quiet): void => {
    const request = ++agentsRequest
    void deps.listAgents().then((list) => {
      if (request !== agentsRequest) return
      set(applyAgentsLoaded(state, list))
    }, onError)
  }

  const renameAgents = (renamed: readonly AgentRename[]): void => {
    if (renamed.length === 0) return
    // The island's picks are the shell's: it carries a pick over to the new name.
    deps.onAgentRenamed?.(renamed)
    set(applyRenamedAgents(state, renamed))
  }

  const loadItems = (chatId: string, onError: (e: unknown) => void = quiet): void => {
    const request = gates.items.next(chatId)
    itemSyncs.set(chatId, loadStarted(syncOf(chatId)))
    void deps.chatItems(chatId).then(
      (page) => {
        // A newer load is out.
        if (!gates.items.isCurrent(request, chatId)) return
        const { next, take, reload } = onLoaded(syncOf(chatId), page.seq, page.start)
        itemSyncs.set(chatId, next)
        if (take) set(applyLoadedPage(state, chatId, page))
        if (reload) loadItems(chatId, onError)
      },
      (e: unknown) => {
        if (gates.items.isCurrent(request, chatId)) itemSyncs.set(chatId, loadFailed(syncOf(chatId)))
        loadedChats.delete(chatId)
        onError(e)
      }
    )
  }

  // The page before the oldest loaded item; one at a time per chat. `until`: an item to reach back to in the same
  // request (a jump to an old message), so a long history is not walked a page at a time.
  const loadOlder = (chatId: string, until?: string, onError: (e: unknown) => void = quiet): void => {
    const view = state.chatViews[chatId]
    const first = view?.items[0]
    if (!first || !view.start || olderLoads.has(chatId)) return
    olderLoads.add(chatId)
    set(applyLoadingOlder(state, chatId, true))
    const read = async (): Promise<void> => {
      let got: ItemsPage | null = null
      try {
        for (;;) {
          const page = await deps.chatItems(chatId, got?.items[0].id ?? first.id, until)
          got = got ? { ...page, items: [...page.items, ...got.items], quoted: [...page.quoted, ...got.quoted] } : page
          // A page longer than usual is on its way to `until`; the usual one means the server does not know it.
          const more = until !== undefined && page.start > 0 && page.items.length > ITEMS_PAGE && !page.items.some((i) => i.id === until)
          if (!more || state.chatViews[chatId]?.items[0]?.id !== first.id) break
        }
      } finally {
        // All at once: the list draws once per jump, not once per request.
        if (got) set(applyPrependPage(state, chatId, got, first.id))
      }
    }
    void read()
      .catch(onError)
      .finally(() => {
        olderLoads.delete(chatId)
        set(applyLoadingOlder(state, chatId, false))
      })
  }

  const olderTriedFor = (chatId: string, count: number): number => {
    const t = olderTried.get(chatId)
    return t && t.count === count ? t.pages : 0
  }

  const recordOlderTried = (chatId: string, count: number, pages: number): void => {
    olderTried.set(chatId, { count, pages })
  }

  // A chat's items load once, and its pushes keep them current from then on.
  const ensureItems = (chatId: string): void => {
    if (loadedChats.has(chatId)) return
    loadedChats.add(chatId)
    // A whole list pushed since is the chat's latest.
    if (syncOf(chatId).held !== null) return
    loadItems(chatId)
  }

  const loadAsked = (chatId: string): void => {
    loadedChats.add(chatId)
    if (syncOf(chatId).held !== null) return
    loadItems(chatId)
  }

  const startPendingApprovals = (onError: (e: unknown) => void): void => {
    const request = gates.approvals.next()
    approvalPushes = new Set()
    void deps.pendingApprovals().then((counts) => {
      if (!gates.approvals.isCurrent(request)) return
      const pushed = approvalPushes
      set(applyMergedApprovals(state, counts, pushed))
    }, onError)
  }

  // Pending approval counts live only in the server's memory and only for running turns, and are pushed only when they
  // change, so a page load or a reconnect asks the server for them (the Inbox and the badges would otherwise miss a card
  // that was already waiting). Not from each chat's items: a card above its newest page (a room member waits while the
  // others work on) would be missed. A reconnect clears the old counts first; pushes since the request are kept.
  const resyncApprovals = (clear: boolean, onError: (e: unknown) => void = quiet): void => {
    if (clear) set(applyClearApprovals(state))
    startPendingApprovals(onError)
  }

  // The first connect loads everything; a reconnect reloads what may have changed while the socket was down.
  const resync = (first: boolean, openChatId: string | null, onError: (e: unknown) => void = quiet): void => {
    refreshAgents(onError)
    const listRequest = gates.chatList.next()
    void deps.listChats().then((list) => {
      if (!gates.chatList.isCurrent(listRequest)) return
      // Not running, or gone from the list (deleted in another tab): its capture ends. An archived chat never runs.
      if (deps.getHeldCaptures && deps.onChatStopped) {
        const running = new Set(list.filter((c) => c.inFlight).map((c) => c.id))
        for (const id of deps.getHeldCaptures()) if (!running.has(id)) deps.onChatStopped(id)
      }
      set(applyChatsListLoaded(state, list, first))
    }, onError)
    if (first) {
      startPendingApprovals(onError)
      return
    }
    // Pushes sent while down were lost: every loaded chat is stale, the open one reloads now.
    loadedChats.clear()
    olderTried.clear()
    itemSyncs.clear()
    set(applyReconnectReset(state))
    startPendingApprovals(onError)
    if (openChatId) {
      loadedChats.add(openChatId)
      loadItems(openChatId, onError)
    }
  }

  // No push tells another page a chat was deleted, so a popout asks for the list again whenever it comes forward: its
  // own chat gone, it says so instead of keeping a composer whose every send fails.
  const reloadChatList = (onError: (e: unknown) => void = quiet): void => {
    const listRequest = gates.chatList.next()
    void deps.listChats().then((list) => {
      if (gates.chatList.isCurrent(listRequest)) set(applyChatsReplaced(state, list))
    }, onError)
  }

  const onPush = (p: WirePush): void => {
    if (p.kind === 'meta') {
      // The reply ended: a capture this tab holds for the chat ends with it (a no-op in every other tab).
      if (!p.meta.inFlight) deps.onChatStopped?.(p.meta.id)
      set(applyUpsertChat(state, p.meta))
      return
    }
    if (p.kind === 'approvals') {
      approvalPushes.add(p.chatId)
      set(applyApprovalsPush(state, p))
      return
    }
    // A peer ask's state is for its card; it must not make an empty view for the chat.
    if (p.kind === 'peerAsk') {
      set(applyPeerAskPush(state, p))
      return
    }
    if (p.kind === 'items') {
      const { next, take, reload } = onItemsPush(syncOf(p.chatId), p, loadedChats.has(p.chatId))
      itemSyncs.set(p.chatId, next)
      set(applyItemsPush(state, p, take))
      if (reload) loadItems(p.chatId)
      return
    }
    set(applyViewPush(state, p))
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    // Pushes are heard while something reads the store (App, for the page's life).
    if (stop === null) {
      const offAgents = deps.onAgentsChanged((renamed) => {
        refreshAgents()
        renameAgents(renamed)
      })
      const offPush = deps.onChatPush(onPush)
      stop = () => {
        offAgents()
        offPush()
      }
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        stop?.()
        stop = null
      }
    }
  }

  // Visible even while another chat is open; the open chat already shows it inline.
  const reportElsewhere = (chatId: string, message: string, openChatId: string | null): void => {
    if (openChatId === chatId) return
    deps.onError?.(formatChatError(state, chatId, message))
  }

  const failChat = (chatId: string, message: string, openChatId: string | null = null): void => {
    set(applySetSendError(state, chatId, message))
    reportElsewhere(chatId, message, openChatId)
  }

  const deleteChat = (chatId: string): void => {
    loadedChats.delete(chatId)
    itemSyncs.delete(chatId)
    deps.onChatStopped?.(chatId)
    set(applyDeleteChat(state, chatId))
  }

  const chatCreated = (meta: ChatMeta): void => {
    loadedChats.add(meta.id)
    set(applyChatCreated(state, meta))
  }

  const groupCreated = (meta: ChatMeta, btwText: string | null): void => {
    loadedChats.add(meta.id)
    set(applyGroupCreated(state, meta, btwText))
  }

  const refreshNewGit = (cwd: string): Promise<void> =>
    deps.gitFolder(cwd).then(
      (g) => {
        if (state.newDraft.cwd === cwd) set(applyNewGit(state, { cwd, ...g }))
      },
      () => {
        if (state.newDraft.cwd === cwd) set(applyNewGit(state, null))
      }
    )

  return {
    getState,
    subscribe,
    refreshAgents,
    loadItems,
    ensureItems,
    loadAsked,
    loadOlder,
    olderTriedFor,
    recordOlderTried,
    resyncApprovals,
    resync,
    reloadChatList,
    renameAgents,
    upsertChat: (meta) => set(applyUpsertChat(state, meta)),
    setNaming: (chatId, on) => set(applySetNaming(state, chatId, on)),
    deleteChat,
    chatCreated,
    groupCreated,
    consumeNewDraft: (btwTarget) => set(applyConsumeNewDraft(state, btwTarget)),
    consumeIslandDraft: (key, btwTarget) => set(applyConsumeIslandDraft(state, key, btwTarget)),
    setForkDraft: (chatId, text, files) => set(applyForkDraft(state, chatId, text, files)),
    setDraft: (chatId, text) => set(applySetDraft(state, chatId, text)),
    updateDraft: (chatId, change) => set(applyUpdateDraft(state, chatId, change)),
    clearDraftIf: (chatId, expected, remove) => set(applyClearDraftIf(state, chatId, expected, remove)),
    removeDraft: (chatId) => set(applyRemoveDraft(state, chatId)),
    updateFiles: (key, change) => set(applyUpdateFiles(state, key, change)),
    updatePicks: (key, change) => set(applyUpdatePicks(state, key, change)),
    setSendError: (chatId, message) => set(applySetSendError(state, chatId, message)),
    dismissSendError: (chatId) => set(applyDismissSendError(state, chatId)),
    failChat,
    reportElsewhere,
    setSendNotice: (chatId, notice) => set(applySetSendNotice(state, chatId, notice)),
    dismissSendNotice: (chatId) => set(applyDismissSendNotice(state, chatId)),
    clearSendFeedback: (chatId) => set(applyClearSendFeedback(state, chatId)),
    updatePending: (chatId, change) => set(applyUpdatePending(state, chatId, change)),
    beginSend: (chatId, input) => set(applyBeginSend(state, chatId, input)),
    restoreSendDraft: (chatId, input) => set(applyRestoreSendDraft(state, chatId, input)),
    clearComposer: (chatId, clearPicks) => set(applyClearComposer(state, chatId, clearPicks)),
    undoSend: (chatId, input) => set(applyUndoSend(state, chatId, input)),
    setReply: (chatId, itemId) => set(applySetReply(state, chatId, itemId)),
    setToolsOpen: (chatId, open) => set(applySetToolsOpen(state, chatId, open)),
    setNewDraft: (next) => set(applySetNewDraft(state, next)),
    leaveGroupMode: () => set(applyLeaveGroupMode(state)),
    enterGroupMode: () => set(applyEnterGroupMode(state)),
    showAgentStart: (agentName) => set(applyShowAgentStart(state, agentName)),
    clearNewGit: () => set(applyNewGit(state, null)),
    refreshNewGit,
    draftsSnapshot: () => draftsSnapshot(state)
  }
}
