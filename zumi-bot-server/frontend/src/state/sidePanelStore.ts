import type { GitDiffScope } from '@zumibot/shared/types'
import {
  browserMoved,
  closeSide,
  liveMoved,
  sideFocusAfter,
  terminalRequestKept,
  toggleChanges,
  toggleConflicts,
  toggleSide,
  type LiveView,
  type SideFocus,
  type SideState,
  type SideView
} from './sidePanel'
import type { TerminalAsk } from './terminals'

// A reply chip asks the To-dos view to scroll to that reply's group (keyed by the reply's item id).
export interface TodosFocus {
  chatId: string
  itemId: string
  n: number
}

export interface DispatchFocus {
  chatId: string
  id: string
  n: number
}

// Turn X-ray's reply; `n` makes a repeat of the same reply load again.
export interface XrayFocus {
  chatId: string
  itemId: string
  n: number
}

export interface ProcessFocus {
  chatId: string
  id: string
  n: number
}

// Conflict radar file click: opens the Changes panel on that file and scope; `n` makes repeats apply again.
export interface ChangesFocus {
  chatId: string
  path: string
  scope?: GitDiffScope
  n: number
}

// A Show in chat asks the list to scroll to an item; `n` makes a repeat of the same item a new request.
// query: a search hit's, whose words the message lights (a search jump opens no tool runs).
export interface ShowRequest {
  chatId: string
  itemId: string
  n: number
  query?: string
  outline?: true // an outline row's: like a search jump, it opens no tool runs
}

// A live view the Inbox opens in the chat it moves to: an approval card's desktop, or a handoff's desktop or browser.
export type LiveAsk =
  | { kind: 'desktop'; chatId: string; agent: string; point: { x: number; y: number } | null }
  | { kind: 'handoff'; chatId: string; surface: 'desktop' | 'browser'; target: { agent: string; chatId: string; requestId: string } }

// Pick again (a failed UI change in Changes): opens that agent's browser, and turns Pick mode on once its page is ready,
// since a browser just opened has no page to pick from yet. The next pick replaces the card's target.
export interface RepickRequest {
  chatId: string
  pickId: string
}

// "Open in agent browser" on a chat link: opens that chat's agent browser, then takes control and goes to the address once its page is ready.
export interface PendingUrl {
  chatId: string
  url: string
}

export interface SidePanelState {
  // The right side panel (its list, Files, side questions, the browser or the desktop): one for every chat, so a chat view follows
  // the open chat.
  side: SideState
  sideFocus: SideFocus | null
  todosFocus: TodosFocus | null
  dispatchFocus: DispatchFocus | null
  linesFocus: { chatId: string; path: string; line?: number; text?: string; n: number } | null
  xrayFocus: XrayFocus | null
  processFocus: ProcessFocus | null
  changesFocus: ChangesFocus | null
  showRequest: ShowRequest | null
  // `composerFocus` is bumped when a file quote went into a draft (or a pick or Mini-App prefill).
  composerFocus: number
  // A desktop or browser the Inbox asked to open in the chat it moves to (see the effect after the live views).
  liveAsk: LiveAsk | null
  // The chat the user opened the Terminal view for: only that opening starts a first shell, never a switch to another chat under it.
  terminalFor: string | null
  // A Run button's ask of the Terminal view: a new Run tab, or showing one. Taken (cleared) by the panel of that chat.
  terminalAsk: TerminalAsk | null
  repick: RepickRequest | null
  pendingUrl: PendingUrl | null
}

export const initialSidePanelState: SidePanelState = {
  side: null,
  sideFocus: null,
  todosFocus: null,
  dispatchFocus: null,
  linesFocus: null,
  xrayFocus: null,
  processFocus: null,
  changesFocus: null,
  showRequest: null,
  composerFocus: 0,
  liveAsk: null,
  terminalFor: null,
  terminalAsk: null,
  repick: null,
  pendingUrl: null
}

export function applySide(state: SidePanelState, side: SideState): SidePanelState {
  return state.side === side ? state : { ...state, side }
}

export function applyCloseSide(state: SidePanelState, liveBehind: LiveView | null): SidePanelState {
  return applySide(state, closeSide(state.side, liveBehind))
}

export function applyToggleSide(state: SidePanelState, shown: SideState = state.side): SidePanelState {
  return applySide(state, toggleSide(shown))
}

export function applyToggleChanges(state: SidePanelState, shown: SideView | null, liveBehind: LiveView | null): SidePanelState {
  return applySide(state, toggleChanges(shown, liveBehind))
}

export function applyToggleConflicts(state: SidePanelState, shown: SideView | null, liveBehind: LiveView | null): SidePanelState {
  return applySide(state, toggleConflicts(shown, liveBehind))
}

export function applyBrowserMoved(state: SidePanelState, wasOpen: boolean, open: boolean, inPanel: boolean): SidePanelState {
  return applySide(state, browserMoved(state.side, wasOpen, open, inPanel))
}

export function applyLiveMoved(state: SidePanelState, kind: LiveView, wasOpen: boolean, open: boolean, inPanel: boolean): SidePanelState {
  return applySide(state, liveMoved(state.side, kind, wasOpen, open, inPanel))
}

