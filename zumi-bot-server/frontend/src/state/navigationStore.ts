import { filterOnOpen, type InboxFilter } from './inbox'
import type { RailMode } from './railMode'
import {
  appsFromPath,
  archivedFromPath,
  chatIdFromPath,
  inboxFromPath,
  missionFromPath,
  routinesFromPath,
  settingsFromPath,
  todosFromPath,
  voiceFromPath,
  workflowsFromPath,
  type SettingsSection
} from './route'
import { NO_FILTER, type BoardFilter } from './todoBoard'
import type { TodoView } from './todoGrid'

export type View =
  | { kind: 'empty' }
  // The new-chat screen opened from an agent row: its agent picked and introduced, its folder not.
  | { kind: 'start' }
  | { kind: 'chat'; chatId: string }
  | { kind: 'editor'; filePath: string | null; focusMemory?: boolean }

// What the Routines mode shows in the main area: a saved routine, or a new one (id null).
export type RoutineView = { id: string | null } | null

// Settings take the whole window over whatever was open; usageChat filters the Usage section to one chat.
export type SettingsView = { section: SettingsSection; usageChat: string | null } | null

/**
 * What the Workflows mode shows, which is also its address. `fresh` marks a new, unsaved workflow's editor (its address
 * is plain `/workflows`); taken from a counter that only grows, so each New workflow gets an editor of its own.
 */
export interface WorkflowsRoute {
  workflowId: string | null
  runId: string | null
  /** The run's Audit log tab (only with a run). */
  audit?: boolean
  fresh?: number
}

export interface TodosPage {
  taskId: string | null
}

export interface InboxPageState {
  messageId: string | null
}

export interface InboxOpenFilter {
  filter: InboxFilter
  n: number
  focusNew?: boolean
}

export interface VoicePageState {
  start: boolean
}

export interface MissionPageState {
  popout: boolean
}

export interface JumpTarget {
  chatId: string
  itemId: string
  query?: string
}

export interface ParsedLocation {
  chatId: string | null
  settings: SettingsSection | null
  archived: { chatId: string | null } | null
  todos: TodosPage | null
  inbox: InboxPageState | null
  routines: { routine: RoutineView } | null
  workflows: WorkflowsRoute | null
  apps: { appId: string | null } | null
  voice: VoicePageState | null
  mission: MissionPageState | null
}

export interface NavigationState {
  view: View
  // Bumped per navigation into an editor so it starts fresh; a rename keeps the key and so keeps the user's state.
  editorKey: number
  pendingNav: (() => void) | null
  // On a small screen the sidebar is a drawer over the main area; this is whether it is out.
  navOpen: boolean
  mode: RailMode
  // A chat named by the URL, opened once the chat and agent lists are in; the main area stays blank until then.
  routeChat: string | null
  // A routine named by the URL is checked once the list is in (see routineMissing).
  routineView: RoutineView
  newRoutineKey: number
  // What the Workflows mode shows: the list, a workflow, or one of its runs; it is also the address.
  workflowsRoute: WorkflowsRoute
  // The pinned Mini-App open in Apps mode (`/apps/<id>`), or null for `/apps`.
  appsRouteId: string | null
  // Closed explicitly by each way out, not by a change of view: a view can change underneath (an agent deleted
  // elsewhere) while Settings stay open.
  settings: SettingsView
  // The Archived list in the sidebar's place, the way Settings' list takes it; the main area shows the chat opened from it.
  archive: boolean
  // The task board, over the main area with no column beside it (as the Inbox); `taskId` is the card open in its drawer.
  todosPage: TodosPage | null
  // Kanban each time the app starts; a switch to Grid lasts while the To-dos page is left and opened again.
  todosView: TodoView
  todosFilter: BoardFilter
  // The Inbox page: no column beside it; `messageId` is a message the address named, lit once and then dropped.
  inboxPage: InboxPageState | null
  inboxFilter: InboxFilter
  // A request to open the Inbox on a chip (a message's reminder chip); each new `n` is applied once by the page.
  inboxOpenFilter: InboxOpenFilter | null
  // The voice conversation page, over the whole app (which stays mounted under it, so an open editor keeps its edits); `start`: the address asked it to begin.
  voicePage: VoicePageState | null
  // Mission Control, over the whole app like the voice page (the app stays mounted, so Close finds everything as it was);
  // `popout` is the address of the pop-out window's page.
  missionPage: MissionPageState | null
  // A search hit waiting for its chat's view to mount: a request already there when the list mounts reads as handled.
  // No query: the Audit log's Show in chat, which opens the tool runs the call sits in.
  jump: JumpTarget | null
  // The searchable shortcut reference.
  shortcutSheet: boolean
  // The Ctrl+K palette.
  palette: boolean
}

/** Parses pathname + search through the route helpers (used both at initial load and on popstate). */
export function parseLocation(pathname: string, search = ''): ParsedLocation {
  return {
    chatId: chatIdFromPath(pathname),
    settings: settingsFromPath(pathname),
    archived: archivedFromPath(pathname),
    todos: todosFromPath(pathname),
    inbox: inboxFromPath(pathname),
    routines: routinesFromPath(pathname),
    workflows: workflowsFromPath(pathname),
    apps: appsFromPath(pathname),
    voice: voiceFromPath(pathname, search),
    mission: missionFromPath(pathname)
  }
}

/** Builds the initial navigation state from the parsed load-time URL and saved rail mode. */
export function createInitialNavigationState(parsed: ParsedLocation, savedRailMode: RailMode): NavigationState {
  return {
    view: { kind: 'empty' },
    editorKey: 0,
    pendingNav: null,
    navOpen: false,
    mode:
      parsed.chatId !== null
        ? 'agents'
        : parsed.routines !== null
          ? 'routines'
          : parsed.workflows !== null
            ? 'workflows'
            : parsed.apps !== null
              ? 'apps'
              : savedRailMode,
    routeChat: parsed.chatId ?? parsed.archived?.chatId ?? null,
    routineView: parsed.routines?.routine ?? null,
    newRoutineKey: 0,
    workflowsRoute: parsed.workflows ?? { workflowId: null, runId: null },
    appsRouteId: parsed.apps?.appId ?? null,
    settings: parsed.settings === null ? null : { section: parsed.settings, usageChat: null },
    archive: parsed.archived !== null,
    todosPage: parsed.todos,
    todosView: 'kanban',
    todosFilter: NO_FILTER,
    inboxPage: parsed.inbox,
    inboxFilter: 'all',
    inboxOpenFilter: null,
    voicePage: parsed.voice,
    missionPage: parsed.mission,
    jump: null,
    shortcutSheet: false,
    palette: false
  }
}

function sameView(a: View, b: View): boolean {
  if (a === b) return true
  if (a.kind !== b.kind) return false
  if (a.kind === 'chat' && b.kind === 'chat') return a.chatId === b.chatId
  if (a.kind === 'editor' && b.kind === 'editor') return a.filePath === b.filePath && a.focusMemory === b.focusMemory
  return true
}

function sameRoutineView(a: RoutineView, b: RoutineView): boolean {
  return a === b || (a !== null && b !== null && a.id === b.id)
}

function sameWorkflowsRoute(a: WorkflowsRoute, b: WorkflowsRoute): boolean {
  return a === b || (a.workflowId === b.workflowId && a.runId === b.runId && a.audit === b.audit && a.fresh === b.fresh)
}

function sameSettings(a: SettingsView, b: SettingsView): boolean {
  return a === b || (a !== null && b !== null && a.section === b.section && a.usageChat === b.usageChat)
}

function sameTodosPage(a: TodosPage | null, b: TodosPage | null): boolean {
  return a === b || (a !== null && b !== null && a.taskId === b.taskId)
}

function sameInboxPage(a: InboxPageState | null, b: InboxPageState | null): boolean {
  return a === b || (a !== null && b !== null && a.messageId === b.messageId)
}

function sameVoicePage(a: VoicePageState | null, b: VoicePageState | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start)
}

function sameMissionPage(a: MissionPageState | null, b: MissionPageState | null): boolean {
  return a === b || (a !== null && b !== null && a.popout === b.popout)
}

function sameJump(a: JumpTarget | null, b: JumpTarget | null): boolean {
  return a === b || (a !== null && b !== null && a.chatId === b.chatId && a.itemId === b.itemId && a.query === b.query)
}

export function applyView(state: NavigationState, view: View): NavigationState {
  return sameView(state.view, view) ? state : { ...state, view }
}

/** Updates the open editor's filePath after a rename without bumping `editorKey`. */
export function applyEditorSaved(state: NavigationState, filePath: string): NavigationState {
  if (state.view.kind !== 'editor' || state.view.filePath === filePath) return state
  return { ...state, view: { kind: 'editor', filePath } }
}

/** Leaves the editor when the agent being edited is deleted. */
export function applyAgentDeleted(state: NavigationState, filePath: string): NavigationState {
  if (state.view.kind !== 'editor' || state.view.filePath !== filePath) return state
  return { ...state, view: { kind: 'empty' } }
}

/** Leaves the chat view when the open chat is deleted. */
export function applyChatDeleted(state: NavigationState, chatId: string): NavigationState {
  if (state.view.kind !== 'chat' || state.view.chatId !== chatId) return state
  return { ...state, view: { kind: 'empty' } }
}

export function applyPendingNav(state: NavigationState, pendingNav: (() => void) | null): NavigationState {
  return state.pendingNav === pendingNav ? state : { ...state, pendingNav }
}

export function applyNavOpen(state: NavigationState, navOpen: boolean): NavigationState {
  return state.navOpen === navOpen ? state : { ...state, navOpen }
}

export function applyMode(state: NavigationState, mode: RailMode): NavigationState {
  return state.mode === mode ? state : { ...state, mode }
}