export function applyOpenSide(state: SidePanelState, chatId: string, id: string | null): SidePanelState {
  const sideFocus = sideFocusAfter(state.sideFocus, chatId, id)
  if (state.side === 'btw' && state.sideFocus === sideFocus) return state
  return { ...state, side: 'btw', sideFocus }
}

export function applyOpenSides(state: SidePanelState): SidePanelState {
  if (state.side === 'btw' && state.sideFocus === null) return state
  return { ...state, side: 'btw', sideFocus: null }
}

export function applyOpenTodos(state: SidePanelState): SidePanelState {
  if (state.side === 'todos' && state.todosFocus === null) return state
  return { ...state, side: 'todos', todosFocus: null }
}

// The chip under a reply: the panel opens on the group that reply made.
export function applyOpenTodosAt(state: SidePanelState, chatId: string, itemId: string): SidePanelState {
  return { ...state, side: 'todos', todosFocus: { chatId, itemId, n: (state.todosFocus?.n ?? 0) + 1 } }
}

export function applyOpenDispatch(state: SidePanelState): SidePanelState {
  if (state.side === 'dispatch' && state.dispatchFocus === null) return state
  return { ...state, side: 'dispatch', dispatchFocus: null }
}

// Watch/View on an Agent row: the panel opens on that subagent's conversation.
export function applyOpenDispatchAt(state: SidePanelState, chatId: string, id: string): SidePanelState {
  return { ...state, side: 'dispatch', dispatchFocus: { chatId, id, n: (state.dispatchFocus?.n ?? 0) + 1 } }
}

// An agent message's X-ray button: the panel opens on that reply's timeline.
export function applyOpenXrayAt(state: SidePanelState, chatId: string, itemId: string): SidePanelState {
  return { ...state, side: 'xray', xrayFocus: { chatId, itemId, n: (state.xrayFocus?.n ?? 0) + 1 } }
}

// A shell block's run status: the panel opens on that run's log.
export function applyOpenProcessAt(state: SidePanelState, chatId: string, id: string): SidePanelState {
  return { ...state, side: 'processes', processFocus: { chatId, id, n: (state.processFocus?.n ?? 0) + 1 } }
}

// A conflicts panel file click: opens the Changes panel on that file (and base scope when available).
export function applyOpenChangesAt(state: SidePanelState, chatId: string, path: string, scope?: GitDiffScope): SidePanelState {
  return {
    ...state,
    side: 'changes',
    changesFocus: { chatId, path, ...(scope ? { scope } : {}), n: (state.changesFocus?.n ?? 0) + 1 }
  }
}

export function applyShowInChat(state: SidePanelState, chatId: string, itemId: string, query?: string): SidePanelState {
  return {
    ...state,
    showRequest: {
      chatId,
      itemId,
      ...(query !== undefined ? { query } : {}),
      n: (state.showRequest?.n ?? 0) + 1
    }
  }
}

// An outline row's click: the message goes near the top of the list, and tool runs stay as they are.
export function applyShowFromOutline(state: SidePanelState, chatId: string, itemId: string): SidePanelState {
  return { ...state, showRequest: { chatId, itemId, outline: true, n: (state.showRequest?.n ?? 0) + 1 } }
}

export function applyComposerFocus(state: SidePanelState): SidePanelState {
  return { ...state, composerFocus: state.composerFocus + 1 }
}

export function applyLiveAsk(state: SidePanelState, liveAsk: LiveAsk | null): SidePanelState {
  return state.liveAsk === liveAsk ? state : { ...state, liveAsk }
}

export function applyOpenTerminal(state: SidePanelState, chatId: string): SidePanelState {
  if (state.side === 'terminal' && state.terminalFor === chatId) return state
  return { ...state, side: 'terminal', terminalFor: chatId }
}

export function applyTerminalRequestKept(state: SidePanelState, shown: SideView | null, shownChatId: string | null): SidePanelState {
  const terminalFor = terminalRequestKept(state.terminalFor, shown, shownChatId)
  return state.terminalFor === terminalFor ? state : { ...state, terminalFor }
}

export function applyTerminalAsk(state: SidePanelState, terminalAsk: TerminalAsk): SidePanelState {
  return { ...state, side: 'terminal', terminalAsk }
}

export function applyTakeTerminalAsk(state: SidePanelState, key: number): SidePanelState {
  return state.terminalAsk?.key === key ? { ...state, terminalAsk: null } : state
}

export function applyOpenBrowserForRepick(state: SidePanelState, chatId: string, pickId: string): SidePanelState {
  return { ...state, side: 'browser', repick: { chatId, pickId } }
}

export function applyClearRepick(state: SidePanelState): SidePanelState {
  return state.repick === null ? state : { ...state, repick: null }
}

export function applyOpenBrowserForUrl(state: SidePanelState, chatId: string, url: string): SidePanelState {
  return { ...state, side: 'browser', pendingUrl: { chatId, url } }
}

export function applyClearPendingUrl(state: SidePanelState): SidePanelState {
  return state.pendingUrl === null ? state : { ...state, pendingUrl: null }
}