export function applyRouteChat(state: NavigationState, routeChat: string | null): NavigationState {
  return state.routeChat === routeChat ? state : { ...state, routeChat }
}

export function applyRoutineView(state: NavigationState, routineView: RoutineView): NavigationState {
  return sameRoutineView(state.routineView, routineView) ? state : { ...state, routineView }
}

/** Opens a saved routine or a fresh new-routine editor (bumping `newRoutineKey` when `id === null`). */
export function applyOpenRoutine(state: NavigationState, id: string | null): NavigationState {
  if (id === null) return { ...state, newRoutineKey: state.newRoutineKey + 1, routineView: { id: null } }
  return applyRoutineView(state, { id })
}

export function applyWorkflowsRoute(state: NavigationState, workflowsRoute: WorkflowsRoute): NavigationState {
  return sameWorkflowsRoute(state.workflowsRoute, workflowsRoute) ? state : { ...state, workflowsRoute }
}

export function applyAppsRouteId(state: NavigationState, appsRouteId: string | null): NavigationState {
  return state.appsRouteId === appsRouteId ? state : { ...state, appsRouteId }
}

export function applySettings(state: NavigationState, settings: SettingsView): NavigationState {
  return sameSettings(state.settings, settings) ? state : { ...state, settings }
}

export function applyTodosPage(state: NavigationState, todosPage: TodosPage | null): NavigationState {
  return sameTodosPage(state.todosPage, todosPage) ? state : { ...state, todosPage }
}

export function applyTodosView(state: NavigationState, todosView: TodoView): NavigationState {
  return state.todosView === todosView ? state : { ...state, todosView }
}

export function applyTodosFilter(state: NavigationState, todosFilter: BoardFilter): NavigationState {
  return state.todosFilter === todosFilter ? state : { ...state, todosFilter }
}

export function applyInboxFilter(state: NavigationState, inboxFilter: InboxFilter): NavigationState {
  return state.inboxFilter === inboxFilter ? state : { ...state, inboxFilter }
}

export function applyVoicePage(state: NavigationState, voicePage: VoicePageState | null): NavigationState {
  return sameVoicePage(state.voicePage, voicePage) ? state : { ...state, voicePage }
}

export function applyMissionPage(state: NavigationState, missionPage: MissionPageState | null): NavigationState {
  return sameMissionPage(state.missionPage, missionPage) ? state : { ...state, missionPage }
}

export function applyJump(state: NavigationState, jump: JumpTarget | null): NavigationState {
  return sameJump(state.jump, jump) ? state : { ...state, jump }
}

export function applyPalette(state: NavigationState, palette: boolean): NavigationState {
  return state.palette === palette ? state : { ...state, palette }
}

export function applyTogglePalette(state: NavigationState): NavigationState {
  return { ...state, palette: !state.palette }
}

/** Dismisses the narrow drawer and Mission Control overlay ahead of a guarded navigation. */
export function applyDismissNavAndMission(state: NavigationState): NavigationState {
  if (!state.navOpen && state.missionPage === null) return state
  return { ...state, navOpen: false, missionPage: null }
}

// On a small screen Settings opened from the account open on their section list, which is their drawer.
export function applyOpenSettings(
  state: NavigationState,
  section: SettingsSection,
  usageChat: string | null = null,
  navOpen = false
): NavigationState {
  const nextSettings = { section, usageChat }
  if (sameSettings(state.settings, nextSettings) && state.navOpen === navOpen) return state
  return { ...state, settings: nextSettings, navOpen }
}

// The view under Settings is still there, so leaving them returns to it.
export function applyCloseSettings(state: NavigationState): NavigationState {
  if (state.settings === null && !state.navOpen) return state
  return { ...state, settings: null, navOpen: false }
}

// The main area starts empty, so a live chat never shows beside the archived list. On a small screen it opens on
// the list, which is its drawer.
export function applyOpenArchived(state: NavigationState, navOpen = false): NavigationState {
  if (
    state.settings === null &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.archive &&
    state.view.kind === 'empty' &&
    state.navOpen === navOpen
  )
    return state
  return {
    ...state,
    settings: null,
    todosPage: null,
    inboxPage: null,
    archive: true,
    view: { kind: 'empty' },
    navOpen
  }
}

// A chat opened from the list stays open, with its archived note, once the sidebar is back.
export function applyCloseArchived(state: NavigationState): NavigationState {
  if (!state.archive && !state.navOpen) return state
  return { ...state, archive: false, navOpen: false }
}

// Like the Inbox: the board has no column, so a phone's drawer holds only the rail and closes on the pick. Opened again
// from Settings (or the page itself), it keeps the card it showed.
export function applyOpenTodos(state: NavigationState): NavigationState {
  const todosPage = state.todosPage ?? { taskId: null }
  if (
    state.settings === null &&
    !state.archive &&
    state.inboxPage === null &&
    state.todosPage === todosPage &&
    state.view.kind === 'empty' &&
    !state.navOpen
  )
    return state
  return {
    ...state,
    settings: null,
    archive: false,
    inboxPage: null,
    todosPage,
    view: { kind: 'empty' },
    navOpen: false
  }
}

// A card reminder's notification or an Inbox card's Open to-do opens its card on the board (the same page `/todos/<id>` loads).
export function applyOpenTodoCard(state: NavigationState, taskId: string): NavigationState {
  if (
    state.settings === null &&
    !state.archive &&
    state.inboxPage === null &&
    state.todosPage !== null &&
    state.todosPage.taskId === taskId &&
    state.view.kind === 'empty' &&
    !state.navOpen
  )
    return state
  return {
    ...state,
    settings: null,
    archive: false,
    inboxPage: null,
    todosPage: { taskId },
    view: { kind: 'empty' },
    navOpen: false
  }
}

// The Inbox has no column, so a phone's drawer holds only the rail and closes on the pick. Opened again from Settings
// (or the page itself), it stays as it was.
export function applyOpenInbox(state: NavigationState): NavigationState {
  const inboxFilter = filterOnOpen(state.inboxFilter, state.inboxPage !== null, null)
  const inboxPage = state.inboxPage ?? { messageId: null }
  if (
    state.settings === null &&
    !state.archive &&
    state.todosPage === null &&
    state.inboxFilter === inboxFilter &&
    state.inboxPage === inboxPage &&
    state.view.kind === 'empty' &&
    !state.navOpen
  )
    return state
  return {
    ...state,
    settings: null,
    archive: false,
    todosPage: null,
    inboxFilter,
    inboxPage,
    view: { kind: 'empty' },
    navOpen: false
  }
}

// The Inbox on its Reminders chip: from a chat's reminder chip, where the page may be closed or open on another chip.
export function applyOpenInboxReminders(state: NavigationState, focusNew = false): NavigationState {
  const inboxFilter = filterOnOpen(state.inboxFilter, state.inboxPage !== null, null, 'reminders')
  const inboxPage = state.inboxPage ?? { messageId: null }
  const inboxOpenFilter: InboxOpenFilter = {
    filter: 'reminders',
    n: (state.inboxOpenFilter?.n ?? 0) + 1,
    ...(focusNew ? { focusNew: true } : {})
  }
  return {
    ...state,
    settings: null,
    archive: false,
    todosPage: null,
    inboxFilter,
    inboxPage,
    inboxOpenFilter,
    view: { kind: 'empty' },
    navOpen: false
  }
}

// A shell notification click on a Notify message: the Inbox with that message lit.
export function applyOpenInboxMessage(state: NavigationState, messageId: string | null): NavigationState {
  // The named message must be on screen to be lit, so the chip goes back to All.
  const inboxFilter = filterOnOpen(state.inboxFilter, state.inboxPage !== null, messageId)
  // Always a new inboxPage, as before: the Inbox's [inboxPage] effect reloads Coach entries on every open.
  return {
    ...state,
    settings: null,
    archive: false,
    todosPage: null,
    inboxFilter,
    inboxPage: { messageId },
    view: { kind: 'empty' }
  }
}

// The New reminder box took its focus: drop the flag so a later visit to the Inbox does not ask again.
export function applyClearInboxFocusNew(state: NavigationState): NavigationState {
  if (!state.inboxOpenFilter?.focusNew) return state
  return { ...state, inboxOpenFilter: { filter: state.inboxOpenFilter.filter, n: state.inboxOpenFilter.n } }
}

// The address named a message: once it is lit, drop its id from the Inbox page state.
export function applyInboxFocused(state: NavigationState): NavigationState {
  if (state.inboxPage === null || state.inboxPage.messageId === null) return state
  return { ...state, inboxPage: { messageId: null } }
}

export function applyOpenMission(state: NavigationState): NavigationState {
  const missionPage = state.missionPage ?? { popout: false }
  if (!state.navOpen && state.missionPage === missionPage) return state
  return { ...state, navOpen: false, missionPage }
}

export function applyCloseMission(state: NavigationState): NavigationState {
  return state.missionPage === null ? state : { ...state, missionPage: null }
}

// The mic in the top bar: a tap, so the page may start listening at once.
export function applyOpenVoice(state: NavigationState): NavigationState {
  if (!state.navOpen && state.voicePage !== null && state.voicePage.start) return state
  return { ...state, navOpen: false, voicePage: { start: true } }
}

// Closes the views laid over the modes and switches to `mode`.
export function applySwitchMode(state: NavigationState, mode: RailMode): NavigationState {
  if (state.mode === mode && state.settings === null && !state.archive && state.todosPage === null && state.inboxPage === null) return state
  return {
    ...state,
    settings: null,
    archive: false,
    todosPage: null,
    inboxPage: null,
    mode
  }
}