export interface SidePanelStore {
  getState(): SidePanelState
  subscribe(listener: () => void): () => void
  setSide(side: SideState): void
  close(liveBehind: LiveView | null): void
  toggle(shown?: SideState): void
  toggleChanges(shown: SideView | null, liveBehind: LiveView | null): void
  toggleConflicts(shown: SideView | null, liveBehind: LiveView | null): void
  browserMoved(wasOpen: boolean, open: boolean, inPanel: boolean): void
  liveMoved(kind: LiveView, wasOpen: boolean, open: boolean, inPanel: boolean): void
  openSide(chatId: string, id: string | null): void
  openSides(): void
  openTodos(): void
  openTodosAt(chatId: string, itemId: string): void
  openDispatch(): void
  openDispatchAt(chatId: string, id: string): void
  openLines(chatId: string, path: string, line?: number, text?: string): void
  openXrayAt(chatId: string, itemId: string): void
  openProcessAt(chatId: string, id: string): void
  openChangesAt(chatId: string, path: string, scope?: GitDiffScope): void
  showInChat(chatId: string, itemId: string, query?: string): void
  showFromOutline(chatId: string, itemId: string): void
  focusComposer(): void
  setLiveAsk(liveAsk: LiveAsk | null): void
  openTerminal(chatId: string): void
  keepTerminalRequest(shown: SideView | null, shownChatId: string | null): void
  askTerminalRun(chatId: string, messageId: string, command: string): void
  askTerminalFocus(chatId: string, id: string): void
  takeTerminalAsk(key: number): void
  openBrowserForRepick(chatId: string, pickId: string): void
  clearRepick(): void
  openBrowserForUrl(chatId: string, url: string): void
  clearPendingUrl(): void
}

export function createSidePanelStore(): SidePanelStore {
  let state: SidePanelState = initialSidePanelState
  let askSeq = 0
  const listeners = new Set<() => void>()

  const set = (next: SidePanelState): void => {
    if (next === state) return
    state = next
    for (const l of [...listeners]) l()
  }

  const getState = (): SidePanelState => state

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    getState,
    subscribe,
    setSide: (side) => set(applySide(state, side)),
    close: (liveBehind) => set(applyCloseSide(state, liveBehind)),
    toggle: (shown) => set(applyToggleSide(state, shown)),
    toggleChanges: (shown, liveBehind) => set(applyToggleChanges(state, shown, liveBehind)),
    toggleConflicts: (shown, liveBehind) => set(applyToggleConflicts(state, shown, liveBehind)),
    browserMoved: (wasOpen, open, inPanel) => set(applyBrowserMoved(state, wasOpen, open, inPanel)),
    liveMoved: (kind, wasOpen, open, inPanel) => set(applyLiveMoved(state, kind, wasOpen, open, inPanel)),
    openSide: (chatId, id) => set(applyOpenSide(state, chatId, id)),
    openSides: () => set(applyOpenSides(state)),
    openTodos: () => set(applyOpenTodos(state)),
    openTodosAt: (chatId, itemId) => set(applyOpenTodosAt(state, chatId, itemId)),
    openDispatch: () => set(applyOpenDispatch(state)),
    openDispatchAt: (chatId, id) => set(applyOpenDispatchAt(state, chatId, id)),
    openLines: (chatId, path, line, text) =>
      set({ ...state, side: 'lines', linesFocus: { chatId, path, line, text, n: (state.linesFocus?.n ?? 0) + 1 } }),
    openXrayAt: (chatId, itemId) => set(applyOpenXrayAt(state, chatId, itemId)),
    openProcessAt: (chatId, id) => set(applyOpenProcessAt(state, chatId, id)),
    openChangesAt: (chatId, path, scope) => set(applyOpenChangesAt(state, chatId, path, scope)),
    showInChat: (chatId, itemId, query) => set(applyShowInChat(state, chatId, itemId, query)),
    showFromOutline: (chatId, itemId) => set(applyShowFromOutline(state, chatId, itemId)),
    focusComposer: () => set(applyComposerFocus(state)),
    setLiveAsk: (liveAsk) => set(applyLiveAsk(state, liveAsk)),
    openTerminal: (chatId) => set(applyOpenTerminal(state, chatId)),
    keepTerminalRequest: (shown, shownChatId) => set(applyTerminalRequestKept(state, shown, shownChatId)),
    askTerminalRun: (chatId, messageId, command) =>
      set(applyTerminalAsk(state, { chatId, key: ++askSeq, kind: 'run', messageId, command })),
    askTerminalFocus: (chatId, id) => set(applyTerminalAsk(state, { chatId, key: ++askSeq, kind: 'focus', id })),
    takeTerminalAsk: (key) => set(applyTakeTerminalAsk(state, key)),
    openBrowserForRepick: (chatId, pickId) => set(applyOpenBrowserForRepick(state, chatId, pickId)),
    clearRepick: () => set(applyClearRepick(state)),
    openBrowserForUrl: (chatId, url) => set(applyOpenBrowserForUrl(state, chatId, url)),
    clearPendingUrl: () => set(applyClearPendingUrl(state))
  }
}