// The rail's logo: the root (Agents' new-chat screen) from any view.
export function applyOpenHome(state: NavigationState): NavigationState {
  if (
    state.settings === null &&
    !state.archive &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.mode === 'agents' &&
    state.view.kind === 'empty' &&
    !state.navOpen
  )
    return state
  return {
    ...state,
    settings: null,
    archive: false,
    todosPage: null,
    inboxPage: null,
    mode: 'agents',
    view: { kind: 'empty' },
    navOpen: false
  }
}

/** Switches to Routines mode and opens a routine (or a fresh new-routine editor when `id === null`). */
export function applyGoToRoutine(state: NavigationState, id: string | null): NavigationState {
  const base = applySwitchMode(state, 'routines')
  return applyOpenRoutine(base, id)
}

/** Switches to Workflows mode and sets its route. */
export function applyGoToWorkflow(state: NavigationState, route: WorkflowsRoute): NavigationState {
  const base = applySwitchMode(state, 'workflows')
  return applyWorkflowsRoute(base, route)
}

/** Switches to Apps mode and sets the open app id. */
export function applyGoToApp(state: NavigationState, appId: string | null): NavigationState {
  const base = applySwitchMode(state, 'apps')
  return applyAppsRouteId(base, appId)
}

/** Opens the agent editor (always bumping `editorKey`); leaves To-dos/Inbox for Agents mode if open. */
export function applyOpenEditor(state: NavigationState, filePath: string | null, focusMemory = false): NavigationState {
  const leavingPage = state.todosPage !== null || state.inboxPage !== null
  const view: View = focusMemory ? { kind: 'editor', filePath, focusMemory } : { kind: 'editor', filePath }
  return {
    ...state,
    ...(leavingPage ? { todosPage: null, inboxPage: null, mode: 'agents' as const } : {}),
    editorKey: state.editorKey + 1,
    view
  }
}

/** Opens a chat in the current mode (leaving To-dos/Inbox for Agents mode if either was open). */
export function applyOpenChat(state: NavigationState, chatId: string): NavigationState {
  const leavingPage = state.todosPage !== null || state.inboxPage !== null
  const mode: RailMode = leavingPage ? 'agents' : state.mode
  const view: View = { kind: 'chat', chatId }
  if (state.mode === mode && state.todosPage === null && state.inboxPage === null && sameView(state.view, view)) return state
  return {
    ...state,
    mode,
    view,
    todosPage: null,
    inboxPage: null
  }
}

/** Leaves overlays for Agents mode, opens a chat, and optionally queues a jump target. */
export function applyOpenChatInAgents(state: NavigationState, chatId: string, jump?: JumpTarget): NavigationState {
  const view: View = { kind: 'chat', chatId }
  const nextJump = jump === undefined ? state.jump : jump
  if (
    state.settings === null &&
    !state.archive &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.mode === 'agents' &&
    sameView(state.view, view) &&
    sameJump(state.jump, nextJump)
  )
    return state
  return {
    ...state,
    settings: null,
    archive: false,
    todosPage: null,
    inboxPage: null,
    mode: 'agents',
    view,
    jump: nextJump
  }
}

// Opening a run's chat leaves Routines/Settings/To-dos/Inbox for Agents mode and opens the chat (leaving `archive` untouched).
export function applyOpenRunChat(state: NavigationState, chatId: string): NavigationState {
  const view: View = { kind: 'chat', chatId }
  if (
    state.settings === null &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.mode === 'agents' &&
    sameView(state.view, view)
  )
    return state
  return {
    ...state,
    settings: null,
    todosPage: null,
    inboxPage: null,
    mode: 'agents',
    view
  }
}

/** Queues a chat id for `routeChat` resolution (used by notification / Mission Control tile clicks). */
export function applyRouteToChat(state: NavigationState, chatId: string): NavigationState {
  if (!state.archive && state.todosPage === null && state.inboxPage === null && state.routeChat === chatId) return state
  return {
    ...state,
    archive: false,
    todosPage: null,
    inboxPage: null,
    routeChat: chatId
  }
}

/** Resolves a pending `routeChat` whose chat exists: clears overlays, switches to Agents mode, and opens the chat. */
export function applyResolveRouteChat(state: NavigationState, chatId: string): NavigationState {
  const view: View = { kind: 'chat', chatId }
  if (
    state.routeChat === null &&
    state.settings === null &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.mode === 'agents' &&
    sameView(state.view, view)
  )
    return state
  return {
    ...state,
    routeChat: null,
    settings: null,
    todosPage: null,
    inboxPage: null,
    mode: 'agents',
    view
  }
}

/** Resolves a pending `routeChat` whose chat no longer exists: clears overlays and shows the empty view. */
export function applyResolveRouteChatMissing(state: NavigationState): NavigationState {
  if (
    state.routeChat === null &&
    state.settings === null &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.view.kind === 'empty'
  )
    return state
  return {
    ...state,
    routeChat: null,
    settings: null,
    todosPage: null,
    inboxPage: null,
    view: { kind: 'empty' }
  }
}

/** The rail mode a popstate transition remembers (if any), evaluated against the state before `applyPopState`. */
export function popStateSavedMode(state: NavigationState, parsed: ParsedLocation): RailMode | null {
  if (parsed.voice !== null || parsed.mission !== null) return null
  if (parsed.settings !== null) return null
  if (parsed.routines !== null) return 'routines'
  if (parsed.todos !== null || parsed.inbox !== null) return null
  if (parsed.workflows !== null) return 'workflows'
  if (parsed.apps !== null) return 'apps'
  if (parsed.archived !== null) return null
  if (parsed.chatId === null && state.settings !== null) return null
  if (parsed.chatId === null) return 'agents'
  return null
}

/** Maps a browser `popstate` parsed location onto navigation slices. */
export function applyPopState(state: NavigationState, parsed: ParsedLocation): NavigationState {
  // The voice and Mission Control pages lie over the view they were opened from: Back to one, or away from it, only shows or hides the page.
  if (parsed.voice !== null || parsed.mission !== null) {
    if (sameVoicePage(state.voicePage, parsed.voice) && sameMissionPage(state.missionPage, parsed.mission)) return state
    return { ...state, voicePage: parsed.voice, missionPage: parsed.mission }
  }

  if (parsed.settings !== null) {
    const nextSettings = {
      section: parsed.settings,
      usageChat: state.settings?.section === parsed.settings ? state.settings.usageChat : null
    }
    if (state.voicePage === null && state.missionPage === null && sameSettings(state.settings, nextSettings)) return state
    return { ...state, voicePage: null, missionPage: null, settings: nextSettings }
  }

  if (parsed.routines !== null) {
    const isNew = parsed.routines.routine?.id === null
    if (
      !isNew &&
      state.voicePage === null &&
      state.missionPage === null &&
      state.settings === null &&
      !state.archive &&
      state.todosPage === null &&
      state.inboxPage === null &&
      state.mode === 'routines' &&
      sameRoutineView(state.routineView, parsed.routines.routine)
    )
      return state
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      archive: false,
      todosPage: null,
      inboxPage: null,
      mode: 'routines',
      // A fresh key, as New routine gives: after Discard the old editor would otherwise keep its edits.
      newRoutineKey: isNew ? state.newRoutineKey + 1 : state.newRoutineKey,
      routineView: parsed.routines.routine
    }
  }

  if (parsed.todos !== null) {
    if (
      state.voicePage === null &&
      state.missionPage === null &&
      state.settings === null &&
      !state.archive &&
      state.inboxPage === null &&
      sameTodosPage(state.todosPage, parsed.todos) &&
      state.view.kind === 'empty'
    )
      return state
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      archive: false,
      inboxPage: null,
      todosPage: parsed.todos,
      view: { kind: 'empty' }
    }
  }

  if (parsed.inbox !== null) {
    const inboxFilter = filterOnOpen(state.inboxFilter, state.inboxPage !== null, parsed.inbox.messageId)
    // Always the parsed inboxPage, as before: the Inbox's [inboxPage] effect reloads Coach entries on every visit.
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      archive: false,
      todosPage: null,
      inboxFilter,
      inboxPage: parsed.inbox,
      view: { kind: 'empty' }
    }
  }

  if (parsed.workflows !== null) {
    if (
      state.voicePage === null &&
      state.missionPage === null &&
      state.settings === null &&
      !state.archive &&
      state.todosPage === null &&
      state.inboxPage === null &&
      state.mode === 'workflows' &&
      sameWorkflowsRoute(state.workflowsRoute, parsed.workflows)
    )
      return state
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      archive: false,
      todosPage: null,
      inboxPage: null,
      mode: 'workflows',
      workflowsRoute: parsed.workflows
    }
  }

  if (parsed.apps !== null) {
    if (
      state.voicePage === null &&
      state.missionPage === null &&
      state.settings === null &&
      !state.archive &&
      state.todosPage === null &&
      state.inboxPage === null &&
      state.mode === 'apps' &&
      state.appsRouteId === parsed.apps.appId
    )
      return state
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      archive: false,
      todosPage: null,
      inboxPage: null,
      mode: 'apps',
      appsRouteId: parsed.apps.appId
    }
  }

  if (parsed.archived !== null) {
    const nextView: View = parsed.archived.chatId === null ? { kind: 'empty' } : state.view
    const nextRouteChat = parsed.archived.chatId === null ? state.routeChat : parsed.archived.chatId
    if (
      state.voicePage === null &&
      state.missionPage === null &&
      state.settings === null &&
      state.todosPage === null &&
      state.inboxPage === null &&
      state.archive &&
      sameView(state.view, nextView) &&
      state.routeChat === nextRouteChat
    )
      return state
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      todosPage: null,
      inboxPage: null,
      archive: true,
      view: nextView,
      routeChat: nextRouteChat
    }
  }

  // Back out of Settings to the root returns to the view under them, as their Back button does.
  if (parsed.chatId === null && state.settings !== null) {
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      settings: null,
      todosPage: null,
      inboxPage: null
    }
  }

  if (parsed.chatId === null) {
    // Back from Routines or Workflows to the root keeps the Agents view left there (the new-chat screen or an agent's
    // editor), as the rail's Agents entry does.
    const nextView: View = state.mode === 'agents' || state.view.kind === 'chat' ? { kind: 'empty' } : state.view
    if (
      state.voicePage === null &&
      state.missionPage === null &&
      !state.archive &&
      state.todosPage === null &&
      state.inboxPage === null &&
      state.mode === 'agents' &&
      sameView(state.view, nextView)
    )
      return state
    return {
      ...state,
      voicePage: null,
      missionPage: null,
      archive: false,
      todosPage: null,
      inboxPage: null,
      view: nextView,
      mode: 'agents'
    }
  }

  if (
    state.voicePage === null &&
    state.missionPage === null &&
    !state.archive &&
    state.todosPage === null &&
    state.inboxPage === null &&
    state.routeChat === parsed.chatId
  )
    return state
  return {
    ...state,
    voicePage: null,
    missionPage: null,
    archive: false,
    todosPage: null,
    inboxPage: null,
    routeChat: parsed.chatId
  }
}

export interface NavigationStoreDeps {
  initialLocation: ParsedLocation
  savedRailMode: RailMode
  /** Persists the rail mode when a navigation switches modes (no-op in popouts). */
  saveRailMode?(mode: RailMode): void
}

export interface NavigationStore {
  getState(): NavigationState
  subscribe(listener: () => void): () => void
  setView(view: View): void
  editorSaved(filePath: string): void
  agentDeleted(filePath: string): void
  chatDeleted(chatId: string): void
  setPendingNav(pendingNav: (() => void) | null): void
  setNavOpen(navOpen: boolean): void
  closeNav(): void
  setMode(mode: RailMode): void
  setRouteChat(routeChat: string | null): void
  setRoutineView(routineView: RoutineView): void
  openRoutine(id: string | null): void
  setWorkflowsRoute(route: WorkflowsRoute): void
  newWorkflow(): void
  setAppsRouteId(appId: string | null): void
  setSettings(settings: SettingsView): void
  setTodosPage(todosPage: TodosPage | null): void
  setTodosView(todosView: TodoView): void
  setTodosFilter(todosFilter: BoardFilter): void
  setInboxFilter(inboxFilter: InboxFilter): void
  setVoicePage(voicePage: VoicePageState | null): void
  setMissionPage(missionPage: MissionPageState | null): void
  setJump(jump: JumpTarget | null): void
  setPalette(palette: boolean): void
  setShortcutSheet(open: boolean): void
  togglePalette(): void
  dismissNavAndMission(): void
  openSettings(section: SettingsSection, usageChat?: string | null, navOpen?: boolean): void
  closeSettings(): void
  openArchived(navOpen?: boolean): void
  closeArchived(): void
  openTodos(): void
  openTodoCard(taskId: string): void
  openInbox(): void
  openInboxReminders(focusNew?: boolean): void
  openInboxMessage(messageId: string | null): void
  clearInboxFocusNew(): void
  inboxFocused(): void
  openMission(): void
  closeMission(): void
  openVoice(): void
  switchMode(mode: RailMode): void
  toMode(mode: RailMode): void
  openHome(): void
  goToRoutine(id: string | null): void
  goToWorkflow(route: WorkflowsRoute): void
  goToNewWorkflow(): void
  goToApp(appId: string | null): void
  openEditor(filePath: string | null, focusMemory?: boolean): void
  openChat(chatId: string): void
  openChatInAgents(chatId: string, jump?: JumpTarget): void
  openRunChat(chatId: string): void
  routeToChat(chatId: string): void
  resolveRouteChat(chatId: string): void
  resolveRouteChatMissing(): void
  applyPopState(parsed: ParsedLocation): void
}

export function createNavigationStore(deps: NavigationStoreDeps): NavigationStore {
  let state: NavigationState = createInitialNavigationState(deps.initialLocation, deps.savedRailMode)
  // A fresh number per New workflow, from a counter that only grows: a number used before may still be the key of the
  // editor a saved new workflow kept, which would then come back in place of a blank one.
  let newWorkflowSeq = 0
  const listeners = new Set<() => void>()

  const set = (next: NavigationState): void => {
    if (next === state) return
    state = next
    for (const l of [...listeners]) l()
  }

  const getState = (): NavigationState => state

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    getState,
    subscribe,
    setView: (view) => set(applyView(state, view)),
    editorSaved: (filePath) => set(applyEditorSaved(state, filePath)),
    agentDeleted: (filePath) => set(applyAgentDeleted(state, filePath)),
    chatDeleted: (chatId) => set(applyChatDeleted(state, chatId)),
    setPendingNav: (pendingNav) => set(applyPendingNav(state, pendingNav)),
    setNavOpen: (navOpen) => set(applyNavOpen(state, navOpen)),
    closeNav: () => set(applyNavOpen(state, false)),
    setMode: (mode) => {
      set(applyMode(state, mode))
      deps.saveRailMode?.(mode)
    },
    setRouteChat: (routeChat) => set(applyRouteChat(state, routeChat)),
    setRoutineView: (routineView) => set(applyRoutineView(state, routineView)),
    openRoutine: (id) => set(applyOpenRoutine(state, id)),
    setWorkflowsRoute: (route) => set(applyWorkflowsRoute(state, route)),
    newWorkflow: () => set(applyWorkflowsRoute(state, { workflowId: null, runId: null, fresh: ++newWorkflowSeq })),
    setAppsRouteId: (appId) => set(applyAppsRouteId(state, appId)),
    setSettings: (settings) => set(applySettings(state, settings)),
    setTodosPage: (todosPage) => set(applyTodosPage(state, todosPage)),
    setTodosView: (todosView) => set(applyTodosView(state, todosView)),
    setTodosFilter: (todosFilter) => set(applyTodosFilter(state, todosFilter)),
    setInboxFilter: (inboxFilter) => set(applyInboxFilter(state, inboxFilter)),
    setVoicePage: (voicePage) => set(applyVoicePage(state, voicePage)),
    setMissionPage: (missionPage) => set(applyMissionPage(state, missionPage)),
    setJump: (jump) => set(applyJump(state, jump)),
    setPalette: (palette) => set(applyPalette(state, palette)),
    setShortcutSheet: (shortcutSheet) => set({ ...state, shortcutSheet }),
    togglePalette: () => set(applyTogglePalette(state)),
    dismissNavAndMission: () => set(applyDismissNavAndMission(state)),
    openSettings: (section, usageChat, navOpen) => set(applyOpenSettings(state, section, usageChat, navOpen)),
    closeSettings: () => set(applyCloseSettings(state)),
    openArchived: (navOpen) => set(applyOpenArchived(state, navOpen)),
    closeArchived: () => set(applyCloseArchived(state)),
    openTodos: () => set(applyOpenTodos(state)),
    openTodoCard: (taskId) => set(applyOpenTodoCard(state, taskId)),
    openInbox: () => set(applyOpenInbox(state)),
    openInboxReminders: (focusNew) => set(applyOpenInboxReminders(state, focusNew)),
    openInboxMessage: (messageId) => set(applyOpenInboxMessage(state, messageId)),
    clearInboxFocusNew: () => set(applyClearInboxFocusNew(state)),
    inboxFocused: () => set(applyInboxFocused(state)),
    openMission: () => set(applyOpenMission(state)),
    closeMission: () => set(applyCloseMission(state)),
    openVoice: () => set(applyOpenVoice(state)),
    switchMode: (mode) => {
      const modeChanged = state.mode !== mode
      set(applySwitchMode(state, mode))
      if (modeChanged) deps.saveRailMode?.(mode)
    },
    toMode: (mode) => {
      set(applySwitchMode(state, mode))
      deps.saveRailMode?.(mode)
    },
    openHome: () => {
      set(applyOpenHome(state))
      deps.saveRailMode?.('agents')
    },
    goToRoutine: (id) => {
      set(applyGoToRoutine(state, id))
      deps.saveRailMode?.('routines')
    },
    goToWorkflow: (route) => {
      set(applyGoToWorkflow(state, route))
      deps.saveRailMode?.('workflows')
    },
    goToNewWorkflow: () => {
      set(applyGoToWorkflow(state, { workflowId: null, runId: null, fresh: ++newWorkflowSeq }))
      deps.saveRailMode?.('workflows')
    },
    goToApp: (appId) => {
      set(applyGoToApp(state, appId))
      deps.saveRailMode?.('apps')
    },
    openEditor: (filePath, focusMemory = false) => {
      const leavingPage = state.todosPage !== null || state.inboxPage !== null
      set(applyOpenEditor(state, filePath, focusMemory))
      if (leavingPage) deps.saveRailMode?.('agents')
    },
    openChat: (chatId) => {
      const leavingPage = state.todosPage !== null || state.inboxPage !== null
      set(applyOpenChat(state, chatId))
      if (leavingPage) deps.saveRailMode?.('agents')
    },
    openChatInAgents: (chatId, jump) => {
      set(applyOpenChatInAgents(state, chatId, jump))
      deps.saveRailMode?.('agents')
    },
    openRunChat: (chatId) => {
      set(applyOpenRunChat(state, chatId))
      deps.saveRailMode?.('agents')
    },
    routeToChat: (chatId) => set(applyRouteToChat(state, chatId)),
    resolveRouteChat: (chatId) => {
      set(applyResolveRouteChat(state, chatId))
      deps.saveRailMode?.('agents')
    },
    resolveRouteChatMissing: () => set(applyResolveRouteChatMissing(state)),
    applyPopState: (parsed) => {
      const savedMode = popStateSavedMode(state, parsed)
      set(applyPopState(state, parsed))
      if (savedMode !== null) deps.saveRailMode?.(savedMode)
    }
  }
}
