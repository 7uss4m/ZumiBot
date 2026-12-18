import { AUTOPILOT_REFUSALS } from '@zumibot/shared/autopilot'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ATTACH_MAX_BYTES, stageErrors } from '@zumibot/shared/attachments'
import type { CommandPick } from '@zumibot/shared/commands'
import { sideParts } from '@zumibot/shared/btw'
import { isArchived } from '@zumibot/shared/archive'
import type { SearchHit } from '@zumibot/shared/search'
import type { Routine, RoutinesSnapshot } from '@zumibot/shared/routines'
import { groupKey, type SidebarSection } from '@zumibot/shared/sidebarLayout'
import type { DesktopTarget } from '@zumibot/shared/desktop'
import type { IslandLayout, IslandWakeEvent } from '@zumibot/shared/island'
import type { FleetOpenTarget } from '@zumibot/shared/fleet'
import {
  isAccent,
  isGroup,
  type Accent,
  type AgentSummary,
  type ChatMeta,
  type ClaudeAccount,
  type ClaudeProfile,
  type ConnectionStatus,
  type StageResult,
  type ThemePref
} from '@zumibot/shared/types'
import { chatEngine, engineOfAgent, type AgyInfo, type CodexInfo, type GrokInfo, type OllamaInfo } from '@zumibot/shared/engine'
import { modelFits } from '@zumibot/shared/chatModel'
import { lastTurn, limitHit } from '@zumibot/shared/limitResume'
import { DEFAULT_EFFORT, engineChatEffort, engineChatMode } from '@zumibot/shared/chatRun'
import { api } from './api'
import { AgentBrowserContext, useAgentBrowser } from './useAgentBrowser'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ZUMI_LEARN_COMMAND } from '@zumibot/shared/learn'
import { ZUMI_TEACH_COMMAND } from '@zumibot/shared/teach'
import type { PickChip, PickRole } from '@zumibot/shared/picks'
import { addPick, pickRefs, removePick, setRole } from './state/draftPicks'
import { AgentDesktopContext, DesktopShowContext, useAgentDesktop } from './useAgentDesktop'
import { BrowserPanel } from './components/BrowserPanel'
import { LinkMenuContext } from './components/LinkMenu'
import { DesktopPanel } from './components/DesktopPanel'
import type { AskEnv } from './components/AskCard'
import { FilesPanel } from './components/FilesPanel'
import { GitChangesPanel } from './components/GitChangesPanel'
import { useChatFiles } from './useChatFiles'
import { useSideQuestions } from './useSideQuestions'
import { useTodos } from './useTodos'
import { useBoard } from './useBoard'
import { TodosPanel } from './components/TodosPanel'
import { useDispatch } from './useDispatch'
import { DispatchPanel } from './components/DispatchPanel'
import { XrayPanel } from './components/XrayPanel'
import { ProcessesPanel } from './components/ProcessesPanel'
import { TerminalPanel } from './components/TerminalPanel'
import { useChatTerminals, useTerminalAvailability, useTerminalCounts } from './useTerminals'
import { terminalButtonShown, type TerminalAsk } from './state/terminals'
import { useOutboundPeers } from './useOutboundPeers'
import { useProcessCounts, useProcesses } from './useProcesses'
import { processesBadge, processMark } from './state/processes'
import { DispatchLinkContext, type DispatchLink } from './components/dispatchLink'
import { RunLinkContext, type RunLink } from './components/runLink'
import { cliMissing } from './state/agentEngine'
import { dispatchBadge, linkState, waitingIds } from './state/dispatchPanel'
import { TodoBoard } from './components/TodoBoard'
import { TodoCardEnvContext, type TodoCardEnv } from './components/TodoCard'
import { NO_FILTER, boardBadge, type BoardFilter } from './state/todoBoard'
import type { TodoView } from './state/todoGrid'
import { INITIAL_LIVE_VOICE_STATE, isVoiceAssistant, type LiveVoiceState } from '@zumibot/shared/liveVoice'
import { LiveVoiceBody, LiveVoicePanel } from './components/LiveVoicePanel'
import { InboxPage } from './components/InboxPage'
import { InboxMessages } from './components/InboxMessages'
import { InboxWaiting } from './components/InboxWaiting'
import { InboxReminders } from './components/InboxReminders'
import { useInboxMessages, useMarkInboxSeen } from './net/useInboxMessages'
import { useCoach } from './net/useCoach'
import { useRatings } from './net/useRatings'
import { useReminders } from './net/useReminders'
import { useWorkflowApprovals } from './net/useWorkflowApprovals'
import { useTurnCosts } from './net/useTurnCosts'
import { useInboxHolds } from './useInboxHolds'
import { useFleet } from './useFleet'
import { answerPayload, buildReport, inboxCount, mergeForeign, type ForeignOrigin } from './state/fleet'
import {
  answeredLine,
  anyNewMessage,
  countText,
  filterOnOpen,
  heldSeenAt,
  loadKey,
  messageView,
  needsOlder,
  ownPending,
  waitingChats,
  waitingEntries,
  type InboxAnswer,
  type InboxFilter,
  type WaitingEntry
} from './state/inbox'
import { historyComplete, panelView } from './state/todosPanel'
import { SidePanel } from './components/SidePanel'
import { routeSend, sideThreads } from './state/sideQuestions'
import { learnRequest } from './state/learn'
import { remindRest } from '@zumibot/shared/reminders'
import type { ChatRating } from '@zumibot/shared/ratings'
import { remindersByItem, upcoming } from './state/reminders'
import { clearNotice, setNotice, startedNotice, type SendNotice } from './state/sendNotices'
import { browserZone } from './state/later'
import { useNotifications } from './useNotifications'
import { useTalkShown, useVoiceStatus } from './useDictation'
import { VoiceTalkView } from './components/VoiceTalkView'
import { applyPeerAsk, askableAgents, type PeerLiveMap } from './state/agentAsk'
import { chatToOpen, islandAgents, islandMarks, popupAgentOf, type IslandTarget } from './state/island'
import {
  wakeBufferPush,
  wakeBufferStart,
  wakeBufferTalkStarted,
  wakeReplay,
  wakeTimedOut,
  WAKE_TIMEOUT_MS,
  type WakeBuffer
} from './state/wakeBuffer'
import { islandOpenAsk, islandTargetOf, popupAfterTalk, recentRows, sameTarget } from './state/islandView'
import { useSidebarLayout } from './useSidebarLayout'
import { AgentEditor, type EditorHandle, type SavedAgent } from './components/AgentEditor'
import { ArchivedNav } from './components/ArchivedNav'
import { BotIcon } from './components/BotIcon'
import { ChatView } from './components/ChatView'
import { screenCapture, setPendingLooks } from './screenCapture'
import { ClaudeBanner } from './components/ClaudeBanner'
import { HubRetry } from './components/HubRetry'
import { canRetryHub, errorAfterHub, type AppError } from './state/hubError'
import { CloneRoomDialog } from './components/CloneRoomDialog'
import { TeachPanel, type TeachFrame } from './components/TeachPanel'
import { AgentPackImport } from './components/AgentPackImport'
import type { InviteScope } from '@zumibot/shared/invite'
import { ExportDialog } from './components/ExportDialog'
import { InviteDialog } from './components/InviteDialog'
import { MAKE_REPEATABLE, repeatableRequest, type RepeatablePick } from './state/makeRepeatable'
import { ConfirmDialog } from './components/ConfirmDialog'
import { UpdateHost } from './components/UpdateHost'
import { ConnectionBar, OFFLINE_REASON } from './components/ConnectionBar'
import { AppLinkContext } from './components/Markdown'
import { islandLinkTarget, pathToOpen } from './state/appLink'
import { forkDraftKey, parseForkDraft, staysInPopout } from './state/popout'
import { IslandNewChat, IslandView, type IslandIcon, type IslandPopup } from './components/IslandView'
import { CONNECTION_GRACE_MS, connectionBarLabel } from './state/connectionBar'
import { FolderPickerHost } from './components/FolderPickerHost'
import { MemberStack } from './components/MemberStack'
import { MobileBar } from './components/MobileBar'
import { PopoutGone, PopoutHeader } from './components/PopoutHeader'
import { isMac } from './components/WorkflowMenu'
import { NewChatView } from './components/NewChatView'
import { RoutineEditor } from './components/RoutineEditor'
import { RoutinesSidebar } from './components/RoutinesSidebar'
import { Sidebar } from './components/Sidebar'
import { SettingsNav, SettingsPage } from './components/Settings'
import { Rail, type RailEntry } from './components/Rail'
import { MissionControl } from './components/MissionControl'
import { TabBar } from './components/TabBar'
import { CommandPalette } from './components/CommandPalette'
import { ViewerHost } from './components/FileViewer'
import type { PaletteSources, PaletteTarget } from './state/commandPalette'
import { WorkflowsMode, WorkflowsNav, type WorkflowsRoute } from './components/WorkflowsMode'
import { useBoardAgents } from './net/useBoardAgents'
import { useWorkflows } from './net/useWorkflows'
import { anyWaiting as anyWorkflowWaiting } from './state/workflows'
import { AppsSidebar } from './components/AppsSidebar'
import { MiniAppView } from './components/MiniAppView'
import { useMiniApps } from './net/useMiniApps'
import { miniAppUpdateDraft } from './state/miniApps'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import { ProcessMark, SidePanelMenu, SidePanelToggle } from './components/SidePanelMenu'
import { loadRailMode, saveRailMode as storeRailMode, type RailMode } from './state/railMode'
import { anyWaiting } from './state/routinesList'
import { errorMessage } from './errors'
import { NARROW_QUERY, useNarrow } from './media'
import { watchMode } from './net/modeProbe'
import { editorTarget } from './state/editorLink'
import { refFileName, type RefTarget } from '@zumibot/shared/refs'
import { islandBridge } from './net/island'
import { SplitPane } from './components/SplitPane'
import { loadSplitChat, saveSplitChat, splitStillValid } from './state/splitView'
import { openChatWindow, popoutBridge, popoutChatId } from './net/popout'
import { canPopOutMission, openChatFromMessage, openFromPopout, popOutMission } from './net/missionWindow'
import { onBeforeSignedOut } from './net/signedOut'
import { accentFromStorage, applyAccent, applyTheme, cacheAccent, cacheTheme, themeFromStorage } from './theme'
import { applyApprovalCount, mergeApprovalCounts, type ApprovalReply } from './state/approvals'
import { anyUnread, listedChats, unreadElsewhere } from './state/unread'
import { liveChats } from './state/archive'
import { chatPanelId, splitEmbedChats } from './state/embeds'
import { loadDrafts, saveDrafts, sessionDrafts } from './state/draftStore'
import { createGate, isNotConnected, pendingFromItems } from './state/resync'
import { rpcAnswer, type PeerReplyPress } from './state/peerReply'
import {
  addStaging,
  draftFileName,
  emptyDraftFiles,
  hasRef,
  isStaging,
  readyIds,
  removeFile,
  settle,
  type DraftFiles,
  type FileOrigin
} from './state/draftFiles'
import {
  applyPush,
  emptyChatView,
  loadedPage,
  newChatView,
  prependPage,
  renameViewAuthors,
  skipPush,
  type ChatViewState
} from './state/chatView'
import { loadFailed, loadStarted, onItemsPush, onLoaded, unsynced, type ItemSync } from './state/itemSync'
import { failSend, retried, unconfirmed, unqueued, type PendingSend, type UserItem } from './state/pendingSends'
import { forgetPreview, rememberPreview } from './state/localPreviews'
import { agentDefaultCwd, emptyNewChatDraft, newChatTarget, newGroupTarget, renameDraftAgent, type NewChatDraft } from './state/newChat'
import { failureMessage, quietRejection, rejectedSendState, shouldRestoreDraft } from './state/sendFailure'
import { applyAgentRenames, chatTitle, reusableChat, type NewChatFolder } from './state/sidebarTree'
import { isScratchRoot } from '@zumibot/shared/scratch'
import { friendlyText } from './state/agentNames'
import { itemKeys, placeAfter } from './state/sidebarLayout'
import { isCouncil } from '@zumibot/shared/council'
import { canSummarizeView } from './state/cloneRoom'
import { afterInstall } from './state/agentPackImport'
import { CONTINUE_TEXT, findAgent, memberAgents, workingMembers } from './state/groupChat'
import { barTitle, pendingElsewhere } from './state/mobileBar'
import { settingsLabel, shownSection, visibleSections } from './state/settings'
import { sendsAsTask } from './state/tasks'
import type { SendHow } from './state/sendKeys'
import { explainText } from './state/reply'
import { explainFileText, filesCount, withFileQuote } from './state/filesPanel'
import {
  browserMoved,
  closeSide,
  isChatView,
  isOpenBrowser,
  isOpenDesktop,
  liveMoved,
  panelLive,
  pendingHandoff,
  shownSide,
  sideFocusAfter,
  toggleChanges,
  terminalRequestKept,
  toggleTerminal,
  toggleSide,
  type LiveView,
  type SideFocus,
  type SideState
} from './state/sidePanel'
import { useGitStatus } from './useGitStatus'
import { desktopApprovalPending } from './state/desktopView'
import { screenPending } from './state/screenShare'
import {
  MISSION,
  MISSION_POPOUT,
  VOICE,
  appsFromPath,
  appsPath,
  archivedFromPath,
  archivedPath,
  chatIdFromPath,
  historyStep,
  inboxFromPath,
  inboxPath,
  missionFromPath,
  pathFor,
  routinesFromPath,
  routinesPath,
  settingsFromPath,
  settingsPath,
  todosFromPath,
  todosPath,
  voiceFromPath,
  workflowsFromPath,
  workflowsPath,
  type SettingsSection
} from './state/route'

// Unsent text saved at an expiry sign-out, read once at load ('new' = the new-chat screen's text).
const restoredDrafts = loadDrafts(sessionDrafts())
const { new: restoredNewText = '', ...restoredChatDrafts } = restoredDrafts
// The chat or Settings section the page was loaded at (a reload, or a saved link).
const loadedAtChat = chatIdFromPath(location.pathname)
const loadedAtSettings = settingsFromPath(location.pathname)
const loadedAtArchived = archivedFromPath(location.pathname)
const loadedAtTodos = todosFromPath(location.pathname)
const loadedAtInbox = inboxFromPath(location.pathname)
const loadedAtRoutines = routinesFromPath(location.pathname)
const loadedAtWorkflows = workflowsFromPath(location.pathname)
const loadedAtApps = appsFromPath(location.pathname)
const loadedAtVoice = voiceFromPath(location.pathname, location.search)
const loadedAtMission = missionFromPath(location.pathname)
// The Mission Control pop-out window: this page shows only Mission Control, like the island page shows only the island.
const missionPopout = loadedAtMission?.popout === true
// Pages that draw none of the app's lists or views (the island, the Mission Control pop-out): they load none of them.
// A chat popout does load what its one chat shows, so it is not in this one (see pageMode).
const noApp = islandBridge !== null || missionPopout

export type View =
  | { kind: 'empty' }
  // The new-chat screen opened from an agent row: its agent picked and introduced, its folder not.
  | { kind: 'start' }
  | { kind: 'chat'; chatId: string }
  | { kind: 'editor'; filePath: string | null; focusMemory?: boolean }

// What the Routines mode shows in the main area: a saved routine, or a new one (id null).
export type RoutineView = { id: string | null } | null

// A live view the Inbox opens in the chat it moves to: an approval card's desktop, or a handoff's desktop or browser.
type LiveAsk =
  | { kind: 'desktop'; chatId: string; agent: string; point: { x: number; y: number } | null }
  | { kind: 'handoff'; chatId: string; surface: 'desktop' | 'browser'; target: { agent: string; chatId: string; requestId: string } }

// Settings take the whole window over whatever was open; usageChat filters the Usage section to one chat.
type SettingsView = { section: SettingsSection; usageChat: string | null } | null

const noRoutines: RoutinesSnapshot = { routines: [], runs: {} }
// One shared empty list, so a chat without picks does not re-render its composer on every App render.
const NO_PICKS: PickChip[] = []
const NO_RATINGS: readonly ChatRating[] = []
const MINUTE_MS = 60_000
const ACCOUNT_REFRESH_MS = 1000
const POPOUT_TOAST_MS = 4000
const POPOUT_CLOSE_WAIT_MS = 150
const NO_SECTIONS: readonly SidebarSection[] = [] // while the sidebar layout loads

// Test-only: main passes ZUMIBOT_TEST_OPEN=editor:<file> as ?testOpen=<file>.
const testOpenFile = (): string | null => new URLSearchParams(location.search).get('testOpen')

function upsertChat(list: ChatMeta[], meta: ChatMeta): ChatMeta[] {
  return list.some((c) => c.id === meta.id) ? list.map((c) => (c.id === meta.id ? meta : c)) : [...list, meta]
}

// Opening a chat or an editor leaves the new-chat screen's group mode; its text and picks stay.
const leaveGroupMode = (d: NewChatDraft): NewChatDraft => (d.mode === 'single' ? d : { ...d, mode: 'single' })

// Only a desktop shell new enough to have the island offers its Settings section.
const hasIsland = api.desktop?.island !== undefined

// A chat popped out into a window of its own (`/chat/<id>?popout=1`): that one chat, no rail, sidebar, palette or history.
const popout = popoutChatId !== null

// Every page mode: the island, a chat popout and the Mission Control pop-out. None is the notification device or walks
// the history, and none draws the palette; what only the main window owns stays with it.
const pageMode = noApp || popout

/** The rail mode the main page reopens in. A popout has no rail, so it never overwrites the main window's. */
function rememberRailMode(m: RailMode): void {
  if (!popout) storeRailMode(m)
}

/**
 * Where a popout sends what it does not show (another chat, a workflow run, Settings): the main window, moved to that
 * path, on the desktop; a new tab in a browser. Null only brings the main window forward (an agent's editor has no path).
 */
function openOutsidePopout(path: string | null): void {
  if (popoutBridge) popoutBridge.openMain(path)
  else window.open(path ?? '/', '_blank')
}

/** The main page's contexts. A popout's own address never changes, so its in-app links open outside it. */
function MainContexts({
  todoCardEnv,
  openInAgentBrowser,
  children
}: {
  todoCardEnv: ComponentProps<typeof TodoCardEnvContext.Provider>['value']
  openInAgentBrowser?: (url: string) => void
  children: ReactNode
}) {
  return (
    <TodoCardEnvContext.Provider value={todoCardEnv}>
      <LinkMenuContext.Provider value={{ openInAgentBrowser }}>
        <AppLinkContext.Provider value={popout ? openOutsidePopout : null}>{children}</AppLinkContext.Provider>
      </LinkMenuContext.Provider>
    </TodoCardEnvContext.Provider>
  )
}

export default function App() {
  const [agents, setAgents] = useState<AgentSummary[]>([])
  // Chats Rename with AI is naming now, for their sidebar rows.
  const [naming, setNaming] = useState<ReadonlySet<string>>(() => new Set())
  const [chats, setChats] = useState<ChatMeta[]>([])
  const [view, setView] = useState<View>({ kind: 'empty' })
  const [chatViews, setChatViews] = useState<Record<string, ChatViewState>>({})
  // undefined until the first status check resolves; null means the claude binary was not found
  const [claudePath, setClaudePath] = useState<string | null | undefined>(undefined)
  // What Codex reports here: a Codex chat's composer waits on codex, not claude. Undefined until it answers (counted as found).
  const [codexInfo, setCodexInfo] = useState<CodexInfo | undefined>(undefined)
  const [agyInfo, setAgyInfo] = useState<AgyInfo | undefined>(undefined)
  const [ollamaInfo, setOllamaInfo] = useState<OllamaInfo | undefined>(undefined)
  const [grokInfo, setGrokInfo] = useState<GrokInfo | undefined>(undefined)
  const [liveVoice, setLiveVoice] = useState<LiveVoiceState>(INITIAL_LIVE_VOICE_STATE)
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false)
  const [islandLiveVoiceOpen, setIslandLiveVoiceOpen] = useState(false)
  const [error, setError] = useState<AppError | null>(null)
  // Per chat, so they survive switching chats mid-turn and a late send rejection still has somewhere to land.
  const [drafts, setDrafts] = useState<Record<string, string>>(restoredChatDrafts)
  // Files waiting to go with each chat's next message, keyed by chat id ('new' for the new-chat screen).
  const [draftFiles, setDraftFiles] = useState<Record<string, DraftFiles>>({})
  // Elements picked in the Browser panel waiting to go with each chat's next message (same lifetime as the files).
  const [draftPicks, setDraftPicks] = useState<Record<string, PickChip[]>>({})
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({})
  // The info line beside the send error: a workflow a chat's `/run-workflow` started. The chat's next send clears it.
  const [sendNotices, setSendNotices] = useState<Record<string, SendNotice>>({})
  // Chats loading an older page of their history (the user scrolled up to it).
  const [loadingOlder, setLoadingOlder] = useState<Record<string, boolean>>({})
  // Messages sent but not yet in their chat's items (drawn as sent at once), and ones that never got there.
  const [pendingSends, setPendingSends] = useState<Record<string, PendingSend[]>>({})
  // The agent message each chat's next message replies to, by message id.
  const [replies, setReplies] = useState<Record<string, string>>({})
  // Whether each chat shows its tool runs open: one toggle for every run in the chat.
  const [toolsOpen, setToolsOpen] = useState<Record<string, boolean>>({})
  // The no-chat-open screen's text and picks; kept while other views are open, cleared once sent.
  const [newDraft, setNewDraft] = useState<NewChatDraft>({ ...emptyNewChatDraft, text: restoredNewText })
  // Pending approval requests per chat, from main's `approvals` pushes.
  const [approvals, setApprovals] = useState<Record<string, number>>({})
  // What each running peer ask last said (the `peerAsk` pushes), per chat and handle; a chat that is not loaded needs no view.
  const [peerLive, setPeerLive] = useState<PeerLiveMap>({})
  const outboundPeers = useOutboundPeers()
  const [theme, setTheme] = useState<ThemePref | null>(null)
  // The chosen theme shows on the page, is kept for the next load's first paint, and reaches the desktop shell's window.
  useEffect(() => {
    if (theme === null) return
    applyTheme(theme)
    cacheTheme(theme)
    api.desktop?.setTheme(theme)
  }, [theme])
  const [accent, setAccent] = useState<Accent | null>(null)
  useEffect(() => {
    if (accent === null) return
    applyAccent(accent)
    cacheAccent(accent)
  }, [accent])
  // The island and pop-out windows share the main window's origin: their page loads the theme once, so a change made in
  // the main window's Settings reaches them through the cached key's storage event. The color theme travels the same way.
  useEffect(() => {
    if (!pageMode) return // the island and the popouts follow the theme the main window picks
    const onStorage = (e: StorageEvent): void => {
      const next = themeFromStorage(e.key, e.newValue)
      if (next) setTheme(next)
      const nextAccent = accentFromStorage(e.key, e.newValue)
      if (nextAccent) setAccent(nextAccent)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const [account, setAccount] = useState<ClaudeAccount | null>(null)
  const [claudeProfiles, setClaudeProfiles] = useState<ClaudeProfile[]>([])
  // Bumped per navigation into an editor so it starts fresh; a rename keeps the key and so keeps the user's state.
  const [editorKey, setEditorKey] = useState(0)
  // Reconnecting disables send; the first connect is a plain load, later ones a resync.
  const [connection, setConnection] = useState<ConnectionStatus>('reconnecting')
  const [everConnected, setEverConnected] = useState(false)
  const [graceElapsed, setGraceElapsed] = useState(false)
  const [pendingNav, setPendingNav] = useState<(() => void) | null>(null)
  // The room the Clone room dialog copies (or the single chat Continue with… hands on), as it was when the dialog opened:
  // a source deleted meanwhile fails on the server, and the dialog shows why.
  const [cloneSource, setCloneSource] = useState<ChatMeta | null>(null)
  const [teachOpen, setTeachOpen] = useState(false)
  // The Export dialog: a chat, and the agent message whose reply it offers (null = the whole chat only).
  const [exportTarget, setExportTarget] = useState<{ chat: ChatMeta; item: string | null } | null>(null)
  const [inviteTarget, setInviteTarget] = useState<{ scope: InviteScope; title: string } | null>(null)
  // The Import agent pack dialog: the file it stages (the key remounts it for the same file chosen twice), and the line shown once it installed.
  const [packImport, setPackImport] = useState<{ file: File; key: number } | null>(null)
  const [packNotice, setPackNotice] = useState<string | null>(null)
  // The agent to open in Agent Studio once the agents list holds it (an install's push may come after its answer).
  const [openAfterImport, setOpenAfterImport] = useState<string | null>(null)
  // On a small screen the sidebar is a drawer over the main area; this is whether it is out.
  const [navOpen, setNavOpen] = useState(false)
  const navToggle = useRef<HTMLButtonElement>(null)
  const [mode, setMode] = useState<RailMode>(() =>
    loadedAtChat !== null
      ? 'agents'
      : loadedAtRoutines !== null
        ? 'routines'
        : loadedAtWorkflows !== null
          ? 'workflows'
          : loadedAtApps !== null
            ? 'apps'
            : loadRailMode()
  )
  // A chat named by the URL, opened once the chat and agent lists are in; the main area stays blank until then.
  const [routeChat, setRouteChat] = useState<string | null>(loadedAtChat ?? loadedAtArchived?.chatId ?? null)
  const [chatsLoaded, setChatsLoaded] = useState(false)
  const [agentsLoaded, setAgentsLoaded] = useState(false)
  const [routines, setRoutines] = useState<RoutinesSnapshot>(noRoutines)
  const [routinesLoaded, setRoutinesLoaded] = useState(false)
  const workflows = useWorkflows(connection === 'connected' && !noApp)
  const miniApps = useMiniApps(connection === 'connected' && !noApp)
  // A routine named by the URL is checked once the list is in (see routineMissing).
  const [routineView, setRoutineView] = useState<RoutineView>(loadedAtRoutines?.routine ?? null)
  const [newRoutineKey, setNewRoutineKey] = useState(0)
  // What the Workflows mode shows: the list, a workflow, or one of its runs; it is also the address.
  const [workflowsRoute, setWorkflowsRoute] = useState<WorkflowsRoute>(loadedAtWorkflows ?? { workflowId: null, runId: null })
  // The pinned Mini-App open in Apps mode (`/apps/<id>`), or null for `/apps`.
  const [appsRouteId, setAppsRouteId] = useState<string | null>(loadedAtApps?.appId ?? null)
  // Per-app external reload counters incremented when state is reset from AppsSidebar.
  const [miniAppReloads, setMiniAppReloads] = useState<Record<string, number>>({})
  // Closed explicitly by each way out, not by a change of view: a view can change underneath (an agent deleted
  // elsewhere) while Settings stay open.
  const [settings, setSettings] = useState<SettingsView>(loadedAtSettings === null ? null : { section: loadedAtSettings, usageChat: null })
  // The Archived list in the sidebar's place, the way Settings' list takes it; the main area shows the chat opened from it.
  const [archive, setArchive] = useState(loadedAtArchived !== null)
  // The task board, over the main area with no column beside it (as the Inbox); `taskId` is the card open in its drawer.
  const [todosPage, setTodosPage] = useState<{ taskId: string | null } | null>(loadedAtTodos)
  // Kanban each time the app starts; a switch to Grid lasts while the To-dos page is left and opened again.
  const [todosView, setTodosView] = useState<TodoView>('kanban')
  const [todosFilter, setTodosFilter] = useState<BoardFilter>(NO_FILTER)
  // The Inbox page: no column beside it; `messageId` is a message the address named, lit once and then dropped.
  const [inboxPage, setInboxPage] = useState<{ messageId: string | null } | null>(loadedAtInbox)
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all')
  // A request to open the Inbox on a chip (a message's reminder chip); each new `n` is applied once by the page.
  const [inboxOpenFilter, setInboxOpenFilter] = useState<{ filter: InboxFilter; n: number; focusNew?: boolean } | null>(null)
  // The voice conversation page, over the whole app (which stays mounted under it, so an open editor keeps its edits); `start`: the address asked it to begin.
  const [voicePage, setVoicePage] = useState<{ start: boolean } | null>(loadedAtVoice)
  // Mission Control, over the whole app like the voice page (the app stays mounted, so Close finds everything as it was);
  // `popout` is the address of the pop-out window's page.
  const [missionPage, setMissionPage] = useState<{ popout: boolean } | null>(loadedAtMission)
  const talkShown = useTalkShown()
  // The shell runs the wake word only where voice requests work; the island page has no such bridge.
  useEffect(() => {
    if (!islandBridge) api.desktop?.island?.reportWake?.(talkShown)
  }, [talkShown])
  const voiceStatus = useVoiceStatus()
  // Sign-out lives on a server that holds a login; unknown until the server answers, so Account stays hidden till then.
  const [vps, setVps] = useState(false)
  useEffect(
    () =>
      watchMode(api.connection.onStatus, api.session.mode, (m) => {
        setVps(m === 'vps')
        editorTarget.setMode(m, location.hostname)
      }),
    []
  )
  // The right side panel (its list, Files, side questions, the browser or the desktop): one for every chat, so a chat view follows
  // the open chat. A Show in chat asks the list to scroll to an item; `n` makes a repeat of the same item a new request.
  // `composerFocus` is bumped when a file quote went into a draft.
  const [side, setSide] = useState<SideState>(null)
  // Set where the shown chat and the live views are known, below: Esc needs both and is wired before them.
  const listShown = useRef(false) // a chat view (the list, Files, side questions) is on screen, not just chosen
  const liveBehind = useRef<LiveView | null>(null) // a browser or desktop open in the panel waits behind a chat view
  const [sideFocus, setSideFocus] = useState<SideFocus | null>(null)
  // A reply chip asks the To-dos view to scroll to that reply's group (keyed by the reply's item id).
  const [todosFocus, setTodosFocus] = useState<{ chatId: string; itemId: string; n: number } | null>(null)
  const [dispatchFocus, setDispatchFocus] = useState<{ chatId: string; id: string; n: number } | null>(null)
  // Turn X-ray's reply; `n` makes a repeat of the same reply load again.
  const [xrayFocus, setXrayFocus] = useState<{ chatId: string; itemId: string; n: number } | null>(null)
  const [processFocus, setProcessFocus] = useState<{ chatId: string; id: string; n: number } | null>(null)
  const askingSides = useRef(new Set<string>())
  const startingRuns = useRef(new Set<string>()) // chats with a /run-workflow on its way
  const schedulingLater = useRef(new Set<string>()) // chats with a /later on its way
  const startingAutopilot = useRef(new Set<string>()) // chats with an /autopilot on its way
  const schedulingRemind = useRef(false) // a /remind on its way
  // query: a search hit's, whose words the message lights (a search jump opens no tool runs).
  const [showRequest, setShowRequest] = useState<{ chatId: string; itemId: string; n: number; query?: string } | null>(null)
  // A search hit waiting for its chat's view to mount: a request already there when the list mounts reads as handled.
  // No query: the Audit log's Show in chat, which opens the tool runs the call sits in.
  const [jump, setJump] = useState<{ chatId: string; itemId: string; query?: string } | null>(null)
  // The Ctrl+K palette.
  const [palette, setPalette] = useState(false)
  const [composerFocus, setComposerFocus] = useState(0)
  // The island page (islandBridge set; the shell's island window): the agents the user picked, the agent whose popup is open
  // (null = closed), where each popup last stood, the shell's rects for the strip and popup, and where a new chat would run.
  const [islandPicks, setIslandPicks] = useState<string[] | null>(null)
  const [islandAgent, setIslandAgent] = useState<string | null>(null)
  // The agent a voice request just went to: its chat shows in the island popup though it isn't on the strip.
  const [islandVoiceAgent, setIslandVoiceAgent] = useState<string | null>(null)
  const [islandLast, setIslandLast] = useState<Record<string, IslandTarget>>({})
  const [islandLayout, setIslandLayout] = useState<IslandLayout | null>(null)
  // A voice conversation the desk shortcut started in the island popup; the shell asked for it and waits for voiceEnded.
  const [islandVoice, setIslandVoice] = useState(false)
  // The shell's wake word started that talk ("Hey Zumi"): its first utterance is a clip the shell recorded.
  const [islandWake, setIslandWake] = useState(false)
  // Who listens to the shell's wake events: the voice view while it runs. `wakeRun` is the running wake talk and where the popup
  // stood when it began (null `before` when no popup showed a chat or a new-chat state), so it can be put back.
  const wakeListeners = useRef(new Set<(e: IslandWakeEvent) => void>())
  const wakeRun = useRef<{ before: { agent: string; target: IslandTarget } | null } | null>(null)
  const onWakeEvent = useRef<(e: IslandWakeEvent) => void>(() => {})
  // What the shell said since the start, for a view that mounts after it (a clip can come right behind the start), and the
  // timer that ends a wake talk the shell never finished (it caps a capture at 60 s).
  const wakeBuffer = useRef<WakeBuffer | null>(null)
  const wakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearWakeTimer = useCallback(() => {
    if (wakeTimer.current) clearTimeout(wakeTimer.current)
    wakeTimer.current = null
  }, [])
  const markWakeStarted = useCallback(() => {
    if (wakeBuffer.current) wakeBuffer.current = wakeBufferTalkStarted(wakeBuffer.current)
  }, [])
  const subscribeWake = useCallback((cb: (e: IslandWakeEvent) => void) => {
    wakeListeners.current.add(cb)
    if (wakeBuffer.current) for (const e of wakeReplay(wakeBuffer.current)) cb(e)
    return () => void wakeListeners.current.delete(cb)
  }, [])
  const [islandFolder, setIslandFolder] = useState<{ agent: string; cwd: string } | null>(null)
  // The sidebar's "next in" text; once a minute is fine-grained enough.
  const [now, setNow] = useState(() => Date.now())

  // Latest values for async callbacks (a send can settle minutes after the render that started it).
  const latest = useRef({ chats, chatViews, drafts, view, newDraft, pendingSends, settings, todosPage, inboxPage, mode, agents, workflows })
  latest.current = { chats, chatViews, drafts, view, newDraft, pendingSends, settings, todosPage, inboxPage, mode, agents, workflows }
  // The browser's own Stop sharing answers the chat's waiting looks; the capture store reads them from here.
  useEffect(() => {
    setPendingLooks((chatId) => screenPending(latest.current.chatViews[chatId]?.items ?? []).map((i) => i.id))
    return () => setPendingLooks(() => [])
  }, [])

  // Synchronous mirror of draftFiles, so two quick drops count against the limit together.
  const filesRef = useRef<Record<string, DraftFiles>>({})
  const picksRef = useRef<Record<string, PickChip[]>>({})

  const loadedChats = useRef(new Set<string>()) // chats whose items were requested this session
  const olderLoads = useRef(new Set<string>()) // chats with an older page on its way
  const olderTried = useRef(new Map<string, { count: number; pages: number }>()) // the Inbox's older pages per chat, per count
  const itemSyncs = useRef(new Map<string, ItemSync>()) // which pushed list each chat's items are
  const syncOf = (chatId: string): ItemSync => itemSyncs.current.get(chatId) ?? unsynced
  const agentsRequest = useRef(0)
  const gates = useRef({ chatList: createGate(), items: createGate(), approvals: createGate() })
  // The chats an approvals push named since the last `chats:pending` request: their pushed counts are newer than its answer.
  const approvalPushes = useRef(new Set<string>())
  const themeRequest = useRef(0)
  const accentRequest = useRef(0)
  const creating = useRef(false)
  const initialLoaded = useRef(false)
  const editorHandle = useRef<EditorHandle | null>(null)
  const navigating = useRef(false)
  const newWorkflowSeq = useRef(0) // see newWorkflowGuarded
  const pendingTestOpen = useRef(testOpenFile())

  const report = useCallback((e: unknown) => setError({ text: errorMessage(e), load: false }), [])
  // Loads that resync reruns: failing only because the socket is down again is not an error to show.
  const quiet = useCallback((e: unknown) => {
    if (!isNotConnected(e)) setError({ text: errorMessage(e), load: true })
  }, [])
  // A list that failed only because the hub was away loads again once it is back: its error goes too.
  useEffect(() => api.peers.onChanged((v) => setError((cur) => errorAfterHub(cur, v))), [])
  const sidebarLayout = useSidebarLayout(quiet)
  // Read when a clone lands, which can be minutes after its dialog opened: the agents and layout may have changed.
  const placing = useRef({ agents, layout: sidebarLayout.layout })
  placing.current = { agents, layout: sidebarLayout.layout }
  const loadAccount = useCallback(() => {
    if (noApp) return // the ring is the rail's, and the island and the Mission Control pop-out have no rail
    api.app.account().then(setAccount, quiet)
    api.app.claudeProfiles().then(setClaudeProfiles, quiet)
  }, [quiet])

  const switchClaudeProfile = useCallback(
    (id: string) => {
      api.app.switchClaudeProfile(id).catch(report)
    },
    [report]
  )

  const changeTheme = useCallback(
    (t: ThemePref) => {
      const request = ++themeRequest.current
      api.app.setTheme(t).then((applied) => {
        if (request === themeRequest.current) setTheme(applied)
      }, report)
    },
    [report]
  )

  const changeAccent = useCallback(
    (a: Accent) => {
      const request = ++accentRequest.current
      api.app.setAccent(a).then((applied) => {
        if (request === accentRequest.current) setAccent(applied)
      }, report)
    },
    [report]
  )

  const refreshAgents = useCallback(() => {
    const request = ++agentsRequest.current
    api.agents.list().then((list) => {
      if (request !== agentsRequest.current) return
      setAgents(list.filter((a) => !isVoiceAssistant(a)))
      setAgentsLoaded(true)
    }, quiet)
  }, [quiet])

  useEffect(() => {
    return api.agents.onChanged((renamed) => {
      refreshAgents()
      if (renamed.length > 0) {
        // The island's picks are the shell's: it carries a pick over to the new name.
        for (const r of renamed) api.desktop?.island?.renameAgent(r.from, r.to)
        setChats((prev) => applyAgentRenames(prev, renamed))
        // A loaded group chat is not reloaded, so its messages follow the new name here.
        setChatViews((prev) => renameViewAuthors(prev, renamed))
        setNewDraft((prev) => renameDraftAgent(prev, renamed))
      }
    })
  }, [refreshAgents])

  // The built-in agent is protected: it has no editor.
  const isBuiltInFile = useCallback((filePath: string | null) => agents.some((a) => a.builtIn && a.filePath === filePath), [agents])

  const openEditor = useCallback(
    (filePath: string | null, focusMemory = false) => {
      if (isBuiltInFile(filePath)) return
      // A memory line's View in the To-dos page's box: the editor is an Agents view, so it leaves the page for that mode.
      if (latest.current.todosPage !== null || latest.current.inboxPage !== null) {
        setTodosPage(null)
        setInboxPage(null)
        setMode('agents')
        rememberRailMode('agents')
      }
      setEditorKey((k) => k + 1)
      setView(focusMemory ? { kind: 'editor', filePath, focusMemory } : { kind: 'editor', filePath })
      setNewDraft(leaveGroupMode)
    },
    [isBuiltInFile]
  )

  useEffect(() => {
    const file = pendingTestOpen.current
    const agent = file && agents.find((a) => a.filePath.endsWith(`/${file}`))
    if (!agent) return
    pendingTestOpen.current = null
    if (agent.builtIn) return
    openEditor(agent.filePath)
  }, [agents, openEditor])

  useEffect(() => {
    if (openAfterImport === null) return
    const agent = agents.find((a) => a.name === openAfterImport)
    if (!agent) return
    setOpenAfterImport(null)
    if (agent.builtIn) return
    // Through the same guard as any move away from the editor: unsaved edits are never dropped silently.
    navigate(() => openEditor(agent.filePath))
    // navigate is rebuilt every render and only reads refs; this runs when the agent shows up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, openAfterImport, openEditor])

  const loadItems = useCallback(
    (chatId: string) => {
      const request = gates.current.items.next(chatId)
      itemSyncs.current.set(chatId, loadStarted(syncOf(chatId)))
      api.chats.items(chatId).then(
        (page) => {
          // A newer load is out.
          if (!gates.current.items.isCurrent(request, chatId)) return
          const { next, take, reload } = onLoaded(syncOf(chatId), page.seq, page.start)
          itemSyncs.current.set(chatId, next)
          if (take) setChatViews((prev) => ({ ...prev, [chatId]: loadedPage(prev[chatId] ?? emptyChatView, page) }))
          if (reload) loadItems(chatId)
        },
        (e: unknown) => {
          if (gates.current.items.isCurrent(request, chatId)) itemSyncs.current.set(chatId, loadFailed(syncOf(chatId)))
          loadedChats.current.delete(chatId)
          quiet(e)
        }
      )
    },
    [quiet]
  )

  // The page before the oldest loaded item; one at a time per chat. `until`: an item to reach back to in the same
  // request (a jump to an old message), so a long history is not walked a page at a time.
  const loadOlder = useCallback(
    (chatId: string, until?: string) => {
      const view = latest.current.chatViews[chatId]
      const first = view?.items[0]
      if (!first || !view.start || olderLoads.current.has(chatId)) return
      olderLoads.current.add(chatId)
      setLoadingOlder((prev) => ({ ...prev, [chatId]: true }))
      api.chats
        .items(chatId, first.id, until)
        .then(
          (page) => setChatViews((prev) => (prev[chatId] ? { ...prev, [chatId]: prependPage(prev[chatId], page, first.id) } : prev)),
          quiet
        )
        .finally(() => {
          olderLoads.current.delete(chatId)
          setLoadingOlder(({ [chatId]: _done, ...rest }) => rest)
        })
    },
    [quiet]
  )

  useEffect(
    () =>
      api.chats.onPush((p) => {
        if (p.kind === 'meta') {
          // The reply ended: a capture this tab holds for the chat ends with it (a no-op in every other tab).
          if (!p.meta.inFlight) screenCapture.chatStopped(p.meta.id)
          setChats((prev) => upsertChat(prev, p.meta))
          return
        }
        if (p.kind === 'approvals') {
          approvalPushes.current.add(p.chatId)
          setApprovals((prev) => applyApprovalCount(prev, p))
          return
        }
        // A peer ask's state is for its card; it must not make an empty view for the chat.
        if (p.kind === 'peerAsk') {
          setPeerLive((prev) => applyPeerAsk(prev, p))
          return
        }
        if (p.kind === 'items') {
          const { next, take, reload } = onItemsPush(syncOf(p.chatId), p, loadedChats.current.has(p.chatId))
          itemSyncs.current.set(p.chatId, next)
          setChatViews((prev) => ({ ...prev, [p.chatId]: (take ? applyPush : skipPush)(prev[p.chatId] ?? emptyChatView, p) }))
          if (reload) loadItems(p.chatId)
          return
        }
        setChatViews((prev) => ({ ...prev, [p.chatId]: applyPush(prev[p.chatId] ?? emptyChatView, p) }))
      }),
    [loadItems]
  )

  // A chat's items load once, and its pushes keep them current from then on.
  const ensureItems = useCallback(
    (chatId: string) => {
      if (loadedChats.current.has(chatId)) return
      loadedChats.current.add(chatId)
      // A whole list pushed since is the chat's latest.
      if (syncOf(chatId).held !== null) return
      loadItems(chatId)
    },
    [loadItems]
  )

  const openChat = useCallback(
    (chatId: string) => {
      // A popout shows its own chat only: a fork, an ask card or a link to another chat opens outside it.
      if (!staysInPopout(popoutChatId, chatId)) return openOutsidePopout(pathFor(chatId))
      // A chat shows in Agents mode: leaving the To-dos page for one (a fork or an ask card in its box) switches to it.
      if (latest.current.todosPage !== null || latest.current.inboxPage !== null) {
        setMode('agents')
        rememberRailMode('agents')
      }
      setView({ kind: 'chat', chatId })
      setTodosPage(null) // every way to a chat leaves the To-dos page and the Inbox
      setInboxPage(null)
      setNewDraft(leaveGroupMode)
      ensureItems(chatId)
    },
    [ensureItems]
  )

  // What the ask cards need. The chat they ask is not the open one, so its items are loaded on request (an ask card
  // with cards waiting on the user) and then kept current by its pushes, as for any chat opened once. Answering and
  // opening reach the app's own functions through the ref, which the render below keeps current.
  const askActions = useRef<{ answer: AskEnv['answer']; open: AskEnv['open']; openSide: AskEnv['openSide'] } | null>(null)
  const loadAsked = useCallback(
    (chatId: string) => {
      loadedChats.current.add(chatId)
      if (syncOf(chatId).held !== null) return
      loadItems(chatId)
    },
    [loadItems]
  )
  const askEnv = useMemo<AskEnv>(
    () => ({
      chats,
      pendingByChat: approvals,
      itemsOf: (chatId) => chatViews[chatId]?.items,
      load: loadAsked,
      answer: (chatId, requestId, reply, agent) => askActions.current?.answer(chatId, requestId, reply, agent),
      open: (chatId) => askActions.current?.open(chatId),
      openSide: (chatId, entryId) => askActions.current?.openSide(chatId, entryId),
      peers: outboundPeers,
      peerLive
    }),
    [chats, approvals, chatViews, loadAsked, outboundPeers, peerLive]
  )

  // A layout effect, so Back to a chat never paints the blank in between; a chat that no longer exists leaves the
  // new-chat screen, and the address follows it there.
  useLayoutEffect(() => {
    if (routeChat === null || !chatsLoaded || !agentsLoaded) return
    setRouteChat(null)
    setSettings(null)
    setTodosPage(null)
    setInboxPage(null)
    if (!latest.current.chats.some((c) => c.id === routeChat)) {
      setView({ kind: 'empty' })
      return
    }
    setMode('agents')
    rememberRailMode('agents')
    openChat(routeChat)
  }, [routeChat, chatsLoaded, agentsLoaded, openChat])

  // Pending approval counts live only in the server's memory and only for running turns, and are pushed only when they
  // change, so a page load or a reconnect asks the server for them (the Inbox and the badges would otherwise miss a card
  // that was already waiting). Not from each chat's items: a card above its newest page (a room member waits while the
  // others work on) would be missed. A reconnect clears the old counts first; pushes since the request are kept.
  const resyncApprovals = useCallback(
    (clear: boolean) => {
      const request = gates.current.approvals.next()
      approvalPushes.current = new Set()
      if (clear) setApprovals({})
      api.chats.pending().then((counts) => {
        if (!gates.current.approvals.isCurrent(request)) return
        const pushed = approvalPushes.current
        setApprovals((prev) => mergeApprovalCounts(prev, counts, pushed))
      }, quiet)
    },
    [quiet]
  )

  // The first connect loads everything; a reconnect reloads what may have changed while the socket was down.
  const resync = useCallback(
    (first: boolean) => {
      refreshAgents()
      loadAccount()
      api.routines.list().then((snapshot) => {
        setRoutines(snapshot)
        setRoutinesLoaded(true)
      }, quiet)
      const listRequest = gates.current.chatList.next()
      api.chats.list().then((list) => {
        if (!gates.current.chatList.isCurrent(listRequest)) return
        // A meta push that landed before the list resolved is newer than the list's copy of that chat.
        // Not running, or gone from the list (deleted in another tab): its capture ends. An archived chat never runs.
        const running = new Set(list.filter((c) => c.inFlight).map((c) => c.id))
        for (const id of screenCapture.heldChats()) if (!running.has(id)) screenCapture.chatStopped(id)
        setChats((prev) => (first ? [...list.filter((c) => !prev.some((p) => p.id === c.id)), ...prev] : list))
        setChatsLoaded(true)
      }, quiet)
      resyncApprovals(!first)
      if (first) {
        api.app.claudeStatus().then((s) => setClaudePath(s.path), quiet)
        api.app.getTheme().then(setTheme, quiet)
        api.app.getAccent().then((a) => setAccent(isAccent(a) ? a : 'blue'), quiet)
        return
      }
      // Pushes sent while down were lost: every loaded chat is stale, the open one reloads now.
      const open = latest.current.view.kind === 'chat' ? latest.current.view.chatId : null
      loadedChats.current.clear()
      olderTried.current.clear()
      itemSyncs.current.clear()
      setChatViews((prev) =>
        Object.fromEntries(
          Object.entries(prev).map(([id, v]) => [id, { ...v, streaming: '', streamingBy: {}, thought: '', thoughtBy: {} }])
        )
      )
      if (open) {
        loadedChats.current.add(open)
        loadItems(open)
      }
    },
    [refreshAgents, loadAccount, loadItems, quiet, resyncApprovals]
  )

  // No push tells another page a chat was deleted, so a popout asks for the list again whenever it comes forward: its
  // own chat gone, it says so instead of keeping a composer whose every send fails.
  useEffect(() => {
    if (!popout) return
    const recheck = (): void => {
      const listRequest = gates.current.chatList.next()
      api.chats.list().then((list) => {
        if (gates.current.chatList.isCurrent(listRequest)) setChats(list)
      }, quiet)
    }
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [quiet])

  // A socket that never opens (proxy drops the WS upgrade) must not look like an empty, working app.
  useEffect(() => {
    const t = setTimeout(() => setGraceElapsed(true), CONNECTION_GRACE_MS)
    return () => clearTimeout(t)
  }, [])

  useEffect(() => {
    onBeforeSignedOut(() => saveDrafts(sessionDrafts(), { ...latest.current.drafts, new: latest.current.newDraft.text }))
    return api.connection.onStatus((s) => {
      setConnection(s)
      if (s !== 'connected') return
      setEverConnected(true)
      // The server's zone is not the user's: tell it each connect (a trip changes it), and let a refusal pass.
      api.app.setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone).catch(() => undefined)
      resync(!initialLoaded.current)
      initialLoaded.current = true
    })
  }, [resync])

  // Each native CLI is asked only while some agent or chat runs on it, or a loaded chat's last turn met the usage limit
  // (Continue on… offers only the engines found), since the listing may start that CLI itself; and again on each connect,
  // so one installed meanwhile counts after a reconnect.
  const limitStopped = useMemo(() => Object.values(chatViews).some((v) => limitHit(lastTurn(v.items)?.items ?? [])), [chatViews])
  const codexInUse = agents.some((a) => a.provider === 'codex') || chats.some((c) => c.engine === 'codex') || limitStopped
  useEffect(() => {
    if (!codexInUse || connection !== 'connected') return
    let live = true
    api.codexInfo().then(
      (info) => {
        if (live) setCodexInfo(info)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [codexInUse, connection])

  const agyInUse = agents.some((a) => a.provider === 'agy') || chats.some((c) => c.engine === 'agy') || limitStopped
  useEffect(() => {
    if (!agyInUse || connection !== 'connected') return
    let live = true
    api.agyInfo().then(
      (info) => {
        if (live) setAgyInfo(info)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [agyInUse, connection])

  const ollamaInUse = agents.some((a) => a.provider === 'ollama')
  useEffect(() => {
    if (!ollamaInUse || connection !== 'connected') return
    let live = true
    api.ollamaInfo().then(
      (info) => {
        if (live) setOllamaInfo(info)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [ollamaInUse, connection])

  const grokInUse = agents.some((a) => a.provider === 'grok') || chats.some((c) => c.engine === 'grok') || limitStopped
  useEffect(() => {
    if (!grokInUse || connection !== 'connected') return
    let live = true
    api.grokInfo().then(
      (info) => {
        if (live) setGrokInfo(info)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [grokInUse, connection])

  useEffect(() => {
    if (connection !== 'connected') return
    let alive = true
    api.liveVoice.status().then(
      (s) => {
        if (alive) setLiveVoice(s)
      },
      () => {}
    )
    const off = api.liveVoice.onState((s) => {
      if (alive) setLiveVoice(s)
    })
    const offMute = api.desktop?.island?.onMuteHotkey?.((kind) => {
      void api.liveVoice
        .status()
        .then((cur) => (kind === 'mic' ? api.liveVoice.setMuted(!cur.muted) : api.liveVoice.setVoiceMuted(!cur.voiceMuted)))
        .then((next) => {
          if (alive) setLiveVoice(next)
        })
        .catch(() => {})
    })
    return () => {
      alive = false
      off()
      offMute?.()
    }
  }, [connection])

  useEffect(
    () =>
      api.routines.onChanged((s) => {
        setRoutines(s)
        setRoutinesLoaded(true)
      }),
    []
  )
  // A /routines or /workflows address opens that mode; it is remembered like a switch there, so the root opens it next time too.
  useEffect(() => {
    if (loadedAtRoutines !== null) rememberRailMode('routines')
    else if (loadedAtWorkflows !== null) rememberRailMode('workflows')
    else if (loadedAtApps !== null) rememberRailMode('apps')
  }, [])

  // The ring shows the session percent, which every reply updates: read the account again after usage changes (trailing,
  // since a turn can record several times).
  useEffect(() => {
    if (noApp) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = api.usage.onChanged(() => {
      clearTimeout(timer)
      timer = setTimeout(loadAccount, ACCOUNT_REFRESH_MS)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [loadAccount])

  // Only the Routines sidebar shows the time; refresh it on entering and then every minute.
  useEffect(() => {
    if (mode !== 'routines') return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), MINUTE_MS)
    return () => clearInterval(t)
  }, [mode])

  // Dismissing the drawer hands focus back to its toggle.
  const closeNav = useCallback(() => {
    setNavOpen(false)
    navToggle.current?.focus()
  }, [])

  // Esc closes the side panel's chat view (the list, Files, side questions) unless a field, menu or dialog takes the key.
  // Heard before the others (capture), so an open menu or selection menu is still in the page and gets the key first.
  // The browser keeps Esc for leaving its surface, and a desktop in control sends it to the desktop.
  useEffect(() => {
    if (!isChatView(side)) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || !listShown.current) return
      if (e.target instanceof Element) {
        // The panel's own pickers (the step picker, the list's browser agent) are not fields that need the key.
        const ownSelect = e.target.matches('.search-select') && e.target.closest('.files-panel, .side-menu') !== null
        if (
          !ownSelect &&
          e.target.closest(
            '.menu, [role="menu"], input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]'
          )
        )
          return
      }
      // An open menu (a to-do's status menu included) takes Esc first.
      if (document.querySelector('.menu, [role="menu"], .modal-backdrop, [role="dialog"]')) return
      setSide((s) => closeSide(s, liveBehind.current))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [side])

  // Esc closes the drawer unless a field, menu or dialog takes the key, or a popup in the drawer is open (Esc closes
  // that first); widening the window puts the sidebar back in place.
  useEffect(() => {
    if (!navOpen) return
    const narrow = window.matchMedia(NARROW_QUERY)
    const onWiden = (): void => {
      if (!narrow.matches) setNavOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (e.target instanceof Element && e.target.closest('.menu, input, textarea, [role="dialog"]')) return
      if (document.querySelector('#sidebar .menu, .rail .usage-pop')) return
      closeNav()
    }
    narrow.addEventListener('change', onWiden)
    window.addEventListener('keydown', onKey)
    return () => {
      narrow.removeEventListener('change', onWiden)
      window.removeEventListener('keydown', onKey)
    }
  }, [navOpen, closeNav])

  // Picking something in the drawer shows it and closes the drawer.
  const fromNav =
    <A extends unknown[]>(go: (...args: A) => void) =>
    (...args: A): void => {
      setNavOpen(false)
      go(...args)
    }

  // Every move away from the editor goes through here so unsaved edits are never dropped silently.
  const navigate = (go: () => void): void => {
    if (navigating.current) return
    if (editorHandle.current?.isDirty()) setPendingNav(() => go)
    else go()
  }

  // Split view: a second chat beside the open one (wide screens only; the pane hides itself below that).
  const [splitId, setSplitId] = useState<string | null>(loadSplitChat)
  const setSplit = (id: string | null): void => {
    setSplitId(id)
    saveSplitChat(id)
  }
  useEffect(() => {
    const ok = splitStillValid(
      splitId,
      chats.map((c) => c.id)
    )
    if (ok !== splitId) setSplit(ok)
  }, [chats, splitId])

  // Ctrl/Cmd+click, a middle click or the row menu: the chat in a window of its own, the view here left as it is. Where
  // none can open (an older desktop shell, a blocked popup) it opens here, as a click would.
  const popoutChat = (chatId: string): void => {
    if (openChatWindow(chatId, api.desktop)) return
    setNavOpen(false)
    navigate(() => openChat(chatId))
  }

  // On a small screen Settings opened from the account open on their section list, which is their drawer.
  const openSettings = (section: SettingsSection, usageChat: string | null = null, list = false): void => {
    if (popout) return openOutsidePopout(settingsPath(section))
    setMissionPage(null) // Ctrl+, and the palette work over Mission Control, which would hide Settings
    navigate(() => {
      setSettings({ section, usageChat })
      setNavOpen(list && window.matchMedia(NARROW_QUERY).matches)
    })
  }

  // The view under Settings is still there, so leaving them returns to it.
  const closeSettings = (): void => {
    setSettings(null)
    setNavOpen(false)
  }

  // The main area starts empty, so a live chat never shows beside the archived list. On a small screen it opens on
  // the list, which is its drawer.
  const openArchived = (): void => {
    navigate(() => {
      setSettings(null)
      setTodosPage(null)
      setInboxPage(null)
      setArchive(true)
      setView({ kind: 'empty' })
      setNavOpen(window.matchMedia(NARROW_QUERY).matches)
    })
  }

  // Like the Inbox: the board has no column, so a phone's drawer holds only the rail and closes on the pick. Opened again
  // from Settings (or the page itself), it keeps the card it showed.
  const openTodos = (): void => {
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setInboxPage(null)
      setTodosPage((t) => t ?? { taskId: null })
      setView({ kind: 'empty' })
      setNavOpen(false)
    })
  }

  // The Inbox has no column, so a phone's drawer holds only the rail and closes on the pick. Opened again from Settings
  // (or the page itself), it stays as it was.
  const openInbox = (): void => {
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      setInboxFilter((f) => filterOnOpen(f, latest.current.inboxPage !== null, null))
      setInboxPage((i) => i ?? { messageId: null })
      setView({ kind: 'empty' })
      setNavOpen(false)
    })
  }

  // The Inbox on its Reminders chip: from a chat's reminder chip, where the page may be closed or open on another chip.
  const openInboxReminders = (focusNew = false): void => {
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      setInboxFilter((f) => filterOnOpen(f, latest.current.inboxPage !== null, null, 'reminders'))
      setInboxPage((i) => i ?? { messageId: null })
      setInboxOpenFilter((r) => ({ filter: 'reminders', n: (r?.n ?? 0) + 1, ...(focusNew ? { focusNew: true } : {}) }))
      setView({ kind: 'empty' })
      setNavOpen(false)
    })
  }

  // The New reminder box took its focus: drop the flag so a later visit to the Inbox does not ask again.
  const clearInboxFocusNew = useCallback(() => setInboxOpenFilter((r) => (r?.focusNew ? { filter: r.filter, n: r.n } : r)), [])

  // The rail's logo: the root (Agents' new-chat screen) from any view, through the same guard.
  const openHome = (): void => {
    navigate(() => {
      toMode('agents')
      setView({ kind: 'empty' })
      setNavOpen(false)
    })
  }

  // Opened from inside the app, Mission Control is a history entry this app pushed, so Close goes back over it; opened by
  // its address, Close replaces it with the root.
  const missionPushed = useRef(false)
  useEffect(() => {
    if (missionPage === null) missionPushed.current = false
  }, [missionPage])
  const openMission = useCallback(() => {
    setNavOpen(false)
    // Already at its address (loaded there, or the palette's row picked while it shows): no entry is pushed, so Close must not go back.
    if (missionFromPath(location.pathname) === null) missionPushed.current = true
    setMissionPage((page) => page ?? { popout: false })
  }, [])
  const closeMission = useCallback(() => {
    if (missionPushed.current) {
      missionPushed.current = false
      history.back() // the popstate handler hides the page
      return
    }
    history.replaceState(null, '', '/')
    setMissionPage(null)
  }, [])

  // The pop-out window: a tile click goes to the main window (the pop-out stays), the toast says where it went, and Close
  // closes the window, or, for a tab the script did not open, falls back to the page at /mission.
  const [popoutToast, setPopoutToast] = useState<string | null>(null)
  useEffect(() => {
    if (popoutToast === null) return
    const t = setTimeout(() => setPopoutToast(null), POPOUT_TOAST_MS)
    return () => clearTimeout(t)
  }, [popoutToast])
  const openFromMissionPopout = useCallback((chatId: string) => {
    openFromPopout(chatId, {
      desktop: api.desktop,
      opener: window.opener as Window | null,
      origin: location.origin,
      toast: setPopoutToast,
      openHere: (id) => location.assign(pathFor(id))
    })
  }, [])
  const closeMissionPopout = useCallback(() => {
    window.close()
    // A window the script did not open ignores close().
    setTimeout(() => {
      if (!window.closed) location.replace(MISSION)
    }, POPOUT_CLOSE_WAIT_MS)
  }, [])

  // A shell notification click on a Notify message: the Inbox with that message lit, through the same guard.
  const openInboxMessage = useCallback((messageId: string | null) => {
    setNavOpen(false)
    setMissionPage(null) // a page over the app would hide where the click goes (not inside navigate: onPop shows it through there)
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      // The named message must be on screen to be lit, so the chip goes back to All.
      setInboxFilter((f) => filterOnOpen(f, latest.current.inboxPage !== null, messageId))
      setInboxPage({ messageId })
      setView({ kind: 'empty' })
    })
  }, []) // navigate reads only refs and setters

  // A card reminder's notification opens its card on the board (the same page `/todos/<id>` loads).
  const openTodoCard = useCallback((taskId: string) => {
    setNavOpen(false)
    setMissionPage(null)
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setInboxPage(null)
      setTodosPage({ taskId })
      setView({ kind: 'empty' })
    })
  }, []) // navigate reads only refs and setters

  // A chat opened from the list stays open, with its archived note, once the sidebar is back.
  const closeArchived = (): void => {
    setArchive(false)
    setNavOpen(false)
  }

  // Ctrl+K (Cmd+K on a Mac) opens the palette from anywhere, or closes it. Another dialog (unsaved changes, a confirm,
  // Clone room) keeps the keyboard; inside the palette its own box takes the key first.
  useEffect(() => {
    if (pageMode) return // the island and the popouts draw no palette, so the key stays the composer's
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.defaultPrevented) return
      if (document.querySelector('.modal-backdrop:not(.palette-backdrop)')) return
      e.preventDefault()
      if (!e.repeat) setPalette((open) => !open)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Ctrl+, opens Settings. Esc leaves them unless a field, menu or dialog takes the key, or the drawer is out (Esc
  // closes that first).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === ',' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        if (settings === null) openSettings('general', null, true)
        return
      }
      if (e.key !== 'Escape' || settings === null || navOpen) return
      if (e.target instanceof Element && e.target.closest('.menu, input:not([type="checkbox"]), textarea, select, [role="dialog"]')) return
      // The Usage popup sits on the rail, beside Settings: its Esc closes only the popup (useDismiss).
      if (document.querySelector('.rail .usage-pop')) return
      navigate(closeSettings) // the Vault section's open form may hold unsaved edits
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settings, navOpen]) // openSettings and closeSettings read only refs and setters

  // The mic in the top bar: a tap, so the page may start listening at once.
  const openVoice = useCallback(() => {
    setNavOpen(false)
    setVoicePage({ start: true })
  }, [])

  // A notification click takes the same path as a /chat/<id> address, so a chat deleted since falls back to the
  // empty view; it goes through the unsaved-changes guard like any other move.
  const openChatFromNotification = useCallback((chatId: string) => {
    setNavOpen(false)
    setMissionPage(null) // as in openInboxMessage; a tile click arrives here too
    navigate(() => {
      setArchive(false)
      setTodosPage(null)
      setInboxPage(null)
      setRouteChat(chatId)
    })
  }, []) // navigate reads only refs and setters

  // A pop-out of this origin asks this (main) window to open a chat.
  useEffect(() => {
    if (pageMode) return
    const onMessage = (e: MessageEvent): void => {
      const chatId = openChatFromMessage(e, location.origin)
      if (chatId !== null) openChatFromNotification(chatId)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [openChatFromNotification])

  // Back and Forward walk the chats and Settings sections this tab opened, through the same unsaved-changes guard as a
  // click.
  useEffect(() => {
    if (pageMode) return // the island and the popouts are one address each and never walk history
    const onPop = (): void => {
      const section = settingsFromPath(location.pathname)
      const archived = archivedFromPath(location.pathname)
      const todosAt = todosFromPath(location.pathname)
      const inboxAt = inboxFromPath(location.pathname)
      const routinesAt = routinesFromPath(location.pathname)
      const workflowsAt = workflowsFromPath(location.pathname)
      const appsAt = appsFromPath(location.pathname)
      const chatId = chatIdFromPath(location.pathname)
      const voiceAt = voiceFromPath(location.pathname, location.search)
      const missionAt = missionFromPath(location.pathname)
      navigate(() => {
        // The voice and Mission Control pages lie over the view they were opened from: Back to one, or away from it, only shows or hides the page.
        setVoicePage(voiceAt)
        setMissionPage(missionAt)
        if (voiceAt !== null || missionAt !== null) return
        if (section !== null) setSettings((s) => ({ section, usageChat: s?.section === section ? s.usageChat : null }))
        else if (routinesAt !== null) {
          setSettings(null)
          setArchive(false)
          setTodosPage(null)
          setInboxPage(null)
          setMode('routines')
          rememberRailMode('routines')
          // A fresh key, as New routine gives: after Discard the old editor would otherwise keep its edits.
          if (routinesAt.routine?.id === null) setNewRoutineKey((k) => k + 1)
          setRoutineView(routinesAt.routine)
        } else if (todosAt !== null) {
          setSettings(null)
          setArchive(false)
          setInboxPage(null)
          setTodosPage(todosAt)
          setView({ kind: 'empty' })
        } else if (inboxAt !== null) {
          setSettings(null)
          setArchive(false)
          setTodosPage(null)
          setInboxFilter((f) => filterOnOpen(f, latest.current.inboxPage !== null, inboxAt.messageId))
          setInboxPage(inboxAt)
          setView({ kind: 'empty' })
        } else if (workflowsAt !== null) {
          setSettings(null)
          setArchive(false)
          setTodosPage(null)
          setInboxPage(null)
          setMode('workflows')
          rememberRailMode('workflows')
          setWorkflowsRoute(workflowsAt)
        } else if (appsAt !== null) {
          setSettings(null)
          setArchive(false)
          setTodosPage(null)
          setInboxPage(null)
          setMode('apps')
          rememberRailMode('apps')
          setAppsRouteId(appsAt.appId)
        } else if (archived !== null) {
          setSettings(null)
          setTodosPage(null)
          setInboxPage(null)
          setArchive(true)
          if (archived.chatId === null) setView({ kind: 'empty' })
          else setRouteChat(archived.chatId)
        }
        // Back out of Settings to the root returns to the view under them, as their Back button does.
        else if (chatId === null && latest.current.settings !== null) {
          setSettings(null)
          setTodosPage(null)
          setInboxPage(null)
        } else if (chatId === null) {
          setArchive(false)
          setTodosPage(null)
          setInboxPage(null)
          // Back from Routines or Workflows to the root keeps the Agents view left there (the new-chat screen or an agent's
          // editor), as the rail's Agents entry does.
          if (latest.current.mode === 'agents' || latest.current.view.kind === 'chat') setView({ kind: 'empty' })
          setMode('agents')
          rememberRailMode('agents')
        } else {
          setArchive(false)
          setTodosPage(null)
          setInboxPage(null)
          setRouteChat(chatId)
        }
      })
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, []) // navigate reads only refs and setters, so the first render's copy stays right

  // The address follows the open chat, Settings section, To-dos page, Archived page, routine or Workflows view. Not while a URL's chat waits for the
  // lists or a routine is not in the list, nor while the unsaved-changes dialog decides whether a Back goes through (a cancelled one
  // is corrected after it closes).
  const lastPath = useRef<string | null>(null)
  const routineMissing = routineView !== null && routineView.id !== null && !routines.routines.some((r) => r.id === routineView.id)
  const appMissing = appsRouteId !== null && !miniApps.apps.some((a) => a.id === appsRouteId)
  const wantPath =
    routeChat !== null
      ? null
      : missionPage !== null
        ? missionPage.popout
          ? MISSION_POPOUT
          : MISSION
        : voicePage !== null
          ? VOICE
          : settings !== null
            ? settingsPath(settings.section)
            : inboxPage !== null
              ? inboxPath(inboxPage.messageId)
              : todosPage !== null
                ? todosPath(todosPage.taskId)
                : archive
                  ? archivedPath(view.kind === 'chat' ? view.chatId : null)
                  : mode === 'routines'
                    ? routineMissing
                      ? null
                      : routinesPath(routineView)
                    : mode === 'workflows'
                      ? workflowsPath(workflowsRoute.workflowId, workflowsRoute.runId, workflowsRoute.audit === true)
                      : mode === 'apps'
                        ? appMissing
                          ? null
                          : appsPath(appsRouteId)
                        : pathFor(view.kind === 'chat' ? view.chatId : null)
  useEffect(() => {
    if (pageMode || wantPath === null || pendingNav) return
    const step = historyStep(location.pathname, wantPath, lastPath.current)
    if (step === 'push') history.pushState(null, '', wantPath)
    else if (step === 'replace') history.replaceState(null, '', wantPath)
    lastPath.current = wantPath
  })

  // A routine the URL named that does not exist, or one deleted elsewhere while open: once the list is in, Routines shows
  // nothing open and the address is corrected in place (the path was held back meanwhile, so lastPath is not this one).
  useLayoutEffect(() => {
    if (!routinesLoaded || !routineMissing) return
    setRoutineView(null)
    lastPath.current = null
  }, [routinesLoaded, routineMissing])

  useLayoutEffect(() => {
    if (!miniApps.loaded || !appMissing) return
    setAppsRouteId(null)
    lastPath.current = null
  }, [miniApps.loaded, appMissing])

  // Leaving Agents for Routines unmounts the editor, so it gets the same unsaved-changes guard as any other navigation.
  // The rail is also there under Settings, To-dos and Archived: its Agents and Routines entries leave them, the drawer stays as it is.
  const switchMode = (m: RailMode): void => {
    if (m === mode && settings === null && !archive && todosPage === null && inboxPage === null) return
    const go = (): void => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      setInboxPage(null)
      if (m === mode) return
      setMode(m)
      rememberRailMode(m)
    }
    navigate(go) // either editor may hold unsaved edits
  }

  // A workflow or run picked in the Workflows mode is only an address change, but it unmounts an editor with unsaved edits.
  const openWorkflowGuarded = (workflowId: string | null, runId: string | null = null, audit = false): void => {
    if (
      workflowsRoute.workflowId === workflowId &&
      workflowsRoute.runId === runId &&
      (workflowsRoute.audit === true) === audit &&
      workflowsRoute.fresh === undefined
    )
      return
    navigate(() => setWorkflowsRoute({ workflowId, runId, ...(audit ? { audit: true } : {}) }))
  }
  // A fresh number per New workflow, from a counter that only grows: a number used before may still be the key of the
  // editor a saved new workflow kept, which would then come back in place of a blank one.
  const newWorkflowGuarded = (): void => {
    navigate(() => setWorkflowsRoute({ workflowId: null, runId: null, fresh: ++newWorkflowSeq.current }))
  }

  // Re-clicking the open routine must not prompt or reset it.
  const openRoutineGuarded = (id: string | null): void => {
    if (routineView && routineView.id === id && id !== null) return
    // A fresh key per New routine: after Discard the old editor would otherwise keep its edits.
    navigate(() => {
      if (id === null) setNewRoutineKey((k) => k + 1)
      setRoutineView({ id })
    })
  }

  // Opening a run's chat leaves Routines, so it goes through the same unsaved-changes guard.
  const openRunChat = (chatId: string): void => {
    navigate(() => {
      setSettings(null)
      setTodosPage(null)
      setInboxPage(null)
      setMode('agents')
      rememberRailMode('agents')
      openChat(chatId)
    })
  }

  // The Watching chip's Open in Routines: leaves the chat for the routine, through the same guard. A popout opens it outside.
  const openWatchRoutine = (id: string): void => {
    if (popout) return openOutsidePopout(routinesPath({ id }))
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      setInboxPage(null)
      setMode('routines')
      rememberRailMode('routines')
      setRoutineView({ id })
    })
  }

  // The Watching chip's Open in Workflows: a watch with follow-up steps, opened on the workflow itself.
  const openWatchWorkflow = (workflowId: string): void => openWorkflowRun(workflowId, null)

  // The bar over a workflow step's chat leaves Agents for the run, through the same guard.
  const openWorkflowRun = (workflowId: string, runId: string | null): void => {
    if (popout) return openOutsidePopout(workflowsPath(workflowId, runId, false))
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      setInboxPage(null)
      setMode('workflows')
      rememberRailMode('workflows')
      setWorkflowsRoute({ workflowId, runId })
    })
  }

  // The palette and a message hit go anywhere: each way there closes the views laid over the modes, as the rail does.
  const toMode = (m: RailMode): void => {
    setSettings(null)
    setArchive(false)
    setTodosPage(null)
    setInboxPage(null)
    setMode(m)
    rememberRailMode(m)
  }

  // A message search hit: its chat, scrolled to the message once its view has mounted (see the jump effect).
  const openMessage = (hit: SearchHit, query: string): void => {
    setNavOpen(false)
    setMissionPage(null) // the palette's hits show over Mission Control too
    navigate(() => {
      toMode('agents')
      openChat(hit.chatId)
      setJump({ chatId: hit.chatId, itemId: hit.itemId, query })
    })
  }

  // The Audit log's Show in chat and a card's creator chat link: opens the chat scrolled to the item, as a search hit is.
  const openItem = useCallback(
    (chatId: string, itemId: string | null): void => {
      setNavOpen(false)
      navigate(() => {
        toMode('agents')
        openChat(chatId)
        if (itemId !== null) setJump({ chatId, itemId })
      })
    },
    [openChat]
  )

  const openMiniAppSourceChat = (chatId: string, prefill?: string): void => {
    if (!chats.some((c) => c.id === chatId)) return
    navigate(() => {
      toMode('agents')
      openChat(chatId)
      if (prefill) {
        setDrafts((prev) => ({
          ...prev,
          [chatId]: prev[chatId]?.trim() ? `${prev[chatId]}\n\n${prefill}` : prefill
        }))
        setComposerFocus((n) => n + 1)
      }
    })
  }

  // A palette row, through the same unsaved-changes guard as the rail and the sidebar. The views that pick their own
  // drawer state (To-dos, Archived) and Settings keep doing so.
  const pickPalette = (t: PaletteTarget): void => {
    setPalette(false)
    if (t.kind === 'view' && t.view === 'mission') return openMission()
    setMissionPage(null) // the palette opens over Mission Control: whatever it picks must show
    if (t.kind === 'view' && t.view === 'todos') return openTodos()
    if (t.kind === 'view' && t.view === 'inbox') return openInbox()
    if (t.kind === 'view' && t.view === 'archived') return openArchived()
    if (t.kind === 'settings') return openSettings(t.section)
    setNavOpen(false)
    switch (t.kind) {
      case 'view':
        if (t.view === 'agents' || t.view === 'routines' || t.view === 'workflows' || t.view === 'apps') switchMode(t.view)
        return
      case 'chat':
        return navigate(() => {
          toMode('agents')
          openChat(t.chatId)
        })
      case 'agent':
        return navigate(() => {
          toMode('agents')
          // An agent whose file has an error cannot chat: Agent Studio shows why. Zumi Bot has no editor.
          if (t.broken && !isBuiltInFile(t.filePath)) openEditor(t.filePath)
          else void openAgentChat(t.name)
        })
      case 'routine':
        return navigate(() => {
          toMode('routines')
          setRoutineView({ id: t.id })
        })
      case 'workflow':
        return navigate(() => {
          toMode('workflows')
          setWorkflowsRoute({ workflowId: t.id, runId: null })
        })
      case 'app':
        return navigate(() => {
          toMode('apps')
          setAppsRouteId(t.id)
        })
      case 'action':
        if (t.action === 'new-reminder' || t.action === 'show-reminders') return openInboxReminders(t.action === 'new-reminder')
        if (t.action === 'teach') return setTeachOpen(true)
        return navigate(() => {
          if (t.action === 'new-routine' || t.action === 'new-workflow') {
            toMode(t.action === 'new-routine' ? 'routines' : 'workflows')
            // Fresh keys, as their New buttons give: a blank editor even after an earlier one was discarded.
            if (t.action === 'new-routine') {
              setNewRoutineKey((k) => k + 1)
              setRoutineView({ id: null })
            } else setWorkflowsRoute({ workflowId: null, runId: null, fresh: ++newWorkflowSeq.current })
            return
          }
          toMode('agents')
          if (t.action === 'new-agent') openEditor(null)
          else if (t.action === 'new-group') newGroup()
          else {
            setView({ kind: 'empty' })
            setNewDraft(leaveGroupMode)
          }
        })
    }
  }

  // Show the saved routine at once; the pushed snapshot may arrive a moment later.
  const routineSaved = (saved: Routine): void => {
    setRoutines((s) => ({
      ...s,
      routines: s.routines.some((r) => r.id === saved.id) ? s.routines.map((r) => (r.id === saved.id ? saved : r)) : [...s.routines, saved]
    }))
    setRoutineView({ id: saved.id })
  }

  // A copy opens on its RPC answer, which may come before the push that lists it; listed first so it never reads as missing.
  const routineDuplicated = (copy: Routine): void => {
    setRoutines((s) => (s.routines.some((r) => r.id === copy.id) ? s : { ...s, routines: [...s.routines, copy] }))
    navigate(() => setRoutineView({ id: copy.id }))
  }

  // Re-clicking the agent that is already open must not prompt or reset it.
  const openEditorGuarded = (filePath: string | null): void => {
    if (view.kind === 'editor' && view.filePath === filePath) return
    if (isBuiltInFile(filePath)) return
    navigate(() => openEditor(filePath))
  }

  // From a chat's memory line: the editor opens scrolled to Memory, even when that agent's editor is already open (it remounts).
  const openAgentMemory = (agentName: string): void => {
    const agent = agents.find((a) => a.name === agentName)
    if (!agent || agent.builtIn) return
    if (popout) return openOutsidePopout(null) // the agent editor has no address of its own
    navigate(() => openEditor(agent.filePath, true))
  }

  const resolveNavigation = async (choice: string | null): Promise<void> => {
    const go = pendingNav
    setPendingNav(null)
    if (!go || choice === null || choice === 'cancel') return
    if (choice === 'save') {
      navigating.current = true
      try {
        if (!(await editorHandle.current?.save())) return // the editor shows why
      } finally {
        navigating.current = false
      }
    }
    go()
  }

  const editorSaved = (saved: SavedAgent): void => {
    setView((v) => (v.kind === 'editor' && v.filePath !== saved.filePath ? { kind: 'editor', filePath: saved.filePath } : v))
    refreshAgents()
    const { renamedFrom, name } = saved
    if (renamedFrom && renamedFrom !== name) {
      // Main already rewrote the stored chats; mirror it on the local copies so concurrent meta pushes survive.
      api.desktop?.island?.renameAgent(renamedFrom, name)
      setChats((prev) => applyAgentRenames(prev, [{ from: renamedFrom, to: name }]))
      setChatViews((prev) => renameViewAuthors(prev, [{ from: renamedFrom, to: name }]))
      setNewDraft((prev) => renameDraftAgent(prev, [{ from: renamedFrom, to: name }]))
    }
  }

  // Duplicate saved any edits first, so opening the copy never asks about unsaved changes.
  const agentDuplicated = (copy: SavedAgent): void => {
    refreshAgents()
    navigate(() => openEditor(copy.filePath))
  }

  /** Opens a new (or reused empty) chat; resolves to its id, or null when nothing was opened. */
  const newChat = async (agentName: string, folder: NewChatFolder): Promise<string | null> => {
    if (creating.current) return null
    creating.current = true
    try {
      // No folder: the server makes the chat a scratch folder of its own (null cwd).
      const scratch = folder === 'none' || (typeof folder === 'object' && isScratchRoot(folder.cwd))
      const cwd = scratch
        ? null
        : typeof folder === 'object'
          ? folder.cwd
          : ((folder === 'last' ? await api.app.lastFolder(agentName) : null) ?? (await api.app.pickFolder(agentName)))
      if (cwd === null && !scratch) return null
      // Clicking an agent again must not pile up empty chats in the same folder.
      // An isolated chat and a plain one in the same folder are different things, so the folder's toggle decides which to reuse.
      const builtIn = latest.current.agents.some((a) => a.name === agentName && a.builtIn)
      // Unknown (the lookup failed): reuse nothing and let the server decide, rather than guess "not isolated".
      const isolated =
        builtIn || cwd === null
          ? false
          : await api.app.gitFolder(cwd).then(
              (g) => g.worktree,
              () => null
            )
      const unused = isolated === null ? undefined : reusableChat(latest.current.chats, agentName, cwd, isolated)
      if (unused) {
        openChat(unused.id)
        return unused.id
      }
      const meta = await api.chats.create(agentName, cwd)
      loadedChats.current.add(meta.id)
      setChatViews((prev) => ({ ...prev, [meta.id]: newChatView }))
      setChats((prev) => upsertChat(prev, meta))
      setView({ kind: 'chat', chatId: meta.id })
      setNewDraft(leaveGroupMode)
      return meta.id
    } catch (e) {
      report(e)
      return null
    } finally {
      creating.current = false
    }
  }

  // The agent start screen keeps the draft's text and, for the same agent, its folder (else the agent's default folder); it
  // never opens the folder dialog.
  const showAgentStart = (agentName: string): void => {
    const cwd = agentDefaultCwd(latest.current.agents, agentName)
    setNewDraft((prev) => ({ ...prev, mode: 'single', agentName, cwd: prev.agentName === agentName ? prev.cwd : cwd }))
    setView({ kind: 'start' })
  }

  /**
   * Clicking an agent: its start screen with no folder picked, since a chat's folder is locked once it is made.
   * The built-in agent has nothing to pick (it runs in its fixed folder), so it opens a chat straight away.
   */
  const openAgentChat = async (agentName: string): Promise<void> => {
    if (agents.some((a) => a.name === agentName && a.builtIn)) {
      let cwd: string | null
      try {
        cwd = await api.app.lastFolder(agentName)
      } catch (e) {
        report(e)
        return
      }
      if (cwd !== null) {
        await newChat(agentName, { cwd })
        return
      }
    }
    showAgentStart(agentName)
  }

  // "Make workflow step" in the browser panel: a Zumi Bot chat whose composer holds the text, unsent. It reuses an empty chat,
  // so whatever was already typed there stays above it.
  const draftForZumiBot = async (text: string): Promise<void> => {
    let cwd: string
    try {
      cwd = await api.app.newChatFolder(ZUMI_BOT_NAME)
    } catch (e) {
      report(e)
      return
    }
    const chatId = await newChat(ZUMI_BOT_NAME, { cwd })
    if (chatId === null) return
    setDrafts((prev) => ({ ...prev, [chatId]: prev[chatId]?.trim() ? `${prev[chatId]}\n${text}` : text }))
  }

  // Make repeatable: Zumi Bot's chat (its fixed folder, an empty one reused) gets /make-repeatable for the picked kind, as a
  // command pick, so the server fills Zumi Bot's prompt rather than sending the text plain.
  const makeRepeatable = async (chat: ChatMeta, pick: RepeatablePick): Promise<void> => {
    // The chat as it is now: a sidebar menu holds the copy from when it opened, and a reply may have started since.
    const text = repeatableRequest(chat.id, latest.current.chats, latest.current.agents, pick)
    if (text === null) return
    let cwd: string | null
    try {
      cwd = await api.app.lastFolder(ZUMI_BOT_NAME)
    } catch (e) {
      report(e)
      return
    }
    const chatId = await newChat(ZUMI_BOT_NAME, cwd === null ? 'none' : { cwd })
    if (chatId === null) return
    await sendMessage(chatId, text, emptyDraftFiles, undefined, false, {
      agent: ZUMI_BOT_NAME,
      name: MAKE_REPEATABLE
    })
  }

  // /learn: Zumi Bot's chat (as for makeRepeatable) gets /learn-from-chat naming the agent, this chat and the focus, as a
  // command pick so the server fills Zumi Bot's prompt.
  const learnFromChat = async (chatId: string, focus: string, sent: string): Promise<void> => {
    // The chat as it is now: learnRequest refuses a reply that started since the composer checked.
    const text = learnRequest(chatId, latest.current.chats, latest.current.agents, focus)
    if (text === null) return
    let cwd: string | null
    try {
      cwd = await api.app.lastFolder(ZUMI_BOT_NAME)
    } catch (e) {
      report(e)
      return
    }
    const target = await newChat(ZUMI_BOT_NAME, cwd === null ? 'none' : { cwd })
    if (target === null) return
    // Cleared only now: a refused or failed start leaves the typed /learn in the box to fix and resend. A draft typed since
    // belongs to the next send.
    setDrafts((prev) => (prev[chatId] === sent ? { ...prev, [chatId]: '' } : prev))
    await sendMessage(target, text, emptyDraftFiles, undefined, false, { agent: ZUMI_BOT_NAME, name: ZUMI_LEARN_COMMAND })
  }

  // Teach by showing: the frames are staged as the message's images, then Zumi Bot's chat (as for makeRepeatable) gets
  // /learn-from-demo as a command pick. A frame that does not stage fails the send, so the step and image numbers agree.
  const teachToZumiBot = async (text: string, frames: TeachFrame[]): Promise<void> => {
    const ready: DraftFiles = { files: [], error: null }
    for (const f of frames) {
      const r = await api.attachments.stageBytes(f.name, new Uint8Array(await f.blob.arrayBuffer()))
      if (!r.ok) {
        for (const d of ready.files) if (d.status === 'ready') void api.attachments.discard(d.attachment.id).catch(() => undefined)
        throw new Error(r.error)
      }
      ready.files.push({ key: crypto.randomUUID(), name: f.name, status: 'ready', attachment: r.attachment })
    }
    const cwd = await api.app.lastFolder(ZUMI_BOT_NAME)
    const chatId = await newChat(ZUMI_BOT_NAME, cwd === null ? 'none' : { cwd })
    if (chatId === null) throw new Error('Could not open a Zumi Bot chat')
    void sendMessage(chatId, text, ready, undefined, false, { agent: ZUMI_BOT_NAME, name: ZUMI_TEACH_COMMAND })
  }

  const deleteAgent = async (filePath: string): Promise<void> => {
    try {
      await api.agents.trash(filePath)
    } catch (e) {
      report(e)
      return
    }
    // The editor's own Delete leaves it the same way; its dirty flag is cleared when it unmounts.
    setView((v) => (v.kind === 'editor' && v.filePath === filePath ? { kind: 'empty' } : v))
    refreshAgents()
  }

  const updateFiles = (key: string, change: (d: DraftFiles) => DraftFiles): void => {
    filesRef.current = { ...filesRef.current, [key]: change(filesRef.current[key] ?? emptyDraftFiles) }
    setDraftFiles(filesRef.current)
  }

  // A fork made in a popout opens here with the draft the popout left in storage (forkFrom), taken once.
  const openedChatId = view.kind === 'chat' ? view.chatId : null
  useEffect(() => {
    if (popout || openedChatId === null) return
    let raw: string | null
    try {
      raw = localStorage.getItem(forkDraftKey(openedChatId))
      if (raw !== null) localStorage.removeItem(forkDraftKey(openedChatId))
    } catch {
      return
    }
    const draft = parseForkDraft(raw)
    if (!draft) return
    setDrafts((prev) => ({ ...prev, [openedChatId]: draft.text }))
    updateFiles(openedChatId, () => ({
      files: draft.attachments.map((a) => ({ key: a.id, name: a.name, status: 'ready' as const, attachment: a })),
      error: null
    }))
  }, [openedChatId])

  const updatePicks = (key: string, change: (d: PickChip[]) => PickChip[]): void => {
    picksRef.current = { ...picksRef.current, [key]: change(picksRef.current[key] ?? NO_PICKS) }
    setDraftPicks(picksRef.current)
  }

  // A pick lands in its own chat's draft, open or not; the composer takes focus only when that chat is on screen.
  const onPicked = (chatId: string, chip: PickChip): void => {
    const { draft, error } = addPick(picksRef.current[chatId] ?? NO_PICKS, chip)
    updatePicks(chatId, () => draft)
    if (error !== null) setSendErrors((prev) => ({ ...prev, [chatId]: error }))
    const { view: shown } = latest.current
    if (shown.kind === 'chat' && shown.chatId === chatId) setComposerFocus((n) => n + 1)
  }

  const discardFile = (id: string): void => {
    api.attachments.discard(id).catch(report)
  }

  // Stages each job's file into the draft; a file whose chip was removed (or chat deleted) meanwhile is discarded.
  const stageJobs = (key: string, jobs: { name: string; ref?: RefTarget; run: () => Promise<StageResult> }[]): void => {
    const keyed = jobs.map((j) => ({ ...j, key: crypto.randomUUID() }))
    const { draft, accepted } = addStaging(filesRef.current[key] ?? emptyDraftFiles, keyed)
    updateFiles(key, () => draft)
    for (const job of keyed.filter((j) => accepted.includes(j.key))) {
      // A side ask on the new-chat screen can move this upload into its newly opened chat.
      const owner = (): string => Object.keys(filesRef.current).find((k) => filesRef.current[k].files.some((f) => f.key === job.key)) ?? key
      job.run().then(
        (r) => {
          const target = owner()
          if (r.ok && !filesRef.current[target]?.files.some((f) => f.key === job.key)) {
            forgetPreview(r.attachment.id)
            discardFile(r.attachment.id)
          }
          updateFiles(target, (d) => settle(d, job.key, r))
        },
        () => updateFiles(owner(), (d) => settle(d, job.key, { ok: false, name: job.name, error: stageErrors.unreadable(job.name) }))
      )
    }
  }

  // A `#` pick: the chat's or card's snapshot goes in like a picked file; one already in the draft is not added twice.
  const addRef = (key: string, ref: RefTarget, title: string): void => {
    if (hasRef(filesRef.current[key] ?? emptyDraftFiles, ref)) return
    stageJobs(key, [{ name: refFileName(ref.kind, title), ref, run: () => api.attachments.stageRef(ref) }])
  }

  const addFiles = (key: string, files: File[], origin: FileOrigin): void => {
    const now = new Date()
    stageJobs(
      key,
      files.map((file) => {
        const name = draftFileName(file, origin, now)
        return {
          name,
          run: async (): Promise<StageResult> => {
            if (file.size > ATTACH_MAX_BYTES) return { ok: false, name, error: stageErrors.tooBig(name) }
            const r = await api.attachments.stageBytes(name, new Uint8Array(await file.arrayBuffer()))
            if (r.ok) rememberPreview(r.attachment, file)
            return r
          }
        }
      })
    )
  }

  // The file dialog is a hidden input the "attach" buttons click; its files take the same path as a drop.
  const pickInput = useRef<HTMLInputElement>(null)
  const pickKey = useRef('new')
  const pickFiles = (key: string): void => {
    pickKey.current = key
    pickInput.current?.click()
  }

  const removeDraftFile = (key: string, fileKey: string): void => {
    const file = filesRef.current[key]?.files.find((f) => f.key === fileKey)
    if (file?.status === 'ready') {
      forgetPreview(file.attachment.id)
      discardFile(file.attachment.id)
    }
    updateFiles(key, (d) => removeFile(d, fileKey))
  }

  // Visible even while another chat is open; the open chat already shows it inline.
  const reportElsewhere = (chatId: string, message: string): void => {
    const { view: v, chats: cs, agents: as } = latest.current
    if (v.kind === 'chat' && v.chatId === chatId) return
    const chat = cs.find((c) => c.id === chatId)
    setError({ text: `${chat ? chatTitle(chat, as) : 'New chat'}: ${message}`, load: false })
  }

  const failChat = (chatId: string, message: string): void => {
    setSendErrors((prev) => ({ ...prev, [chatId]: message }))
    reportElsewhere(chatId, message)
  }

  const updatePending = (chatId: string, change: (list: PendingSend[]) => PendingSend[]): void =>
    setPendingSends(({ [chatId]: list = [], ...rest }) => {
      const next = change(list)
      return next.length > 0 ? { ...rest, [chatId]: next } : rest
    })

  const setReply = (chatId: string, itemId: string | null): void =>
    setReplies(({ [chatId]: _old, ...rest }) => (itemId === null ? rest : { ...rest, [chatId]: itemId }))

  // fromComposer false (the Continue pill): the draft, its files and its reply are not what was sent, so they stay as they are.
  // command: the composer's `/` menu pick, so the server knows whose command it is. messageId: the id the caller already
  // knows the message by (the To-dos page's box starts its exchange there).
  const sendMessage = async (
    chatId: string,
    text: string,
    files: DraftFiles = emptyDraftFiles,
    replyTo?: string,
    fromComposer = true,
    command?: CommandPick,
    messageId?: string,
    how?: SendHow,
    picks: PickChip[] = NO_PICKS
  ): Promise<void> => {
    const at = latest.current
    const chat = at.chats.find((c) => c.id === chatId)
    const before = at.chatViews[chatId]?.items ?? []
    const startIndex = before.length
    // Sent while the chat runs, it waits as a task or goes into the running reply (a steer), which a row shows from the meta
    // push until its bubble lands: no bubble now, or it shows twice.
    const asTask = chat !== undefined && sendsAsTask(chat, before, unconfirmed(before, at.pendingSends[chatId] ?? []))
    const attachments = files.files.flatMap((f) => (f.status === 'ready' ? [f.attachment] : []))
    // Shown as sent at once, under the id the server stores it with; sending a failed text again replaces the failed copy.
    const item: UserItem = {
      type: 'user',
      id: messageId ?? crypto.randomUUID(),
      text,
      ts: Date.now(),
      ...(attachments.length > 0 ? { attachments } : {}),
      // What the server freezes at send, less its prompt block and crop: the push replaces this with the stored mark.
      ...(picks.length > 0 ? { picks: picks.map(({ id, role, label, page }) => ({ id, role, label, page })) } : {}),
      ...(replyTo === undefined ? {} : { replyTo })
    }
    updatePending(chatId, (list) => (asTask ? retried(list, text) : [...retried(list, text), { item, error: null }]))
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    setSendNotices((prev) => clearNotice(prev, chatId))
    // ChatService.send settles only when the turn ends, so clear the draft now and restore it on rejection.
    if (fromComposer) {
      setDrafts((prev) => ({ ...prev, [chatId]: '' }))
      updateFiles(chatId, () => emptyDraftFiles)
      if (picks.length > 0) updatePicks(chatId, () => NO_PICKS)
      setReply(chatId, null)
    }
    const ids = attachments.map((a) => a.id)
    const drop = (list: PendingSend[]) => list.filter((p) => p.item.id !== item.id)
    try {
      // Either way the bubble goes: 'queued' means one drawn in a race became a task, which its row now shows.
      // The picks need the message's id: the server ties each frozen block to it.
      await api.chats.send(
        chatId,
        text,
        ids.length > 0 ? ids : undefined,
        replyTo,
        item.id,
        command,
        how === 'steer' ? true : undefined,
        picks.length > 0 ? pickRefs(picks) : undefined
      )
      updatePending(chatId, drop)
    } catch (e) {
      const { chats: cs, chatViews: views, drafts: ds } = latest.current
      const items = views[chatId]?.items ?? []
      const sentTo = cs.find((c) => c.id === chatId)
      const where = rejectedSendState(items, item.id, sentTo?.tasks, sentTo?.steering)
      // Only the reply was lost (queued, or stored when the socket dropped mid-turn): nothing to restore or report.
      if (quietRejection(where, isNotConnected(e))) {
        updatePending(chatId, drop)
        return
      }
      // Stored: the message went through and the turn failed after it.
      const stored = where === 'stored'
      const restore = fromComposer && !stored && shouldRestoreDraft(items, startIndex, text, ds[chatId] ?? '')
      if (restore) {
        setDrafts((prev) => ({ ...prev, [chatId]: text }))
        if (replyTo !== undefined) setReplies((prev) => (chatId in prev ? prev : { ...prev, [chatId]: replyTo }))
        // Exactly as they were; not over files added since.
        if ((filesRef.current[chatId]?.files.length ?? 0) === 0) updateFiles(chatId, () => files)
        if (picks.length > 0 && (picksRef.current[chatId]?.length ?? 0) === 0) updatePicks(chatId, () => picks)
      }
      if (stored) {
        updatePending(chatId, drop)
        failChat(chatId, failureMessage(errorMessage(e), text, false))
      } else if (asTask) {
        // No bubble to mark: the error says it, quoting the text when it could not go back in the box.
        failChat(chatId, failureMessage(`Message failed to send: ${errorMessage(e)}`, text, restore))
      } else {
        // It never reached the chat: it stays, dimmed, and its warning says why.
        updatePending(chatId, (list) => failSend(list, item.id, errorMessage(e)))
        reportElsewhere(chatId, `Message failed to send: ${errorMessage(e)}`)
      }
    }
  }

  const openSide = (chatId: string, id: string | null): void => {
    setSideFocus((prev) => sideFocusAfter(prev, chatId, id))
    setSide('btw')
  }

  // The chip under a reply: the panel opens on the group that reply made.
  const openTodosAt = (chatId: string, itemId: string): void => {
    setTodosFocus((prev) => ({ chatId, itemId, n: (prev?.n ?? 0) + 1 }))
    setSide('todos')
  }

  // Watch/View on an Agent row: the panel opens on that subagent's conversation.
  const openDispatchAt = (chatId: string, id: string): void => {
    setDispatchFocus((prev) => ({ chatId, id, n: (prev?.n ?? 0) + 1 }))
    setSide('dispatch')
  }

  // An agent message's X-ray button: the panel opens on that reply's timeline.
  const openXrayAt = (chatId: string, itemId: string): void => {
    setXrayFocus((prev) => ({ chatId, itemId, n: (prev?.n ?? 0) + 1 }))
    setSide('xray')
  }

  // A shell block's run status: the panel opens on that run's log.
  const openProcessAt = (chatId: string, id: string): void => {
    setProcessFocus((prev) => ({ chatId, id, n: (prev?.n ?? 0) + 1 }))
    setSide('processes')
  }

  // `/run-workflow <name> <input>` in a chat: the server finds the workflow (the Workflows list's pick, else by the name)
  // and starts it with the input.
  const runWorkflowFromChat = async (chatId: string, text: string, workflowId?: string): Promise<void> => {
    if (startingRuns.current.has(chatId)) return
    startingRuns.current.add(chatId)
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    setSendNotices((prev) => clearNotice(prev, chatId))
    try {
      const run = await api.workflows.runFromChat(chatId, text, workflowId)
      // A new draft typed while the call was in flight belongs to the next send.
      setDrafts((prev) => (prev[chatId] === text ? { ...prev, [chatId]: '' } : prev))
      const name = latest.current.workflows.workflows.find((w) => w.id === run.workflowId)?.name
      setSendNotices((prev) => setNotice(prev, chatId, startedNotice(name, run)))
    } catch (e) {
      failChat(chatId, errorMessage(e))
    } finally {
      startingRuns.current.delete(chatId)
    }
  }

  // `/later <when> <message>`: the server reads the time in this browser's zone and stores the message on the chat, which
  // shows it in the Later tray until it goes.
  const scheduleLater = async (chatId: string, text: string): Promise<void> => {
    if (schedulingLater.current.has(chatId)) return
    schedulingLater.current.add(chatId)
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    setSendNotices((prev) => clearNotice(prev, chatId))
    try {
      await api.chats.later(chatId, text, browserZone())
      // A new draft typed while the call was in flight belongs to the next send.
      setDrafts((prev) => (prev[chatId] === text ? { ...prev, [chatId]: '' } : prev))
    } catch (e) {
      failChat(chatId, errorMessage(e))
    } finally {
      schedulingLater.current.delete(chatId)
    }
  }

  // `/autopilot …`: the server parses it and sends the spec writer's prompt into this chat (autopilot.md).
  const startAutopilot = async (chatId: string, text: string): Promise<void> => {
    if (startingAutopilot.current.has(chatId)) return
    startingAutopilot.current.add(chatId)
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    setSendNotices((prev) => clearNotice(prev, chatId))
    try {
      await api.autopilot.start(chatId, text)
      setDrafts((prev) => (prev[chatId] === text ? { ...prev, [chatId]: '' } : prev))
    } catch (e) {
      failChat(chatId, errorMessage(e))
    } finally {
      startingAutopilot.current.delete(chatId)
    }
  }

  // `/remind <when> <text>`: unlike /later it is not a message for a chat, so it works with no chat yet (`chatId` null, the
  // reminder points at nothing). `clear` empties the box of a place that has no chat draft; each caller clears only if the
  // draft is still the sent text, so what was typed while the call was in flight survives.
  const scheduleRemind = async (chatId: string | null, text: string, clear?: () => void): Promise<void> => {
    if (schedulingRemind.current) return
    schedulingRemind.current = true
    if (chatId !== null) {
      setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
      setSendNotices((prev) => clearNotice(prev, chatId))
    }
    try {
      await api.reminders.add({
        text: remindRest(text) ?? '',
        target: chatId ? { kind: 'chat', chatId } : { kind: 'none' },
        via: 'composer',
        timeZone: browserZone()
      })
      // A new draft typed while the call was in flight belongs to the next send.
      if (chatId !== null) setDrafts((prev) => (prev[chatId] === text ? { ...prev, [chatId]: '' } : prev))
      clear?.()
    } catch (e) {
      if (chatId !== null) failChat(chatId, errorMessage(e))
      else report(e)
    } finally {
      schedulingRemind.current = false
    }
  }

  // Only ordinary composers come here; edits, resends and queued tasks keep their plain text path.
  const sendFromComposer = async (
    chatId: string,
    text: string,
    pick?: CommandPick,
    messageId?: string,
    workflowId?: string,
    how?: SendHow
  ): Promise<void> => {
    const route = routeSend(text)
    if (route.kind === 'send') {
      await sendMessage(chatId, text, filesRef.current[chatId], replies[chatId], true, pick, messageId, how, picksRef.current[chatId])
      return
    }
    if (route.kind === 'workflow') {
      await runWorkflowFromChat(chatId, text, workflowId)
      return
    }
    if (route.kind === 'later') {
      await scheduleLater(chatId, text)
      return
    }
    if (route.kind === 'autopilot') {
      await startAutopilot(chatId, text)
      return
    }
    if (route.kind === 'remind') {
      await scheduleRemind(chatId, text)
      return
    }
    if (route.kind === 'learn') {
      await learnFromChat(chatId, route.focus, text)
      return
    }
    if (!sideParts(route.question) || askingSides.current.has(chatId)) return
    askingSides.current.add(chatId)
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    setSendNotices((prev) => clearNotice(prev, chatId))
    try {
      const entry = await api.btw.ask(chatId, route.question, crypto.randomUUID())
      // A new draft typed while the ask was in flight belongs to the next send.
      setDrafts((prev) => (prev[chatId] === text ? { ...prev, [chatId]: '' } : prev))
      const shown = latest.current
      if (shown.view.kind === 'chat' && shown.view.chatId === chatId && shown.settings === null) openSide(chatId, entry.id)
    } catch (e) {
      failChat(chatId, errorMessage(e))
    } finally {
      askingSides.current.delete(chatId)
    }
  }

  // Send on the no-chat-open screen: start the chat it describes, then send the text there. The text is the
  // composer's: a dictation's held send comes before this render's newDraft has its transcript.
  const startChat = async (text: string, pick?: CommandPick): Promise<void> => {
    const draft = { ...newDraft, text }
    const target = newChatTarget(draft, agents)
    const files = filesRef.current.new ?? emptyDraftFiles
    const route = routeSend(text)
    // A reminder needs no chat: add it and leave the screen as it is, with the box emptied.
    if (route.kind === 'remind') {
      await scheduleRemind(null, text, () => setNewDraft((prev) => (prev.text === text ? { ...prev, text: '' } : prev)))
      return
    }
    // A workflow starts from a chat, and /later and /learn send into one; the composer already refused each with its notice.
    if (route.kind === 'workflow' || route.kind === 'later' || route.kind === 'learn') return
    // Autopilot works in the folder of the chat it starts from, so it needs one.
    if (route.kind === 'autopilot') {
      report(new Error(AUTOPILOT_REFUSALS.noChat))
      return
    }
    if (route.kind === 'btw' && !sideParts(route.question)) return
    if (!target || (draft.text.trim() === '' && readyIds(files).length === 0) || (isStaging(files) && route.kind !== 'btw')) return
    const chatId = await newChat(target.agentName, target.folder)
    if (chatId === null) return
    // A model picked on this screen is the new chat's own pick, when it fits the agent's engine: one picked before the agent
    // was switched to one on the other engine is dropped, as the picker already shows Default for it.
    const engine = engineOfAgent(agents.find((a) => a.name === target.agentName))
    if (draft.model && modelFits(engine, draft.model)) {
      await api.chats.setModel(chatId, draft.model).catch(report)
    }
    // The same for a mode or effort picked here: one the agent's engine can't run was shown as the default and is dropped.
    const mode = engineChatMode(engine, draft)
    if (mode) await api.chats.setPermissionMode(chatId, mode).catch(report)
    const effort = engineChatEffort(engine, draft)
    if (effort && effort !== DEFAULT_EFFORT) await api.chats.setEffort(chatId, effort).catch(report)
    setNewDraft(emptyNewChatDraft)
    if (route.kind === 'btw') {
      setDrafts((prev) => ({ ...prev, [chatId]: text }))
      // Uploads can settle while chat creation waits; transfer their current state.
      updateFiles(chatId, () => filesRef.current.new ?? emptyDraftFiles)
    }
    updateFiles('new', () => emptyDraftFiles)
    if (route.kind === 'btw') await sendFromComposer(chatId, text, pick)
    else await sendMessage(chatId, draft.text, files, undefined, true, pick)
  }

  // Send on the new-chat screen in group mode: create the group, then post the text there (send resolves once posted).
  const startGroup = async (text: string, pick?: CommandPick): Promise<void> => {
    const draft = { ...newDraft, text }
    const target = newGroupTarget(draft, agents)
    const files = filesRef.current.new ?? emptyDraftFiles
    const route = routeSend(text)
    if (route.kind === 'remind') {
      await scheduleRemind(null, text, () => setNewDraft((prev) => (prev.text === text ? { ...prev, text: '' } : prev)))
      return
    }
    // A workflow starts from a chat, and /later and /learn send into one; the composer already refused each with its notice.
    if (route.kind === 'workflow' || route.kind === 'later' || route.kind === 'learn') return
    // Autopilot works in the folder of the chat it starts from, so it needs one.
    if (route.kind === 'autopilot') {
      report(new Error(AUTOPILOT_REFUSALS.noChat))
      return
    }
    if (route.kind === 'btw' && !sideParts(route.question)) return
    if (
      !target ||
      (draft.text.trim() === '' && readyIds(files).length === 0) ||
      (isStaging(files) && route.kind !== 'btw') ||
      creating.current
    )
      return
    creating.current = true
    let meta: ChatMeta
    try {
      meta = await api.chats.createGroup(target.members, target.cwd, target.role, target.mode)
    } catch (e) {
      report(e)
      return
    } finally {
      creating.current = false
    }
    loadedChats.current.add(meta.id)
    setChatViews((prev) => ({ ...prev, [meta.id]: newChatView }))
    setChats((prev) => upsertChat(prev, meta))
    setView({ kind: 'chat', chatId: meta.id })
    setNewDraft(emptyNewChatDraft)
    if (route.kind === 'btw') {
      setDrafts((prev) => ({ ...prev, [meta.id]: text }))
      updateFiles(meta.id, () => filesRef.current.new ?? emptyDraftFiles)
    }
    updateFiles('new', () => emptyDraftFiles)
    if (route.kind === 'btw') await sendFromComposer(meta.id, text, pick)
    else await sendMessage(meta.id, draft.text, files, undefined, true, pick)
  }

  // The new-chat screen in group mode. No folder is pre-filled: a group with none runs in a scratch folder of its own.
  const newGroup = (): void => {
    setView({ kind: 'empty' })
    if (newDraft.mode === 'group') return
    setNewDraft((prev) => ({ ...prev, mode: 'group' }))
  }

  // The picked folder's git state: read again whenever the folder changes (and once the socket is back). Errors give null.
  const [newGit, setNewGit] = useState<{ cwd: string; repo: boolean; worktree: boolean } | null>(null)
  const newCwd = newDraft.cwd
  const online = connection === 'connected'
  const refreshNewGit = useCallback((cwd: string): Promise<void> => {
    return api.app.gitFolder(cwd).then(
      (g) => setNewGit((prev) => (latest.current.newDraft.cwd === cwd ? { cwd, ...g } : prev)),
      () => setNewGit((prev) => (latest.current.newDraft.cwd === cwd ? null : prev))
    )
  }, [])
  useEffect(() => {
    if (newCwd === null || !online) {
      setNewGit(null)
      return
    }
    void refreshNewGit(newCwd)
  }, [newCwd, online, refreshNewGit])
  const toggleNewWorktree = (on: boolean): void => {
    if (newCwd === null) return
    api.app.setWorktreeFolder(newCwd, on).then(() => refreshNewGit(newCwd), report)
  }

  const chooseNewChatFolder = (): void => {
    api.app.pickFolder(newDraft.mode === 'group' ? null : newDraft.agentName).then((cwd) => {
      if (cwd !== null) setNewDraft((prev) => ({ ...prev, cwd }))
    }, report)
  }

  const stopChat = (chatId: string): void => {
    api.chats.stop(chatId).catch((e: unknown) => failChat(chatId, errorMessage(e)))
  }

  // Both ask the server and show a refusal (not running, compacting, already paused) on the chat, as Stop does.
  const pauseChat = (chatId: string): void => {
    api.chats.pause(chatId).catch((e: unknown) => failChat(chatId, errorMessage(e)))
  }
  const resumeChat = (chatId: string): void => {
    api.chats.resume(chatId).catch((e: unknown) => failChat(chatId, errorMessage(e)))
  }

  // The Later tray's actions: false on failure (the chat shows why), so the row's buttons wake again.
  const laterAction = (chatId: string, call: Promise<void>): Promise<boolean> =>
    call.then(
      () => true,
      (e: unknown) => {
        failChat(chatId, errorMessage(e))
        return false
      }
    )

  // Both resolve false on failure (the chat shows why), so the tray knows the row stays.
  const dropTask = (chatId: string, taskId: string): Promise<boolean> =>
    api.chats.dropTask(chatId, taskId).then(
      () => true,
      (e: unknown) => {
        failChat(chatId, errorMessage(e))
        return false
      }
    )

  // Its row leaves with the meta push and the message comes in with the items; a single chat's call settles when the turn ends.
  const sendTask = (chatId: string, taskId: string): Promise<boolean> => {
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    return api.chats.sendTask(chatId, taskId).then(
      () => true,
      (e: unknown) => {
        failChat(chatId, errorMessage(e))
        return false
      }
    )
  }

  // Edit, Resend and Switch resolve once settled and show a failure ("Message not found", "Chat is busy") as a send error.
  const settled = (chatId: string, request: Promise<unknown>): Promise<void> => {
    setSendErrors(({ [chatId]: _cleared, ...rest }) => rest)
    return request.then(
      () => undefined,
      (e: unknown) => failChat(chatId, errorMessage(e))
    )
  }

  const editMessage = (chatId: string, itemId: string, text: string, command?: CommandPick): Promise<void> =>
    settled(chatId, api.chats.edit(chatId, itemId, text, command))
  const resendMessage = (chatId: string, itemId: string): Promise<void> => settled(chatId, api.chats.resend(chatId, itemId))
  const switchVersion = (chatId: string, itemId: string, index: number): Promise<void> =>
    settled(chatId, api.chats.switchVersion(chatId, itemId, index))
  const compactChat = (chatId: string, note: string, agent?: string): Promise<void> =>
    settled(chatId, api.chats.compact(chatId, note, agent))

  // A room made from another (a clone, a fork) goes right under its source in the sidebar, in the same section. Rooms
  // never placed have no stored spot, so the order the user sees is written out first (placeAfter does that); a failed
  // save is reported by the hook and leaves the new room as is.
  const placeUnder = (sourceId: string, meta: ChatMeta): void => {
    const { agents: listed, layout } = placing.current
    if (layout === null) return
    const next = placeAfter(layout, itemKeys(listed, upsertChat(latest.current.chats, meta)), groupKey(meta.id), groupKey(sourceId))
    if (next !== layout) sidebarLayout.save(next)
  }

  // A user message's fork puts its text and files back in the new chat's composer, where the fork can send them again.
  const forkFrom = async (chatId: string, itemId: string): Promise<void> => {
    try {
      const { chat, draft } = await api.chats.fork(chatId, itemId)
      // A popout opens the fork outside itself: the page that does takes the draft (see the effect that reads it).
      if (draft && popout) {
        try {
          localStorage.setItem(forkDraftKey(chat.id), JSON.stringify(draft))
        } catch {
          // storage refused: the fork still opens, its box empty
        }
      } else if (draft) {
        setDrafts((prev) => ({ ...prev, [chat.id]: draft.text }))
        updateFiles(chat.id, () => ({
          files: draft.attachments.map((a) => ({ key: a.id, name: a.name, status: 'ready' as const, attachment: a })),
          error: null
        }))
      }
      setChats((prev) => upsertChat(prev, chat))
      // A single chat's fork lists under its agent; only a room has a sidebar spot of its own.
      if (chat.group) placeUnder(chatId, chat)
      openChat(chat.id)
    } catch (e) {
      failChat(chatId, errorMessage(e))
    }
  }

  const roomCloned = (sourceId: string, meta: ChatMeta): void => {
    setCloneSource(null)
    setChats((prev) => upsertChat(prev, meta))
    // A continued single chat lists under its agent; only a room has a sidebar spot of its own.
    if (meta.group) placeUnder(sourceId, meta)
    navigate(() => openChat(meta.id))
  }

  const setGroupRole = (chatId: string, role: string): void => {
    api.chats.setRole(chatId, role).then((meta) => setChats((prev) => upsertChat(prev, meta)), report)
  }

  const reactTo = (chatId: string, itemId: string, emoji: string): void => {
    api.chats.react(chatId, itemId, emoji).then((meta) => setChats((prev) => upsertChat(prev, meta)), report)
  }

  const markUnread = (chatId: string, itemId: string): void => {
    api.chats.markUnread(chatId, itemId).then((meta) => setChats((prev) => upsertChat(prev, meta)), report)
  }

  const archiveChat = (chatId: string, on: boolean): void => {
    api.chats.archive(chatId, on).then((meta) => setChats((prev) => upsertChat(prev, meta)), report)
  }

  const muteChat = (chatId: string, on: boolean): void => {
    api.chats.setMuted(chatId, on).then((meta) => setChats((prev) => upsertChat(prev, meta)), report)
  }

  const sendAnswer = (chatId: string, requestId: string, reply: ApprovalReply, agent?: string): Promise<void> =>
    typeof reply === 'string'
      ? api.chats.answer(chatId, requestId, reply, agent)
      : 'plan' in reply
        ? api.chats.answerPlan(chatId, requestId, reply.plan.approve, reply.plan.feedback, agent)
        : api.chats.answerQuestions(chatId, requestId, reply.answers, agent)
  // A held reply to a peer server's agent. The failure shows on the chat as an approval's does, and reaches the card so it can be pressed again.
  const answerPeerReply = (chatId: string, itemId: string, a: PeerReplyPress): Promise<void> =>
    api.chats.answerPeerReply(chatId, itemId, rpcAnswer(a)).catch((e: unknown) => {
      failChat(chatId, errorMessage(e))
      throw e
    })
  const answerApproval = (chatId: string, requestId: string, reply: ApprovalReply, agent?: string): void => {
    sendAnswer(chatId, requestId, reply, agent).catch((e: unknown) => failChat(chatId, errorMessage(e)))
  }
  // An ask card's Open in conversation on a side entry: the panel slot is shared by every chat and nothing resets it
  // when the chat changes, so the view and focus set with the move are still there when the other chat shows.
  const island = islandBridge
  askActions.current = island
    ? // The popup shows only its agent's own chats: an asked chat opens in the main window.
      {
        answer: answerApproval,
        open: (id: string) => island.openMain({ chatId: id, live: null }),
        openSide: (id: string) => island.openMain({ chatId: id, live: null })
      }
    : {
        answer: answerApproval,
        open: fromNav((id: string) => navigate(() => openChat(id))),
        openSide: fromNav((id: string, entryId: string | null) => {
          // In a popout another chat's side question opens with that chat in the main window (no address names the
          // entry), never in this popout's own side panel.
          if (!staysInPopout(popoutChatId, id)) return openOutsidePopout(pathFor(id))
          navigate(() => {
            openChat(id)
            openSide(id, entryId)
          })
        })
      }

  const renameChat = async (chatId: string, title: string): Promise<void> => {
    const trimmed = title.trim()
    if (trimmed === '') return
    try {
      const meta = await api.chats.rename(chatId, trimmed)
      setChats((prev) => upsertChat(prev, meta))
    } catch (e) {
      report(e)
    }
  }

  // The server pushes the new title to every tab too; the upsert shows it here without waiting for the push.
  const renameChatWithAi = async (chatId: string): Promise<void> => {
    setNaming((prev) => new Set(prev).add(chatId))
    try {
      const meta = await api.chats.renameWithAi(chatId)
      setChats((prev) => upsertChat(prev, meta))
    } catch (e) {
      report(e)
    } finally {
      setNaming((prev) => {
        const next = new Set(prev)
        next.delete(chatId)
        return next
      })
    }
  }

  const deleteChat = async (chatId: string): Promise<void> => {
    try {
      await api.chats.remove(chatId)
    } catch (e) {
      report(e)
      return
    }
    loadedChats.current.delete(chatId)
    itemSyncs.current.delete(chatId)
    screenCapture.chatStopped(chatId)
    setChats((prev) => prev.filter((c) => c.id !== chatId))
    setChatViews(({ [chatId]: _removed, ...rest }) => rest)
    setDrafts(({ [chatId]: _removed, ...rest }) => rest)
    for (const f of filesRef.current[chatId]?.files ?? []) if (f.status === 'ready') discardFile(f.attachment.id)
    const { [chatId]: _files, ...otherFiles } = filesRef.current
    filesRef.current = otherFiles
    setDraftFiles(otherFiles)
    const { [chatId]: _picks, ...otherPicks } = picksRef.current
    picksRef.current = otherPicks
    setDraftPicks(otherPicks)
    setSendErrors(({ [chatId]: _removed, ...rest }) => rest)
    setPendingSends(({ [chatId]: _removed, ...rest }) => rest)
    setToolsOpen(({ [chatId]: _removed, ...rest }) => rest)
    setApprovals(({ [chatId]: _removed, ...rest }) => rest)
    setView((v) => (v.kind === 'chat' && v.chatId === chatId ? { kind: 'empty' } : v))
  }

  const connectionLabel = connectionBarLabel(connection, everConnected, graceElapsed)
  const openChatMeta = view.kind === 'chat' ? chats.find((c) => c.id === view.chatId) : undefined
  const openChatAgent =
    openChatMeta &&
    (agents.find((a) => a.name === openChatMeta.agentName && a.error === null) ?? agents.find((a) => a.name === openChatMeta.agentName))
  // The small-screen bar shows the open chat's members, or its agent.
  const barIcon = openChatMeta?.group ? (
    <MemberStack agents={memberAgents(openChatMeta.group.members, agents)} size={26} working={workingMembers(openChatMeta)} max={2} />
  ) : openChatAgent ? (
    <BotIcon
      icon={openChatAgent.icon}
      color={openChatAgent.error === null ? openChatAgent.color : null}
      builtIn={openChatAgent.builtIn}
      working={false}
      size={24}
    />
  ) : undefined

  // The chat the main area shows right now, if any: the side panel's chat views follow it.
  const shownChat =
    islandBridge === null &&
    routeChat === null &&
    (popout || (settings === null && (archive || mode === 'agents'))) &&
    view.kind === 'chat' &&
    openChatMeta &&
    (isGroup(openChatMeta) || openChatAgent)
      ? openChatMeta
      : null
  // A popout window is named after its chat (the taskbar, Alt+Tab), and its header is the window's title bar.
  useEffect(() => {
    if (!popout) return
    document.documentElement.classList.add('popout-page')
    if (popoutBridge && isMac()) document.documentElement.classList.add('popout-mac') // the traffic lights sit at its start
  }, [])
  // Set with the waiting count by useNotifications.
  const popoutTitle = popout && openChatMeta ? chatTitle(openChatMeta, agents) : null
  // On a small screen the shown chat's side panel toggle sits in the mobile bar, not on a row of its own over the chat.
  const narrowScreen = useNarrow()
  // The open chat's branch and uncommitted count: its git chip and the side panel's Changes row both show it.
  // A website visitor's chat has no side panel and no panel reads: the server refuses them (embedGuard.ts), so none is asked.
  const panelChatId = chatPanelId(shownChat)
  const [chatGit, reloadChatGit] = useGitStatus(!noApp && openChatMeta && chatPanelId(openChatMeta) !== null ? openChatMeta : null)
  const chatFiles = useChatFiles(panelChatId, connection === 'connected')
  const sideQuestions = useSideQuestions(panelChatId, connection === 'connected')
  const todos = useTodos(panelChatId, connection === 'connected')
  const shownItems = shownChat ? chatViews[shownChat.id]?.items : undefined
  // A search hit's chat is on screen now (its list mounted with the request it had): ask it to scroll to the message.
  useEffect(() => {
    if (!jump || shownChat?.id !== jump.chatId) return
    setShowRequest((r) => ({
      chatId: jump.chatId,
      itemId: jump.itemId,
      ...(jump.query !== undefined ? { query: jump.query } : {}),
      n: (r?.n ?? 0) + 1
    }))
    setJump(null)
  }, [jump, shownChat?.id])
  const todoVisibleIds = useMemo(() => new Set((shownItems ?? []).map((i) => i.id)), [shownItems])
  const paletteSources = useMemo<PaletteSources>(
    () => ({
      chats,
      agents,
      routines: routines.routines,
      workflows: workflows.workflows,
      apps: miniApps.apps,
      vps,
      desktop: api.desktop !== null,
      island: hasIsland
    }),
    [chats, agents, routines.routines, workflows.workflows, miniApps.apps, vps]
  )
  const todoHistoryDone = historyComplete(shownChat ? (chatViews[shownChat.id]?.start ?? null) : null)
  const todosLeft = useMemo(
    () => panelView(todos.items ?? [], todoVisibleIds, todoHistoryDone).left,
    [todos.items, todoVisibleIds, todoHistoryDone]
  )
  const dispatch = useDispatch(panelChatId, connection === 'connected')
  const processes = useProcesses(panelChatId, connection === 'connected')
  // Every chat's running count, for the header's mark (the island popup has no side panel, so it never asks).
  const processCounts = useProcessCounts(connection === 'connected' && !noApp)
  // Whether shells are possible here and on (the header's >_ button), and which chats have one running (the sidebar's mark).
  const terminalAvailability = useTerminalAvailability(connection === 'connected' && !noApp).availability
  const terminalCounts = useTerminalCounts(connection === 'connected' && !noApp)
  // Tool calls of the shown chat waiting on an approval card: a subagent's shows on its row in the panel.
  const pendingToolIds = useMemo(
    () => new Set((shownItems ?? []).flatMap((i) => (i.type === 'approval' && i.status === 'pending' && i.toolUseId ? [i.toolUseId] : []))),
    [shownItems]
  )
  const dispatchWaiting = useMemo(() => waitingIds(dispatch.list ?? [], pendingToolIds), [dispatch.list, pendingToolIds])
  const dispatchShownId = shownChat?.id ?? null
  const dispatchLink = useMemo(
    (): DispatchLink => ({
      state: (toolId) => linkState(dispatch.list, toolId),
      open: (toolId) => {
        if (dispatchShownId !== null) openDispatchAt(dispatchShownId, toolId)
      }
    }),
    [dispatch.list, dispatchShownId]
  )
  // The Files panel's Explain sends into the shown chat, which needs its own CLI (codex for a Codex chat).
  const canSend =
    connection === 'connected' &&
    cliMissing(shownChat ? chatEngine(shownChat, agents) : 'claude', claudePath !== null, codexInfo, agyInfo, ollamaInfo, grokInfo) === null

  // The task board: fetched always, since it feeds the rail badge (the cards that wait on the user) and the Inbox's card
  // questions as well as the page.
  const board = useBoard(connection === 'connected' && !noApp)
  // The board's agents include the other servers' a card may go to (hub.md), and the hub's state line.
  const boardAgents = useBoardAgents(agents, connection === 'connected' && !noApp)
  const todosBadge = boardBadge(board.board, chats, approvals)
  // What a Night Shift report's rows read live (the report itself freezes only its counts).
  const reportItems = useMemo(
    () => (board.board === null ? null : new Map([...board.board.open, ...board.board.done].map((i) => [i.id, i] as const))),
    [board.board]
  )
  const reportChats = useMemo(() => new Map(chats.map((c) => [c.id, c] as const)), [chats])
  // The Inbox: messages feed the rail dot always; the page holds the seenAt it opened with, so what was new stays marked
  // while it is read, and marks the Inbox seen once it shows on a visible tab.
  const inbox = useInboxMessages(connection === 'connected' && !noApp)
  // The Agent Coach's suggestions: they wait in the Inbox like a card, so the rail counts them and the page lists them.
  const coach = useCoach(connection === 'connected' && !noApp)
  // Reminders: a fired one waits in the Inbox like a card (the rail counts it); the upcoming ones list under their chip.
  const reminders = useReminders(connection === 'connected' && !noApp)
  const inboxShown = inboxPage !== null && settings === null
  // Seen only while the Messages section itself shows (spec goal 14), not under the Waiting or Reminders chip.
  const inboxMessagesShown = inboxShown && (inboxFilter === 'all' || inboxFilter === 'messages')
  useMarkInboxSeen(inbox.data, inboxMessagesShown)
  const inboxHeld = useRef<number | null>(null)
  inboxHeld.current = heldSeenAt(inboxHeld.current, inboxPage !== null, inbox.data)
  // The Waiting section's list is built whether or not the Inbox shows, and the rail number is its length, so the two
  // never disagree. Its cards are each chat's own items: every listed chat with something waiting has them loaded (as an
  // ask card loads its asked chat's), and loaded again when its count moves; a synced chat is left as it is. A
  // reconnect forgets what was loaded, so they load again then.
  const workflowApprovals = useWorkflowApprovals(connection === 'connected' && !noApp, workflows)
  const waitingLoad = loadKey(approvals, chats)
  useEffect(() => {
    if (connection !== 'connected' || noApp) return // the Inbox's cards: the island loads a chat when its popup opens it
    for (const id of waitingChats(approvals, chats)) loadAsked(id)
  }, [waitingLoad, connection, loadAsked]) // approvals and chats only matter through waitingLoad
  // Mission Control's tiles read each running chat's items, so while it shows they load once each (ensureItems: a chat
  // already loaded or push-synced is not refetched, so older pages the user scrolled into stay), including chats that
  // start running meanwhile. A reconnect clears loadedChats, so they load again then. Nothing loads while it is closed,
  // and the costs are not kept then.
  const missionOpen = missionPage !== null
  const missionRunning = missionOpen
    ? chats
        .filter((c) => c.inFlight && !isArchived(c))
        .map((c) => c.id)
        .join(',')
    : ''
  useEffect(() => {
    if (connection !== 'connected' || missionRunning === '') return
    for (const id of missionRunning.split(',')) ensureItems(id)
  }, [missionRunning, connection, ensureItems])
  const turnCosts = useTurnCosts(connection === 'connected' && missionOpen)
  // Only the newest page of a chat loads, and a card can sit above it (a room member waits while the others work on):
  // while a chat's own count (its A→B chats' cards taken out) is above the cards its loaded items hold, older pages load,
  // one at a time, until they are found, the history starts, or OLDER_PAGES_MAX pages for that count were tried.
  useEffect(() => {
    if (connection !== 'connected' || noApp) return
    for (const id of waitingChats(approvals, chats)) {
      const view = chatViews[id]
      if (!view || view.start === null || loadingOlder[id]) continue
      const count = ownPending(id, approvals, chats)
      const t = olderTried.current.get(id)
      const tried = t && t.count === count ? t.pages : 0
      if (!needsOlder(pendingFromItems(view.items), count, historyComplete(view.start), tried)) continue
      olderTried.current.set(id, { count, pages: tried + 1 })
      loadOlder(id)
    }
  }, [chatViews, approvals, chats, connection, loadingOlder, loadOlder])
  const inboxEntries = useMemo(
    () =>
      waitingEntries({
        chats,
        pendingByChat: approvals,
        itemsOf: (id) => chatViews[id]?.items,
        approvals: workflowApprovals,
        cards: board.board?.open ?? [],
        coach: coach.entries,
        reminders: reminders.list
      }),
    [chats, approvals, chatViews, workflowApprovals, board.board, coach.entries, reminders.list]
  )
  const inboxHolds = useInboxHolds()
  // A desktop or browser the Inbox asked to open in the chat it moves to (see the effect after the live views).
  const [liveAsk, setLiveAsk] = useState<LiveAsk | null>(null)
  const inboxNewCount = useMemo(
    () =>
      inbox.data !== null && inboxHeld.current !== null && workflows.loaded
        ? messageView(inbox.data, inboxHeld.current, workflows).newCount
        : 0,
    [inbox.data, workflows, inboxPage] // inboxHeld.current only changes with inbox.data or inboxPage
  )
  // The address named a message: once it is lit, `/inbox/<id>` becomes `/inbox` in place, not a new history entry.
  const inboxFocused = (): void => {
    setInboxPage((i) => (i !== null && i.messageId !== null ? { messageId: null } : i))
    if (settings === null && inboxFromPath(location.pathname)?.messageId != null) {
      history.replaceState(null, '', inboxPath(null))
      lastPath.current = inboxPath(null)
    }
  }
  // The board looks at no chat: seeing a card is not reading the chat it came from.
  const todosShown = todosPage !== null && settings === null

  // The island's icons (the picked agents that can still run) and the agent whose popup shows; one picked agent that went
  // away closes its popup.
  const iconAgents = useMemo(() => (islandBridge ? islandAgents(islandPicks ?? [], agents) : []), [islandPicks, agents])
  const popupAgent = popupAgentOf(
    islandAgent,
    iconAgents.map((a) => a.name),
    islandVoiceAgent,
    agents
  )
  // `@` in the popup's new-chat box asks another agent, as in the main app's; Zumi Bot has no ask tool.
  const popupBuiltIn = agents.find((a) => a.name === popupAgent)?.builtIn === true
  const islandAskable = useMemo(
    () => (popupAgent !== null && !popupBuiltIn ? askableAgents(agents, popupAgent, outboundPeers) : undefined),
    [agents, popupAgent, popupBuiltIn, outboundPeers]
  )
  // The chat on screen, for presence. The board shows none.
  // The island looks at its chat only while its popup shows it; it is no notification device (presence only).
  const popupChat =
    popupAgent !== null && view.kind === 'chat'
      ? chats.find((c) => c.id === view.chatId && !isGroup(c) && c.agentName === popupAgent)
      : undefined
  const ratings = useRatings(connection === 'connected' && !noApp, [
    chatPanelId(openChatMeta),
    chatPanelId(shownChat),
    chatPanelId(popupChat)
  ])
  useNotifications({
    api,
    viewChatId: islandBridge
      ? (popupChat?.id ?? null)
      : popout
        ? routeChat === null && view.kind === 'chat'
          ? view.chatId
          : null
        : todosShown || missionPage !== null // Mission Control shows no chat, so its chats still notify
          ? null
          : routeChat === null && settings === null && (archive || mode === 'agents') && view.kind === 'chat'
            ? view.chatId
            : null,
    viewOpens: !todosShown,
    pendingByChat: approvals,
    agentOf: (id) => {
      const c = chats.find((x) => x.id === id)
      return c && !isGroup(c) ? c.agentName : undefined
    },
    openChatFromNotification,
    openInboxFromNotification: openInboxMessage,
    openTodoFromNotification: openTodoCard,
    openRunFromNotification: (workflowId, runId) => {
      setNavOpen(false)
      setMissionPage(null)
      openWorkflowRun(workflowId, runId)
    },
    // The island and popouts are no notification device: they only say which chat they show.
    presenceOnly: pageMode,
    // Every browser tab shows the waiting count; the island has no tab.
    ...(popoutTitle !== null ? { title: popoutTitle } : {}),
    tabBadge: islandBridge === null
  })

  // The island adds its open agent, so closing the popup ends a browser it holds.
  const liveScope = `${mode}:${view.kind}:${view.kind === 'chat' ? view.chatId : view.kind === 'editor' ? view.filePath : (newDraft.agentName ?? '')}${islandBridge ? `:island:${popupAgent ?? ''}` : ''}`
  const browser = useAgentBrowser(liveScope, {
    api,
    onPicked,
    ...(islandBridge ? {} : { makeWorkflow: (text: string, done: () => void) => navigate(() => (done(), void draftForZumiBot(text))) })
  })
  const desktop = useAgentDesktop(liveScope)
  const openItems = openChatMeta ? (chatViews[openChatMeta.id]?.items ?? []) : []
  const browserRequest = browser.state.target?.requestId
  // Desktop cards share the item type: only a browser card holds the browser inline.
  const pendingBrowserCard = pendingHandoff(openItems, browserRequest, 'browser')
  useEffect(() => {
    if (browserRequest && !pendingBrowserCard) browser.close()
  }, [browserRequest, pendingBrowserCard])
  const desktopRequest = desktop.state.target?.requestId
  const pendingDesktopCard = pendingHandoff(openItems, desktopRequest, 'desktop')
  useEffect(() => {
    if (desktopRequest && !pendingDesktopCard) desktop.close()
  }, [desktopRequest, pendingDesktopCard])
  // A handoff card shows its browser or desktop inline; every other open one belongs to the side panel.
  const browserInPanel = browser.state.open && !pendingBrowserCard
  const desktopInPanel = desktop.state.open && !pendingDesktopCard
  // "Waiting for approval": a desktop call of the viewed agent waits on a card in this chat.
  const desktopTarget = desktop.state.target
  const desktopApproval =
    !!desktopTarget &&
    !!openChatMeta &&
    desktopTarget.chatId === openChatMeta.id &&
    desktopApprovalPending(openItems, desktopTarget.agent, isGroup(openChatMeta) ? undefined : openChatMeta.agentName)
  // Only the edges move the panel, so a chat view opened over the browser still hides it.
  const browserWasOpen = useRef(browser.state.open)
  useEffect(() => {
    const was = browserWasOpen.current
    browserWasOpen.current = browser.state.open
    setSide((s) => browserMoved(s, was, browser.state.open, !pendingBrowserCard))
  }, [browser.state.open])
  const desktopWasOpen = useRef(desktop.state.open)
  useEffect(() => {
    const was = desktopWasOpen.current
    desktopWasOpen.current = desktop.state.open
    setSide((s) => liveMoved(s, 'desktop', was, desktop.state.open, !pendingDesktopCard))
  }, [desktop.state.open])
  // One live view at a time: the one opened last closes the other, which would keep streaming out of sight.
  const browserTarget = browser.state.target
  useEffect(() => {
    if (browser.state.open && desktop.state.open) desktop.close()
  }, [browserTarget])
  useEffect(() => {
    if (desktop.state.open && browser.state.open) browser.close()
  }, [desktopTarget])
  const liveInPanel = panelLive(side, browserInPanel, desktopInPanel)
  const shownSideView = settings === null ? shownSide(side, panelChatId !== null, liveInPanel) : null
  listShown.current = isChatView(shownSideView)
  liveBehind.current = liveInPanel
  const closeSideView = (): void => setSide((s) => closeSide(s, liveInPanel))
  // The chat the user opened the Terminal view for: only that opening starts a first shell, never a switch to another chat under it.
  const [terminalFor, setTerminalFor] = useState<string | null>(null)
  const shownChatId = panelChatId
  useEffect(() => {
    setTerminalFor((p) => terminalRequestKept(p, shownSideView, shownChatId))
  }, [shownSideView, shownChatId])
  const openTerminal = (chatId: string): void => {
    setTerminalFor(chatId)
    setSide('terminal')
  }
  // A Run button's ask of the Terminal view: a new Run tab, or showing one. Taken (cleared) by the panel of that chat.
  const [terminalAsk, setTerminalAsk] = useState<TerminalAsk | null>(null)
  const askSeq = useRef(0)
  const shownTerminals = useChatTerminals(shownChatId, connection === 'connected' && !noApp)
  const runInTerminal = shownChat !== null && panelChatId !== null && terminalButtonShown(terminalAvailability, shownChat)
  // The shown chat's processes and shells are the main chat view's: each shell block finds its latest run there.
  const runLink = useMemo(
    (): RunLink => ({
      list: processes.list,
      terminals: shownTerminals,
      inTerminal: runInTerminal,
      run: async (chatId, messageId, command) => {
        if (!runInTerminal) {
          await api.processes.run(chatId, messageId, command)
          return
        }
        setTerminalAsk({ chatId, key: ++askSeq.current, kind: 'run', messageId, command })
        setSide('terminal')
      },
      open: openProcessAt,
      openTerminal: (chatId, id) => {
        setTerminalAsk({ chatId, key: ++askSeq.current, kind: 'focus', id })
        setSide('terminal')
      }
    }),
    // setSide is a state setter; openProcessAt reads only setters and refs, as before.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [processes.list, shownTerminals, runInTerminal]
  )
  const closeFilesIfNarrow = (): void => {
    if (window.matchMedia(NARROW_QUERY).matches) closeSideView()
  }
  // The panel icon, by what is on screen (a browser moved into a handoff card leaves the slot empty). Closing the panel
  // ends a browser or desktop it holds, shown or behind a chat view: hidden, it would keep capturing.
  const toggleSidePanel = (): void => {
    if (shownSideView !== null && browserInPanel) browser.close()
    if (shownSideView !== null && desktopInPanel) desktop.close()
    setSide(toggleSide(shownSideView))
  }
  // The list's Open Browser. The same agent's browser already open here comes back as it is; another starts a view.
  const openSideBrowser = (agent: string, chatId: string): void => {
    if (!isOpenBrowser(browser.state.open, browser.state.target, agent, chatId)) browser.open({ agent, chatId })
    setSide('browser')
  }
  // Pick again (a failed UI change in Changes): opens that agent's browser, and turns Pick mode on once its page is ready,
  // since a browser just opened has no page to pick from yet. The next pick replaces the card's target.
  const [repick, setRepick] = useState<{ chatId: string; pickId: string } | null>(null)
  const pickAgain = (agent: string, chatId: string, pickId: string): void => {
    openSideBrowser(agent, chatId)
    setRepick({ chatId, pickId })
  }
  // "Open in agent browser" on a chat link: opens that chat's agent browser, then takes control and goes to the address once its page is ready.
  const [pendingUrl, setPendingUrl] = useState<{ chatId: string; url: string } | null>(null)
  const openUrlInBrowser =
    openChatMeta && openChatMeta.agentName
      ? (url: string): void => {
          openSideBrowser(openChatMeta.agentName, openChatMeta.id)
          setPendingUrl({ chatId: openChatMeta.id, url })
        }
      : undefined
  useEffect(() => {
    if (pendingUrl === null) return
    const s = browser.state
    // Closed, moved to another chat, failed, or held by someone else: give up rather than loop.
    if (!s.open || s.target?.chatId !== pendingUrl.chatId || s.error || s.status?.control === 'other') return setPendingUrl(null)
    if (s.status?.state !== 'ready') return
    if (!s.control) {
      if (!s.controlPending) void browser.takeControl(true)
      return
    }
    setPendingUrl(null)
    browser.navigate({ op: 'navigate', url: pendingUrl.url })
  }, [pendingUrl, browser.state])
  useEffect(() => {
    if (repick === null) return
    const s = browser.state
    if (!s.open || s.target?.chatId !== repick.chatId) return setRepick(null) // closed, or moved to another chat
    if (s.status?.state !== 'ready') return
    setRepick(null)
    browser.pickMode(true, repick.pickId)
  }, [repick, browser.state])
  // The list's Open Desktop, the same way; Show on desktop always starts the view again with its mark.
  const openSideDesktop = (agent: string, chatId: string, marker?: { x: number; y: number }): void => {
    if (marker || !isOpenDesktop(desktop.state.open, desktop.state.target, agent, chatId)) desktop.open({ agent, chatId }, marker)
    setSide('desktop')
  }
  // An approval card in a single chat has no agent of its own: it is the chat's. Without a point it opens as the list does.
  const showOnDesktop = (agent: string | undefined, point: { x: number; y: number } | null): void => {
    if (shownChat) openSideDesktop(agent ?? shownChat.agentName, shownChat.id, point ?? undefined)
  }
  // The Inbox has no live view: it opens the chat, then the desktop or browser there. The move changes the live views'
  // scope, whose effect in their hooks (above, so run first) closes them; this opens the view after that close, once the
  // chat shows.
  useEffect(() => {
    if (liveAsk === null) return
    setLiveAsk(null)
    if (shownChat?.id !== liveAsk.chatId) return // the chat did not show (gone, or its agent is)
    if (liveAsk.kind === 'desktop') openSideDesktop(liveAsk.agent, liveAsk.chatId, liveAsk.point ?? undefined)
    else if (liveAsk.surface === 'desktop') desktop.open(liveAsk.target)
    else browser.open(liveAsk.target)
  }, [liveAsk])
  const openFromInbox = (chatId: string, ask: LiveAsk | null): void =>
    navigate(() => {
      openChat(chatId)
      setLiveAsk(ask)
    })
  // A card's Open to-do →: its list on the To-dos page with that card open, as the rail's To-dos opens the page.
  const openTodoFromInbox = (todoId: string): void =>
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setInboxPage(null)
      setTodosPage({ taskId: todoId })
      setView({ kind: 'empty' })
      setNavOpen(false)
    })
  // The main window opens what the island asked for: its chat, and a live view beside it. The island has none of its own,
  // since a desktop stream or the side panel belong to the main window. Nothing else may be showing over the chat.
  const openFromIsland = (chatId: string, ask: LiveAsk | null): void => {
    if (!latest.current.chats.some((c) => c.id === chatId)) return
    navigate(() => {
      setSettings(null)
      setArchive(false)
      setTodosPage(null)
      setInboxPage(null)
      setMode('agents')
      rememberRailMode('agents')
      openChat(chatId)
      setLiveAsk(ask)
    })
  }
  // A popout asks this page to show a path (another chat, Settings, a run): it moves there as an in-app link moves it.
  useEffect(
    () =>
      api.desktop?.onOpenPath?.((path) => {
        const p = pathToOpen(path, location.origin, location.pathname + location.search + location.hash)
        if (p === null) return
        history.pushState(null, '', p)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }),
    []
  )
  const islandOpen = useRef(openFromIsland)
  islandOpen.current = openFromIsland
  useEffect(
    () =>
      api.desktop?.onIslandOpen?.((t) => {
        const ask = islandOpenAsk(t)
        if (ask) islandOpen.current(ask.chatId, ask.live)
      }),
    []
  )

  // The island page. The layout and picks are listened to before the shape is sent, so the shell's first layout is not missed.
  const islandLoaded = islandPicks !== null && agentsLoaded
  useEffect(() => {
    if (!islandBridge) return
    document.documentElement.classList.add('island-page')
    let pushed = false
    const bridge = islandBridge
    const offs = [
      bridge.onLayout(setIslandLayout),
      bridge.onAgents((picks) => {
        pushed = true
        setIslandPicks(picks)
      })
    ]
    // The shortcut: on opens the voice popup in place of an agent's (the window has one popup), off stops the talk by closing
    // it (the hook releases the mic) and says so, which is what lets the shell drop a voice-only island.
    const offVoice = bridge.onVoice?.((on) => {
      // The shortcut wins over a wake talk: it ends it, and its own talk starts in a fresh view (the key below).
      wakeRun.current = null
      wakeBuffer.current = null
      if (wakeTimer.current) clearTimeout(wakeTimer.current)
      wakeTimer.current = null
      setIslandWake(false)
      setIslandVoice(on)
      if (on) {
        setIslandAgent(null)
        setIslandVoiceAgent(null)
      } else bridge.voiceEnded?.()
    })
    if (offVoice) offs.push(offVoice)
    // Subscribed here, before ready() is sent: the shell delivers a wake only to a page that asked before it was ready.
    const offWake = bridge.onWake?.((e) => onWakeEvent.current(e))
    if (offWake) offs.push(offWake)
    islandBridge.agents().then(
      (picks) => {
        if (!pushed) setIslandPicks(picks)
      },
      () => {
        if (!pushed) setIslandPicks([])
      }
    )
    return () => {
      for (const off of offs) off()
    }
  }, [])
  const iconCount = iconAgents.length + (iconAgents.length > 0 ? 1 : 0)
  const popupOpen = popupAgent !== null || islandVoice || islandLiveVoiceOpen
  useEffect(() => {
    if (islandBridge && islandLoaded) islandBridge.setShape(iconCount, popupOpen)
  }, [islandLoaded, iconCount, popupOpen])
  // Shown only once there is something true to draw: the picks, the agents and the chats (for the marks).
  const islandReadySent = useRef(false)
  useEffect(() => {
    if (!islandBridge || islandReadySent.current || !islandLoaded || !chatsLoaded) return
    islandReadySent.current = true
    islandBridge.ready()
  }, [islandLoaded, chatsLoaded])
  // A pick that stopped being an island agent (deleted, broken, unpicked) takes its popup with it.
  useEffect(() => {
    if (islandAgent !== null && islandLoaded && popupAgent === null) setIslandAgent(null)
  }, [islandAgent, islandLoaded, popupAgent])
  // Where this popup stands, kept for the icon's next click (a fork's new chat too).
  useEffect(() => {
    if (popupAgent === null) return
    const target = islandTargetOf(view, chats, popupAgent)
    if (target) setIslandLast((prev) => (sameTarget(prev[popupAgent], target) ? prev : { ...prev, [popupAgent]: target }))
  }, [popupAgent, view, chats])
  // The new-chat state names the folder its first message will run in.
  const newState = popupAgent !== null && popupChat === undefined
  useEffect(() => {
    if (!islandBridge || popupAgent === null || !newState || connection !== 'connected') return
    let live = true
    api.app.newChatFolder(popupAgent).then(
      (cwd) => {
        if (live) setIslandFolder({ agent: popupAgent, cwd })
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [popupAgent, newState, connection])
  const closeIsland = useCallback(() => {
    setIslandAgent(null)
    setIslandVoiceAgent(null)
  }, [])
  // Dismiss any open Dynamic Island popup (agent chat or Voice Assistant) when clicking outside the island window.
  useEffect(() => {
    if (!islandBridge || !popupOpen || islandVoice) return
    const onBlur = (): void => {
      if (islandLiveVoiceOpen) setIslandLiveVoiceOpen(false)
      if (popupAgent !== null) closeIsland()
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [popupOpen, islandVoice, islandLiveVoiceOpen, popupAgent, closeIsland])
  // Unmounting the voice view ends the talk and frees the mic; the shell is told it is over from here, whoever ended it.
  const endIslandVoice = useCallback(() => {
    setIslandVoice(false)
    setIslandWake(false)
    // A wake talk that opened no chat gives the popup back as it was (the opened chat clears `wakeRun` first).
    const run = wakeRun.current
    wakeRun.current = null
    wakeBuffer.current = null
    clearWakeTimer()
    const back = run?.before ? popupAfterTalk(run.before.target, false) : null
    if (run?.before && back) {
      setIslandAgent(run.before.agent)
      if (back.kind === 'chat') openChat(back.chatId)
      else setView({ kind: 'empty' })
    }
    islandBridge?.voiceEnded?.()
  }, [openChat, clearWakeTimer])
  // The wake word, as the shell reports it. A start while a talk runs is ignored (the machine's own rule for `start`).
  onWakeEvent.current = (e) => {
    if (e.phase === 'start') {
      if (islandVoice) return
      const target = popupAgent === null ? null : islandTargetOf(view, chats, popupAgent)
      wakeRun.current = { before: popupAgent !== null && target !== null ? { agent: popupAgent, target } : null }
      const startedAt = Date.now()
      wakeBuffer.current = wakeBufferStart(startedAt)
      clearWakeTimer()
      wakeTimer.current = setTimeout(() => {
        wakeTimer.current = null
        const b = wakeBuffer.current
        if (wakeRun.current && wakeTimedOut(startedAt, Date.now(), b?.terminal != null, b?.talkStarted === true)) endIslandVoice()
      }, WAKE_TIMEOUT_MS)
      setIslandWake(true)
      setIslandVoice(true)
      setIslandAgent(null)
      setIslandVoiceAgent(null)
      return
    }
    if (wakeRun.current === null) return
    if (wakeBuffer.current) wakeBuffer.current = wakeBufferPush(wakeBuffer.current, e)
    for (const cb of wakeListeners.current) cb(e)
    // No view is listening yet (it mounts after the start): a cancel still ends the talk.
    if (e.phase === 'cancel' && wakeListeners.current.size === 0) endIslandVoice()
  }
  // An icon: its popup closes when it is the open one, else opens at the chat or new-chat state chatToOpen picks.
  const clickIslandIcon = (name: string): void => {
    wakeRun.current = null // the user chose another popup: the one before the talk is not put back
    if (islandVoice) endIslandVoice()
    setIslandVoiceAgent(null)
    if (popupAgent === name) {
      setIslandAgent(null)
      return
    }
    const target = chatToOpen(chats, name, approvals, islandLast[name])
    setIslandAgent(name)
    if (target.kind === 'chat') openChat(target.chatId)
    else setView({ kind: 'empty' })
  }
  // The first message of the popup's new-chat state: an ordinary chat in the agent's last folder, then the send of startChat.
  const startIslandChat = async (agentName: string, text: string, pick?: CommandPick): Promise<void> => {
    const key = `island-new:${agentName}`
    const files = filesRef.current[key] ?? emptyDraftFiles
    const route = routeSend(text)
    if (route.kind === 'remind') {
      await scheduleRemind(null, text, () =>
        setDrafts((prev) => {
          if (prev[key] !== text) return prev
          const { [key]: _sent, ...rest } = prev
          return rest
        })
      )
      return
    }
    // A workflow starts from a chat, and /later and /learn send into one; the composer already refused each with its notice.
    if (route.kind === 'workflow' || route.kind === 'later' || route.kind === 'learn') return
    // Autopilot works in the folder of the chat it starts from, so it needs one.
    if (route.kind === 'autopilot') {
      report(new Error(AUTOPILOT_REFUSALS.noChat))
      return
    }
    if (route.kind === 'btw' && !sideParts(route.question)) return
    if ((text.trim() === '' && readyIds(files).length === 0) || (isStaging(files) && route.kind !== 'btw')) return
    let cwd: string
    try {
      cwd = await api.app.newChatFolder(agentName)
    } catch (e) {
      report(e)
      return
    }
    const chatId = await newChat(agentName, { cwd })
    if (chatId === null) return
    setDrafts(({ [key]: _sent, ...rest }) => rest)
    if (route.kind === 'btw') {
      setDrafts((prev) => ({ ...prev, [chatId]: text }))
      updateFiles(chatId, () => filesRef.current[key] ?? emptyDraftFiles)
    }
    updateFiles(key, () => emptyDraftFiles)
    if (route.kind === 'btw') await sendFromComposer(chatId, text, pick)
    else await sendMessage(chatId, text, files, undefined, true, pick)
  }

  // The Inbox answers through each card's own path: a chat card's RPC with its own chat id (an A→B card's is the A→B
  // chat's, as an ask card does), a handoff's socket answer, a workflow approval's RPC. A chat card's failure lands on its
  // chat as there; the Inbox shows it on the card rather than in the error strip.
  const sendInboxAnswer = (entry: WaitingEntry, a: InboxAnswer): Promise<void> => {
    if (entry.kind === 'workflow' && a.kind === 'workflow') {
      return api.workflows.approve(entry.approval.runId, entry.approval.visit.id, a.ok, a.text, a.note)
    }
    if (entry.kind === 'handoff' && a.kind === 'handoff') {
      const { handoff, agent, surface } = entry.item
      const target = { agent, chatId: handoff.chatId, requestId: handoff.id }
      return surface === 'desktop' ? desktop.answer(target, a.decision) : browser.answer(target, a.decision)
    }
    if (entry.kind === 'todo' && a.kind === 'todo') {
      return api.todos.answer(entry.item.id, a.answers)
    }
    if (entry.kind === 'peerReply' && a.kind === 'peerReply') {
      const chatId = entry.chatId
      return api.chats.answerPeerReply(chatId, entry.item.id, rpcAnswer(a)).catch((e: unknown) => {
        setSendErrors((prev) => ({ ...prev, [chatId]: errorMessage(e) }))
        throw e
      })
    }
    if (entry.kind === 'coach' && a.kind === 'coach') {
      const id = entry.entry.proposal.id
      const sending = a.action === 'apply' ? api.coach.apply(id, a.target, a.rule, a.hash) : api.coach.dismiss(id)
      // A failure broadcasts nothing: ask again so the card shows the fresh preview with the error.
      return sending.catch((e: unknown) => {
        coach.reload()
        throw e
      })
    }
    if (entry.kind === 'card' && a.kind === 'card') {
      const chatId = entry.chatId
      return sendAnswer(chatId, entry.item.id, a.reply, entry.item.agent).catch((e: unknown) => {
        setSendErrors((prev) => ({ ...prev, [chatId]: errorMessage(e) }))
        throw e
      })
    }
    return Promise.reject(new Error('This answer does not fit its card'))
  }

  // The fleet view (a desktop shell with several servers): this page reports its waiting items, answers and opens what
  // home's page sends it, and on home every other server's items join its Inbox. Without the bridge none of it runs.
  const fleet = api.desktop?.fleet
  const fleetReport = useMemo(() => {
    if (!fleet || !chatsLoaded) return null
    // A website visitor's chat is not this server's to report: not as running, not as unread.
    const listed = liveChats(chats).filter((c) => !c.embed)
    return buildReport({
      entries: inboxEntries,
      chats,
      agents,
      unread: anyUnread(listedChats(listed, agents)),
      running: listed.some((c) => c.inFlight),
      newMessages: anyNewMessage(inbox.data)
    })
  }, [fleet, chatsLoaded, inboxEntries, chats, agents, inbox.data])
  // What another server asked this one to open, as the island's requests are opened.
  const openFromFleet = (t: FleetOpenTarget): void => {
    switch (t.kind) {
      case 'chat': {
        const ask = islandOpenAsk(t.target)
        if (ask) islandOpen.current(ask.chatId, ask.live)
        return
      }
      case 'run':
        return openWorkflowRun(t.workflowId, t.runId)
      case 'todo':
        return openTodoFromInbox(t.todoId)
      case 'inbox':
        return openInbox()
    }
  }
  const { others, serverCount } = useFleet({
    fleet,
    report: fleetReport,
    ownEntries: inboxEntries,
    send: sendInboxAnswer,
    open: openFromFleet
  })
  // Only home is sent the others, so every other page merges nothing and counts as before.
  const merged = useMemo(() => mergeForeign(inboxEntries, others), [inboxEntries, others])
  const inboxWaitingCount = inboxCount(merged)
  // A foreign card's answer goes to its own server, which checks it against its own entries and answers there.
  const answerForeign = (origin: ForeignOrigin, a: InboxAnswer): Promise<void> => {
    if (!fleet) return Promise.reject(new Error('Not allowed.'))
    return fleet.answer(origin.serverId, origin.key, answerPayload(a)).then((r) => {
      if (!r.ok) throw new Error(r.error)
    })
  }

  const routinesWaiting = anyWaiting(routines)
  const workflowsWaiting = anyWorkflowWaiting(workflows)
  const openRoutine = routineView?.id ? routines.routines.find((r) => r.id === routineView.id) : undefined
  const openMiniApp = useMemo(
    () => (appsRouteId !== null ? (miniApps.apps.find((a) => a.id === appsRouteId) ?? null) : null),
    [miniApps.apps, appsRouteId]
  )
  const lastTouchedAppId = useRef<string | null>(null)
  useEffect(() => {
    if (mode !== 'apps' || settings !== null || archive || todosPage !== null || inboxPage !== null) return
    if (!openMiniApp) {
      if (appsRouteId === null) lastTouchedAppId.current = null
      return
    }
    if (lastTouchedAppId.current === openMiniApp.id) return
    lastTouchedAppId.current = openMiniApp.id
    api.miniapps.update(openMiniApp.id, { lastOpenedAt: Date.now() }).catch(() => undefined)
  }, [mode, settings, archive, todosPage, inboxPage, openMiniApp, appsRouteId])
  // The sidebar and every unread roll-up leave archived chats out: a dot there could never be cleared from the list.
  const live = liveChats(chats)
  // A website visitor's chat sits in the sidebar's Website section only, never in the agents' lists (the unread dots still count it).
  const { plain: livePlain, website: liveWebsite } = splitEmbedChats(live)
  // What a to-do card reads: every chat (an archived task chat is still there), the approval counts, and a way to its chat.
  // Memoized so card rows do not redraw on every streamed token; `navigate` reads only refs, so an older one is the same.
  const todoCardEnv = useMemo<TodoCardEnv>(
    () => ({
      agents: boardAgents.agents,
      nightAgents: boardAgents.nightAgents,
      chats,
      approvals,
      board: board.board,
      reminders: reminders.list,
      openChat: (chatId, itemId) => (itemId ? openItem(chatId, itemId) : navigate(() => openChat(chatId)))
    }),
    [boardAgents.agents, boardAgents.nightAgents, chats, approvals, board.board, reminders.list, openChat, openItem]
  )
  // What the `#` list offers: the sidebar's chats (it drops archived ones and the open one itself) and every card on the board.
  const refSource = useMemo(
    () => ({ chats: listedChats(chats, agents), cards: board.board ? [...board.board.open, ...board.board.done] : [] }),
    [chats, agents, board.board]
  )
  const railActive: RailEntry =
    settings !== null ? 'settings' : inboxPage !== null ? 'inbox' : todosPage !== null ? 'todos' : archive ? 'archived' : mode

  // What a chat's view gets: the open chat and the To-dos page's message box are the same view of the same chat.
  const chatViewProps = (chat: ChatMeta, agent: AgentSummary | null): ComponentProps<typeof ChatView> => {
    const id = chat.id
    // The room it was cloned from, for its handoff card's link; the chat another agent asked it from, for the asked bar's.
    const handoffFrom = (chat.group ? chat.group.handoff : chat.handoff)?.from.chatId ?? null
    // A peer-asked chat's `from` is the other server's chat (or empty), never one of ours.
    const askedFrom = chat.asked && !chat.asked.peer ? chat.asked.from : null
    return {
      chat,
      agents,
      agent,
      state: chatViews[id] ?? emptyChatView,
      loadingOlder: loadingOlder[id] ?? false,
      onLoadOlder: (until) => loadOlder(id, until),
      pending: unqueued(unconfirmed(chatViews[id]?.items ?? [], pendingSends[id] ?? []), chat.tasks),
      draft: drafts[id] ?? '',
      sendError: sendErrors[id] ?? null,
      sendNotice: sendNotices[id] ?? null,
      onOpenSendNotice: () => {
        const notice = sendNotices[id]
        if (notice) openWorkflowRun(notice.workflowId, notice.runId)
      },
      onDismissSendNotice: () => setSendNotices((prev) => clearNotice(prev, id)),
      workflows: workflows.workflows,
      toolsOpen: toolsOpen[id] ?? false,
      claudeFound: claudePath !== null,
      codexInfo,
      agyInfo,
      ollamaInfo,
      grokInfo,
      offline: connection !== 'connected',
      onDraftChange: (text) => setDrafts((prev) => ({ ...prev, [id]: text })),
      onToolsOpenChange: (open) => setToolsOpen((prev) => ({ ...prev, [id]: open })),
      onViewMemory: fromNav(openAgentMemory),
      onOpenTodos: (itemId) => openTodosAt(id, itemId),
      onOpenCard: (taskId) => (popout ? openOutsidePopout(todosPath(taskId)) : openTodoCard(taskId)),
      onSend: (text, pick, workflowId, how) => void sendFromComposer(id, text, pick, undefined, workflowId, how),
      onContinue: () => void sendMessage(id, CONTINUE_TEXT, emptyDraftFiles, undefined, false),
      refs: refSource,
      onAddRef: (ref, title) => addRef(id, ref, title),
      files: draftFiles[id] ?? emptyDraftFiles,
      onAddFiles: (files, origin) => addFiles(id, files, origin),
      onPickFiles: () => pickFiles(id),
      onRemoveFile: (fileKey) => removeDraftFile(id, fileKey),
      picks: draftPicks[id] ?? NO_PICKS,
      onPickRole: (pickId: string, role: PickRole) => updatePicks(id, (d) => setRole(d, pickId, role)),
      onRemovePick: (pickId: string) => updatePicks(id, (d) => removePick(d, pickId)),
      onStop: () => stopChat(id),
      onPause: () => pauseChat(id),
      onResume: () => resumeChat(id),
      // The side panel's list is of the open chat only; elsewhere (the To-dos page) the line has no count.
      runningAgents: shownChat?.id === id ? (dispatch.list ?? []).filter((s) => s.status === 'running').length : 0,
      onDismissError: () => setSendErrors(({ [id]: _d, ...rest }) => rest),
      onAnswerApproval: (requestId, reply, member) => answerApproval(id, requestId, reply, member),
      onAnswerPeerReply: (itemId, a) => answerPeerReply(id, itemId, a),
      onSetRole: (role) => setGroupRole(id, role),
      replyTo: replies[id] ?? null,
      onReplyChange: (itemId) => setReply(id, itemId),
      onReact: (itemId, emoji) => reactTo(id, itemId, emoji),
      onExplain: (itemId, selected) => void sendMessage(id, explainText(selected), emptyDraftFiles, itemId, false),
      onEdit: (itemId, text, command) => editMessage(id, itemId, text, command),
      onResend: (itemId) => resendMessage(id, itemId),
      onSwitchVersion: (itemId, index) => switchVersion(id, itemId, index),
      onFork: (itemId) => forkFrom(id, itemId),
      onMarkUnread: (itemId) => markUnread(id, itemId),
      onCatchUp: (since) => api.chats.catchUp(id, since),
      onRewrite: (draft: string) => api.chats.rewrite(id, draft),
      onExportReply: (itemId) => setExportTarget({ chat, item: itemId }),
      onXrayReply: (itemId) => openXrayAt(id, itemId),
      reminders: remindersByItem(reminders.list, id),
      ratings: {
        list: ratings.byChat[chat.id] ?? NO_RATINGS,
        onRate: (itemId, r, n) => ratings.rate(chat.id, itemId, r, n).catch(report)
      },
      // A chat popout has no Inbox to open: its chip is plain text.
      ...(popout ? {} : { onOpenReminders: () => openInboxReminders() }),
      watches: { snapshot: routines, workflows, onOpen: openWatchRoutine, onOpenWorkflow: openWatchWorkflow },
      onDropTask: (taskId) => dropTask(id, taskId),
      onSendTask: (taskId) => sendTask(id, taskId),
      onLaterCancel: (laterId) => laterAction(id, api.chats.laterCancel(id, laterId)),
      onLaterNow: (laterId) => laterAction(id, api.chats.laterNow(id, laterId)),
      onCompact: (note, member) => void compactChat(id, note, member),
      onSetModel: (model) => void settled(id, api.chats.setModel(id, model)),
      onSetPermissionMode: (mode) => void settled(id, api.chats.setPermissionMode(id, mode)),
      onSetEffort: (effort) => void settled(id, api.chats.setEffort(id, effort)),
      onCancelResume: () => void settled(id, api.chats.cancelResume(id)),
      onContinueNow: () => void settled(id, api.chats.continueNow(id)),
      onContinueOn: (engine) => {
        void settled(id, api.chats.continueOn(id, engine))
      },
      onOpenUsage: () => openSettings('usage', id),
      sideOpen: shownSideView !== null,
      onToggleSide: toggleSidePanel,
      processMark: processMark(processCounts[chat.id] ?? 0),
      onOpenProcesses: () => setSide('processes'),
      git: chat.id === openChatMeta?.id ? chatGit : null,
      changesOpen: shownSideView === 'changes' && shownChat?.id === chat.id,
      onToggleChanges: () => setSide(toggleChanges(shownSideView, liveInPanel)),
      terminalShown: terminalButtonShown(terminalAvailability, chat),
      terminalOpen: shownSideView === 'terminal' && shownChat?.id === chat.id,
      onToggleTerminal: () => {
        const next = toggleTerminal(shownSideView, liveInPanel)
        if (next === 'terminal') setTerminalFor(chat.id)
        setSide(next)
      },
      sides: sideQuestions.list,
      onOpenSide: (sideId) => openSide(id, sideId),
      onCloneRoom: () => {
        setCloneSource(chat)
      },
      onMakeRepeatable: (pick) => void makeRepeatable(chat, pick),
      handoffSourceExists: handoffFrom !== null && chats.some((c) => c.id === handoffFrom),
      onOpenHandoffSource: () => {
        if (handoffFrom !== null) navigate(() => openChat(handoffFrom))
      },
      asks: askEnv,
      workflowStepName: chat.workflow
        ? workflows.workflows.find((x) => x.id === chat.workflow?.workflowId)?.steps.find((x) => x.id === chat.workflow?.stepId)?.name
        : undefined,
      // Sent like a typed message but not from the box: the draft stays as it is.
      onAllowed: (text) => void sendMessage(id, text, emptyDraftFiles, undefined, false),
      onPickReply: (text) => void sendMessage(id, text, emptyDraftFiles, undefined, false),
      onOpenWorkflowRun: () => {
        const link = chat.workflow
        if (link) openWorkflowRun(link.workflowId, link.runId)
      },
      askedSourceExists: askedFrom !== null && chats.some((c) => c.id === askedFrom),
      onOpenAskedSource: () => {
        if (askedFrom !== null) navigate(() => openChat(askedFrom))
      },
      onOpenChat: (target: string) => navigate(() => openChat(target)),
      archived: isArchived(chat),
      onUnarchive: () => archiveChat(id, false),
      showRequest: showRequest?.chatId === id ? showRequest : null,
      focusRequest: composerFocus
    }
  }

  // The hidden file dialog the "attach" buttons click, in the shell and in the island alike.
  const attachInput = (
    <input
      ref={pickInput}
      type="file"
      multiple
      hidden
      data-testid="attach-input"
      onChange={(e) => {
        const picked = Array.from(e.target.files ?? [])
        e.target.value = '' // so choosing the same file again still fires
        if (picked.length > 0) addFiles(pickKey.current, picked, 'pick')
      }}
    />
  )

  // The pop-out window shows nothing but Mission Control; nothing else of the app runs here (see pageMode).
  if (missionPopout) {
    return (
      <>
        <MissionControl
          chats={chats}
          views={chatViews}
          costs={turnCosts}
          agents={agents}
          popout
          onOpen={openFromMissionPopout}
          onClose={closeMissionPopout}
          onPopOut={() => undefined} // the pop-out hides its own button
        />
        {popoutToast !== null && (
          <div className="mission-toast" role="status">
            {popoutToast}
          </div>
        )}
      </>
    )
  }

  if (islandBridge) {
    const bridge = islandBridge
    const icons: IslandIcon[] = iconAgents.map((agent) => ({ agent, marks: islandMarks(chats, agent.name, approvals) }))
    const summary = popupAgent === null ? undefined : agents.find((a) => a.name === popupAgent)
    let popup: IslandPopup | null = null
    if (summary) {
      const key = `island-new:${summary.name}`
      const missing = cliMissing(engineOfAgent(summary), claudePath !== null, codexInfo, agyInfo, ollamaInfo, grokInfo)
      popup = {
        agent: summary,
        title: popupChat ? chatTitle(popupChat, agents) : 'New chat',
        chatId: popupChat?.id ?? null,
        recent: recentRows(chats, summary.name, approvals, popupChat?.id ?? null, Date.now(), agents),
        body: popupChat ? (
          <ChatView key={popupChat.id} {...chatViewProps(popupChat, summary)} compact />
        ) : (
          <IslandNewChat
            key={key}
            agent={summary}
            draft={drafts[key] ?? ''}
            folder={islandFolder?.agent === summary.name ? islandFolder.cwd : null}
            cliFound={missing === null}
            blockedReason={connection !== 'connected' ? OFFLINE_REASON : missing}
            askable={islandAskable}
            files={draftFiles[key] ?? emptyDraftFiles}
            onDraftChange={(text) => setDrafts((prev) => ({ ...prev, [key]: text }))}
            onSend={(text, pick) => void startIslandChat(summary.name, text, pick)}
            onAddFiles={(files, origin) => addFiles(key, files, origin)}
            onPickFiles={() => pickFiles(key)}
            onRemoveFile={(fileKey) => removeDraftFile(key, fileKey)}
          />
        )
      }
    }
    // A card's Show on desktop and a handoff's Open Desktop open the main window on the chat and the live view; a browser
    // handoff stays inline in its card, as in the main app.
    const show = (agent: string | undefined, point: { x: number; y: number } | null): void => {
      if (popupChat) bridge.openMain({ chatId: popupChat.id, live: { kind: 'desktop', agent: agent ?? popupChat.agentName, point } })
    }
    // An in-app link (a Zumi Bot reply's) opens the main window; the island's own address never changes.
    const openLink = (path: string): void => bridge.openMain(islandLinkTarget(path))
    const islandDesktop = {
      ...desktop,
      open: (target: DesktopTarget): void => {
        const { chatId, requestId } = target
        if (chatId === undefined) return
        bridge.openMain({
          chatId,
          live: requestId === undefined ? null : { kind: 'handoff', surface: 'desktop', target: { agent: target.agent, chatId, requestId } }
        })
      }
    }
    return (
      <AgentBrowserContext.Provider value={browser}>
        <AgentDesktopContext.Provider value={islandDesktop}>
          <DesktopShowContext.Provider value={show}>
            <AppLinkContext.Provider value={openLink}>
              <IslandView
                bridge={bridge}
                layout={islandLayout}
                icons={icons}
                openName={popupAgent}
                onIcon={clickIslandIcon}
                popup={popup}
                error={error?.text ?? null}
                onDismissError={() => setError(null)}
                onNewChat={() => setView({ kind: 'empty' })}
                onPickChat={openChat}
                onClose={closeIsland}
                voice={
                  islandVoice ? (
                    <VoiceTalkView
                      key={islandWake ? 'wake' : 'talk'}
                      agents={agents}
                      talk={voiceStatus?.talk ?? null}
                      available={talkShown}
                      autoStart
                      noTap
                      island
                      compact
                      wake={islandWake ? subscribeWake : undefined}
                      onWakeStarted={markWakeStarted}
                      onEnded={endIslandVoice}
                      onOpenChat={(id, agent) => {
                        // The request's chat opens in this popup; the shell keeps the window while the popup is up (no agent
                        // needs to be on the strip), and drops it when the popup closes.
                        wakeRun.current = null // a chat opened: nothing to put back
                        endIslandVoice()
                        if (agent === null) return bridge.openMain({ chatId: id, live: null })
                        setIslandVoiceAgent(agent)
                        setIslandAgent(agent)
                        openChat(id)
                      }}
                    />
                  ) : islandLiveVoiceOpen ? (
                    <LiveVoiceBody
                      state={liveVoice}
                      onState={setLiveVoice}
                      onOpenChat={(id) => {
                        setIslandLiveVoiceOpen(false)
                        bridge.openMain({ chatId: id, live: null })
                      }}
                      compact
                    />
                  ) : null
                }
                onCloseVoice={() => {
                  if (islandVoice) endIslandVoice()
                  setIslandLiveVoiceOpen(false)
                }}
                liveVoiceOrb={{
                  phase: liveVoice.muted && liveVoice.running ? 'muted' : liveVoice.phase,
                  running: liveVoice.running,
                  open: islandLiveVoiceOpen,
                  onClick: () => {
                    if (islandVoice) endIslandVoice()
                    if (popupAgent) closeIsland()
                    setIslandLiveVoiceOpen((v) => !v)
                  }
                }}
              />
              {attachInput}
            </AppLinkContext.Provider>
          </DesktopShowContext.Provider>
        </AgentDesktopContext.Provider>
      </AgentBrowserContext.Provider>
    )
  }

  return (
    <AgentBrowserContext.Provider value={browser}>
      <AgentDesktopContext.Provider value={desktop}>
        <DesktopShowContext.Provider value={showOnDesktop}>
          <MainContexts todoCardEnv={todoCardEnv} openInAgentBrowser={openUrlInBrowser}>
            <div className={popout ? 'shell popout' : 'shell'}>
              {!popout && (
                <Rail
                  active={railActive}
                  open={navOpen}
                  liveVoiceRunning={liveVoice.running}
                  liveVoiceOpen={liveVoiceOpen}
                  onLiveVoice={() => setLiveVoiceOpen((v) => !v)}
                  agentsPending={pendingElsewhere(approvals, null)}
                  agentsUnread={anyUnread(listedChats(live, agents))}
                  routinesWaiting={routinesWaiting}
                  workflowsWaiting={workflowsWaiting}
                  inboxBadge={countText(inboxWaitingCount)}
                  inboxNew={anyNewMessage(inbox.data)}
                  todosBadge={todosBadge}
                  account={account}
                  claudeProfiles={claudeProfiles}
                  claudeFound={claudePath === undefined ? undefined : claudePath !== null}
                  onAccountOpen={loadAccount}
                  onSwitchClaudeProfile={switchClaudeProfile}
                  onHome={openHome}
                  onAgents={() => switchMode('agents')}
                  onRoutines={() => switchMode('routines')}
                  onWorkflows={() => switchMode('workflows')}
                  onApps={() => switchMode('apps')}
                  onInbox={openInbox}
                  onTodos={openTodos}
                  onArchived={openArchived}
                  onMission={openMission}
                  onSettings={() => openSettings('general', null, true)}
                  onUsageDetails={() => openSettings('usage')}
                  onPalette={() => setPalette(true)}
                />
              )}
              {popout ? null : settings !== null ? (
                <SettingsNav
                  open={navOpen}
                  onClose={closeNav}
                  section={shownSection(settings.section, hasIsland)}
                  sections={visibleSections(vps, hasIsland)}
                  backLabel={
                    inboxPage !== null
                      ? 'Back to inbox'
                      : todosPage !== null
                        ? 'Back to to-dos'
                        : archive
                          ? 'Back to archived'
                          : mode === 'routines'
                            ? 'Back to routines'
                            : mode === 'workflows'
                              ? 'Back to workflows'
                              : mode === 'apps'
                                ? 'Back to apps'
                                : 'Back to chats'
                  }
                  pending={pendingElsewhere(approvals, null)}
                  unread={unreadElsewhere(listedChats(live, agents), null)}
                  onSection={fromNav((section) => navigate(() => setSettings({ section, usageChat: null })))}
                  onBack={() => navigate(closeSettings)}
                />
              ) : inboxPage !== null || todosPage !== null ? null : archive ? (
                <ArchivedNav
                  open={navOpen}
                  onClose={closeNav}
                  chats={chats}
                  agents={agents}
                  selectedChatId={view.kind === 'chat' ? view.chatId : null}
                  pending={pendingElsewhere(approvals, null)}
                  unread={unreadElsewhere(listedChats(live, agents), null)}
                  onBack={closeArchived}
                  onOpenChat={fromNav((id) => navigate(() => openChat(id)))}
                  onPopoutChat={popoutChat}
                  onExportChat={fromNav((chat: ChatMeta) => setExportTarget({ chat, item: null }))}
                  onInvite={fromNav((scope: InviteScope, title: string) => setInviteTarget({ scope, title }))}
                  onUnarchive={(ids) => {
                    for (const id of ids) archiveChat(id, false)
                  }}
                  onDeleteChats={(ids) => {
                    // One at a time, as single deletes go: each rewrites the chat index and the sidebar layout.
                    void (async () => {
                      for (const id of ids) await deleteChat(id)
                    })()
                  }}
                />
              ) : mode === 'routines' ? (
                <RoutinesSidebar
                  open={navOpen}
                  onClose={closeNav}
                  snapshot={routines}
                  agents={agents}
                  chats={chats}
                  now={now}
                  selectedId={routineView?.id ?? null}
                  onNew={fromNav(() => openRoutineGuarded(null))}
                  onOpen={fromNav(openRoutineGuarded)}
                  onError={report}
                />
              ) : mode === 'workflows' ? (
                <WorkflowsNav
                  open={navOpen}
                  onClose={closeNav}
                  snapshot={workflows}
                  now={now}
                  selectedId={workflowsRoute.workflowId}
                  selectedRunId={workflowsRoute.runId}
                  onNew={fromNav(newWorkflowGuarded)}
                  onOpen={fromNav((id: string) => openWorkflowGuarded(id))}
                  onOpenRun={fromNav((id: string, runId: string) => openWorkflowGuarded(id, runId))}
                  onError={report}
                />
              ) : mode === 'apps' ? (
                <AppsSidebar
                  open={navOpen}
                  onClose={closeNav}
                  apps={miniApps.apps}
                  chats={chats}
                  workflows={workflows.workflows}
                  selectedId={appsRouteId}
                  onOpen={fromNav((id: string) => setAppsRouteId(id))}
                  onOpenSourceChat={fromNav((chatId: string) => openMiniAppSourceChat(chatId))}
                  onAppUpdated={() => miniApps.reload()}
                  onResetState={(id: string) => {
                    setMiniAppReloads((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
                  }}
                  onDeleted={(id: string) => {
                    if (appsRouteId === id) setAppsRouteId(null)
                    miniApps.reload()
                  }}
                  onError={report}
                />
              ) : (
                <Sidebar
                  open={navOpen}
                  onClose={closeNav}
                  agents={agents}
                  chats={livePlain}
                  websiteChats={liveWebsite}
                  pendingByChat={approvals}
                  terminalCounts={terminalCounts}
                  selectedChatId={view.kind === 'chat' ? view.chatId : null}
                  layout={sidebarLayout.layout}
                  onLayoutChange={sidebarLayout.save}
                  selectedAgentPath={
                    view.kind === 'editor'
                      ? view.filePath
                      : view.kind === 'start'
                        ? (agents.find((a) => a.name === newDraft.agentName)?.filePath ?? null)
                        : null
                  }
                  onNewAgent={fromNav(() => openEditorGuarded(null))}
                  onImportPack={fromNav((file: File) => {
                    setPackNotice(null)
                    setPackImport((p) => ({ file, key: (p?.key ?? 0) + 1 }))
                  })}
                  onNewGroup={fromNav(() => navigate(newGroup))}
                  onOpenAgent={fromNav(openEditorGuarded)}
                  onPickAgent={fromNav((name) => navigate(() => void openAgentChat(name)))}
                  onNewChat={fromNav((name, folder) => navigate(() => void newChat(name, folder)))}
                  onDeleteAgent={(filePath) => void deleteAgent(filePath)}
                  onOpenChat={fromNav((id) => navigate(() => openChat(id)))}
                  onPopoutChat={popoutChat}
                  onSplitChat={setSplit}
                  onRenameChat={(id, title) => void renameChat(id, title)}
                  onRenameChatWithAi={(id) => void renameChatWithAi(id)}
                  naming={naming}
                  onCloneRoom={fromNav((chat: ChatMeta) => {
                    setCloneSource(chat)
                  })}
                  onContinueChat={fromNav((chat: ChatMeta) => {
                    setCloneSource(chat)
                  })}
                  onDeleteChat={(id) => void deleteChat(id)}
                  onArchiveChat={(id) => archiveChat(id, true)}
                  onMuteChat={muteChat}
                  onExportChat={fromNav((chat: ChatMeta) => setExportTarget({ chat, item: null }))}
                  onInvite={fromNav((scope: InviteScope, title: string) => setInviteTarget({ scope, title }))}
                  onMakeRepeatable={fromNav((chat: ChatMeta, pick: RepeatablePick) => navigate(() => void makeRepeatable(chat, pick)))}
                  allChats={chats}
                  connected={connection === 'connected'}
                  onOpenMessage={openMessage}
                />
              )}
              {navOpen && <div className="nav-backdrop" data-testid="nav-backdrop" onClick={closeNav} />}
              <main className="main" inert={navOpen || voicePage !== null || missionPage !== null}>
                {popout ? (
                  <PopoutHeader
                    chat={openChatMeta ?? null}
                    agents={agents}
                    sideOpen={shownSideView !== null}
                    onToggleSide={toggleSidePanel}
                    processMark={shownChat ? processMark(processCounts[shownChat.id] ?? 0) : null}
                    onOpenProcesses={() => setSide('processes')}
                    bridge={popoutBridge}
                    colorKey={`${theme}:${accent}`}
                  />
                ) : (
                  <MobileBar
                    title={
                      settings
                        ? settingsLabel(shownSection(settings.section, hasIsland), api.desktop !== null)
                        : inboxPage !== null
                          ? 'Inbox'
                          : todosPage !== null
                            ? 'To-dos'
                            : archive && view.kind !== 'chat'
                              ? 'Archived'
                              : mode === 'routines' && !archive
                                ? (openRoutine?.name ?? (routineView?.id === null ? 'New routine' : 'Routines'))
                                : mode === 'workflows' && !archive
                                  ? 'Workflows'
                                  : mode === 'apps' && !archive
                                    ? (openMiniApp?.title ?? 'Apps')
                                    : barTitle(view.kind, openChatMeta, newDraft.mode === 'group', agents)
                    }
                    icon={settings || inboxPage !== null || todosPage !== null || (mode !== 'agents' && !archive) ? undefined : barIcon}
                    navOpen={navOpen}
                    pending={pendingElsewhere(approvals, openChatMeta?.id ?? null)}
                    unread={unreadElsewhere(listedChats(live, agents), openChatMeta?.id ?? null)}
                    onOpenNav={() => setNavOpen(true)}
                    toggleRef={navToggle}
                    onTalk={talkShown ? openVoice : undefined}
                    action={
                      narrowScreen && shownChat !== null && panelChatId !== null && todosPage === null ? (
                        <>
                          <ProcessMark mark={processMark(processCounts[shownChat.id] ?? 0)} onOpen={() => setSide('processes')} />
                          <SidePanelToggle open={shownSideView !== null} onToggle={toggleSidePanel} />
                        </>
                      ) : undefined
                    }
                  />
                )}
                {connectionLabel && <ConnectionBar label={connectionLabel} />}
                {error && (
                  <div className="error-strip" role="alert">
                    <span>{error.text}</span>
                    {canRetryHub(error) && <HubRetry onView={(v) => setError((cur) => errorAfterHub(cur, v, true))} />}
                    <button type="button" className="icon-btn" aria-label="Dismiss error" onClick={() => setError(null)}>
                      ✕
                    </button>
                  </div>
                )}
                {packNotice && (
                  <div className="connection-bar pack-notice" role="status" data-testid="pack-notice">
                    <span>{packNotice}</span>
                    <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setPackNotice(null)}>
                      ✕
                    </button>
                  </div>
                )}
                {claudePath === null && <ClaudeBanner onPathFound={setClaudePath} />}
                <div className="browser-workspace">
                  <div className="browser-chat">
                    {routeChat !== null ? null : popout ? (
                      shownChat ? (
                        <DispatchLinkContext.Provider value={dispatchLink}>
                          <RunLinkContext.Provider value={runLink}>
                            <ChatView key={shownChat.id} {...chatViewProps(shownChat, openChatAgent ?? null)} popout />
                          </RunLinkContext.Provider>
                        </DispatchLinkContext.Provider>
                      ) : chatsLoaded ? (
                        <PopoutGone />
                      ) : null
                    ) : settings ? (
                      <SettingsPage
                        section={shownSection(settings.section, hasIsland)}
                        vps={vps}
                        theme={theme}
                        onThemeChange={changeTheme}
                        accent={accent}
                        onAccentChange={changeAccent}
                        agents={agents}
                        usageChat={settings.usageChat}
                        usageChatTitle={friendlyText(chats.find((c) => c.id === settings.usageChat)?.title ?? '', agents) || null}
                        onClearUsageChat={() => setSettings({ section: 'usage', usageChat: null })}
                        onOpenChat={openRunChat}
                        onOpenItem={openItem}
                        chatTitle={(id) => {
                          const c = chats.find((x) => x.id === id)
                          return c ? friendlyText(c.title, agents) || c.title : null
                        }}
                        editorHandle={editorHandle}
                        onSection={(s) => openSettings(s)}
                        serverCount={serverCount}
                      />
                    ) : inboxPage !== null ? (
                      <InboxPage
                        filter={inboxFilter}
                        onFilter={setInboxFilter}
                        {...(inboxOpenFilter ? { openFilter: inboxOpenFilter } : {})}
                        waitingCount={inboxWaitingCount}
                        newCount={inboxNewCount}
                        reminderCount={upcoming(reminders.list).length}
                        reminders={
                          <InboxReminders
                            reminders={reminders.list}
                            onOpenTodo={openTodoFromInbox}
                            onReload={reminders.reload}
                            focusRequest={inboxOpenFilter?.focusNew && inboxFilter === 'reminders' ? inboxOpenFilter.n : 0}
                            onFocused={clearInboxFocusNew}
                          />
                        }
                        waiting={
                          <InboxWaiting
                            entries={merged.entries}
                            chats={chats}
                            agents={agents}
                            lines={inboxHolds.lines}
                            coach={coach.entries}
                            onCoachReload={coach.reload}
                            onCoachUndone={inboxHolds.release}
                            errors={inboxHolds.errors}
                            origins={merged.origins}
                            foreignLines={merged.lines}
                            onAnswer={(e, a) => {
                              const origin = merged.origins.get(e.key)
                              if (origin) inboxHolds.hold(answeredLine(e, a, origin.chats), answerForeign(origin, a))
                              else inboxHolds.hold(answeredLine(e, a, chats), sendInboxAnswer(e, a))
                            }}
                            onOpenForeign={(serverId, t) => fleet?.open(serverId, t)}
                            onRemindersReload={reminders.reload}
                            onOpenChat={(chatId) => openFromInbox(chatId, null)}
                            onOpenRun={openWorkflowRun}
                            onOpenTodo={openTodoFromInbox}
                            onShowDesktop={(chatId, agent, point) => openFromInbox(chatId, { kind: 'desktop', chatId, agent, point })}
                            onOpenLive={(e) =>
                              openFromInbox(e.chatId, {
                                kind: 'handoff',
                                chatId: e.chatId,
                                surface: e.item.surface === 'desktop' ? 'desktop' : 'browser',
                                target: { agent: e.item.agent, chatId: e.item.handoff.chatId, requestId: e.item.handoff.id }
                              })
                            }
                          />
                        }
                        messages={
                          inbox.data === null || !workflows.loaded || inboxHeld.current === null ? (
                            <div className="file-note" data-testid="inbox-loading">
                              Loading…
                            </div>
                          ) : (
                            <InboxMessages
                              data={inbox.data}
                              runs={workflows}
                              heldSeenAt={inboxHeld.current}
                              focusId={inboxPage.messageId}
                              shown={inboxFilter === 'all' || inboxFilter === 'messages'}
                              onFocused={inboxFocused}
                              onChange={inbox.reload}
                              onOpenRun={openWorkflowRun}
                              items={reportItems}
                              chats={reportChats}
                              approvals={approvals}
                              onOpenChat={(chatId) => openFromInbox(chatId, null)}
                              onOpenTodo={openTodoFromInbox}
                              now={now}
                            />
                          )
                        }
                      />
                    ) : todosPage !== null ? (
                      <TodoBoard
                        board={board.board}
                        agents={boardAgents.agents}
                        nightAgents={boardAgents.nightAgents}
                        hubNote={boardAgents.hubNote}
                        hubAway={boardAgents.hubAway}
                        chats={chats}
                        approvals={approvals}
                        openId={todosPage.taskId}
                        onOpen={(taskId) => setTodosPage({ taskId })}
                        onRefresh={board.refresh}
                        now={now}
                        view={todosView}
                        onView={setTodosView}
                        filter={todosFilter}
                        onFilter={setTodosFilter}
                        vps={vps}
                      />
                    ) : mode === 'routines' && !archive ? (
                      routineView && (routineView.id === null || openRoutine) ? (
                        <RoutineEditor
                          key={routineView.id ?? `new-${newRoutineKey}`}
                          routine={openRoutine ?? null}
                          agents={boardAgents.agents}
                          chats={chats}
                          sections={sidebarLayout.layout?.sections ?? NO_SECTIONS}
                          runs={openRoutine ? (routines.runs[openRoutine.id] ?? []) : []}
                          onOpenChat={openRunChat}
                          handle={editorHandle}
                          onSaved={routineSaved}
                          onDeleted={() => setRoutineView(null)}
                          onDuplicated={routineDuplicated}
                          onClose={() => setRoutineView(null)}
                          onError={report}
                        />
                      ) : (
                        <div className="routine-placeholder" data-testid="routine-placeholder">
                          Select a routine or add a new one.
                        </div>
                      )
                    ) : mode === 'workflows' && !archive ? (
                      <WorkflowsMode
                        route={workflowsRoute}
                        snapshot={workflows}
                        agents={boardAgents.workflowAgents}
                        chats={chats}
                        sections={sidebarLayout.layout?.sections ?? NO_SECTIONS}
                        handle={editorHandle}
                        onOpen={openWorkflowGuarded}
                        onNew={newWorkflowGuarded}
                        onOpenChat={openRunChat}
                        onError={report}
                      />
                    ) : mode === 'apps' && !archive ? (
                      <MiniAppView
                        app={openMiniApp}
                        requestedId={appsRouteId}
                        loaded={miniApps.loaded}
                        hasAnyApps={miniApps.apps.length > 0}
                        chats={chats}
                        agents={agents}
                        workflows={workflows.workflows}
                        externalReloadToken={openMiniApp ? (miniAppReloads[openMiniApp.id] ?? 0) : 0}
                        onOpenSourceChat={(chatId) => openMiniAppSourceChat(chatId)}
                        onAskUpdate={(app: PinnedMiniApp) => {
                          if (app.chatId) openMiniAppSourceChat(app.chatId, miniAppUpdateDraft(app))
                        }}
                        onAppUpdated={() => miniApps.reload()}
                        onDeleted={(id) => {
                          if (appsRouteId === id) setAppsRouteId(null)
                          miniApps.reload()
                        }}
                        onError={report}
                      />
                    ) : view.kind === 'chat' && openChatMeta && (isGroup(openChatMeta) || openChatAgent) ? (
                      <DispatchLinkContext.Provider value={dispatchLink}>
                        {/* Here only: the island popup's chat view gets no Run, having no Processes panel to show a run in. */}
                        <RunLinkContext.Provider value={runLink}>
                          <ChatView key={openChatMeta.id} {...chatViewProps(openChatMeta, openChatAgent ?? null)} />
                        </RunLinkContext.Provider>
                      </DispatchLinkContext.Provider>
                    ) : view.kind === 'editor' ? (
                      <AgentEditor
                        key={editorKey}
                        filePath={view.filePath}
                        handle={editorHandle}
                        onSaved={editorSaved}
                        onDeleted={() => setView({ kind: 'empty' })}
                        onDuplicated={agentDuplicated}
                        onError={report}
                        focusMemory={view.focusMemory === true}
                        onOpenConnectors={() => openSettings('connectors')}
                      />
                    ) : archive ? (
                      <div className="routine-placeholder" data-testid="archived-placeholder">
                        Select an archived chat or room.
                      </div>
                    ) : (
                      <NewChatView
                        agents={agents}
                        peers={outboundPeers}
                        chats={chats}
                        draft={newDraft}
                        intro={view.kind === 'start'}
                        claudeFound={claudePath !== null}
                        codexInfo={codexInfo}
                        agyInfo={agyInfo}
                        ollamaInfo={ollamaInfo}
                        grokInfo={grokInfo}
                        offline={connection !== 'connected'}
                        onDraftChange={setNewDraft}
                        onChooseFolder={chooseNewChatFolder}
                        git={newGit !== null && newGit.cwd === newCwd ? newGit : null}
                        onToggleWorktree={toggleNewWorktree}
                        onSend={(text, pick) => void (newDraft.mode === 'group' ? startGroup(text, pick) : startChat(text, pick))}
                        refs={refSource}
                        onAddRef={(ref, title) => addRef('new', ref, title)}
                        files={draftFiles.new ?? emptyDraftFiles}
                        onAddFiles={(files, origin) => addFiles('new', files, origin)}
                        onPickFiles={() => pickFiles('new')}
                        onRemoveFile={(fileKey) => removeDraftFile('new', fileKey)}
                      />
                    )}
                  </div>
                  {/* One view in the side panel at a time: a browser or desktop is hidden while a chat view shows and comes back when it closes. */}
                  {/* An X-ray belongs to one chat's reply: on another chat the panel shows its list instead. */}
                  {(shownSideView === 'menu' || (shownSideView === 'xray' && xrayFocus?.chatId !== shownChat?.id)) && shownChat ? (
                    <SidePanelMenu
                      chat={shownChat}
                      filesCount={filesCount(chatFiles.list)}
                      sidesCount={sideThreads(sideQuestions.list).length}
                      todosLeft={todosLeft}
                      offline={connection !== 'connected'}
                      agents={agents}
                      onOpenFiles={() => setSide('files')}
                      gitChanged={chatGit !== null && !chatGit.removed && shownChat.id === openChatMeta?.id ? chatGit.changed : null}
                      onOpenChanges={() => setSide('changes')}
                      onOpenSides={() => {
                        setSideFocus(null)
                        setSide('btw')
                      }}
                      onOpenTodos={() => {
                        setTodosFocus(null)
                        setSide('todos')
                      }}
                      dispatchBadge={dispatchBadge(dispatch.list ?? [])}
                      onOpenDispatch={() => {
                        setDispatchFocus(null)
                        setSide('dispatch')
                      }}
                      processesBadge={processesBadge(processes.list ?? [])}
                      onOpenProcesses={() => setSide('processes')}
                      terminalRunning={terminalButtonShown(terminalAvailability, shownChat) ? (terminalCounts[shownChat.id] ?? 0) : null}
                      onOpenTerminal={() => openTerminal(shownChat.id)}
                      onOpenBrowser={(agent) => openSideBrowser(agent, shownChat.id)}
                      onOpenDesktop={(agent) => openSideDesktop(agent, shownChat.id)}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'btw' && shownChat ? (
                    <SidePanel
                      key={shownChat.id}
                      chat={shownChat}
                      chats={chats}
                      list={sideQuestions.list}
                      agents={agents}
                      focusId={sideFocus?.chatId === shownChat.id ? sideFocus.id : null}
                      focusRequest={sideFocus?.n ?? 0}
                      failed={sideQuestions.failed}
                      sourceExists={shownChat.asked && !shownChat.asked.peer ? chats.some((c) => c.id === shownChat.asked!.from) : true}
                      onRetry={sideQuestions.retry}
                      // The panel is already open and the composer's draft is not this text: unlike /btw, nothing else to do.
                      onAsk={async (text) => (await api.btw.ask(shownChat.id, text, crypto.randomUUID())).id}
                      onFollow={async (threadId, text) => {
                        await api.btw.follow(shownChat.id, threadId, text, crypto.randomUUID())
                      }}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                      onShowInChat={(id) => {
                        setShowRequest((r) => ({ chatId: shownChat.id, itemId: id, n: (r?.n ?? 0) + 1 }))
                        closeFilesIfNarrow()
                      }}
                      onStop={(id) => api.btw.stop(shownChat.id, id)}
                      onAgain={async (id) => {
                        await api.btw.again(shownChat.id, id)
                      }}
                      onOpenLink={(chatId, entryId) => askActions.current?.openSide(chatId, entryId)}
                    />
                  ) : shownSideView === 'dispatch' && shownChat ? (
                    <DispatchPanel
                      key={shownChat.id}
                      chat={shownChat}
                      list={dispatch.list}
                      failed={dispatch.failed}
                      onRetry={dispatch.retry}
                      connected={connection === 'connected'}
                      focusId={dispatchFocus?.chatId === shownChat.id ? dispatchFocus.id : null}
                      focusRequest={dispatchFocus?.n ?? 0}
                      waiting={dispatchWaiting}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'xray' && shownChat && xrayFocus?.chatId === shownChat.id ? (
                    <XrayPanel
                      chatId={shownChat.id}
                      itemId={xrayFocus.itemId}
                      focusRequest={xrayFocus.n}
                      connected={connection === 'connected'}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'processes' && shownChat ? (
                    <ProcessesPanel
                      key={shownChat.id}
                      chat={shownChat}
                      list={processes.list}
                      failed={processes.failed}
                      onRetry={processes.retry}
                      connected={connection === 'connected'}
                      focusId={processFocus?.chatId === shownChat.id ? processFocus.id : null}
                      focusRequest={processFocus?.n ?? 0}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'terminal' && shownChat ? (
                    <TerminalPanel
                      key={shownChat.id}
                      chat={shownChat}
                      connected={connection === 'connected'}
                      requested={terminalFor === shownChat.id}
                      ask={terminalAsk?.chatId === shownChat.id ? terminalAsk : null}
                      onAskTaken={(key) => setTerminalAsk((a) => (a?.key === key ? null : a))}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'todos' && shownChat ? (
                    <TodosPanel
                      key={shownChat.id}
                      chat={shownChat}
                      items={todos.items}
                      failed={todos.failed}
                      onRetry={todos.retry}
                      onRefresh={todos.refresh}
                      visibleIds={todoVisibleIds}
                      historyComplete={todoHistoryDone}
                      focusItemId={todosFocus?.chatId === shownChat.id ? todosFocus.itemId : null}
                      focusRequest={todosFocus?.n ?? 0}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                      onShowInChat={(itemId) => {
                        setShowRequest((r) => ({ chatId: shownChat.id, itemId, n: (r?.n ?? 0) + 1 }))
                        closeFilesIfNarrow()
                      }}
                    />
                  ) : shownSideView === 'files' && shownChat ? (
                    <FilesPanel
                      key={shownChat.id}
                      chat={shownChat}
                      list={chatFiles.list}
                      failed={chatFiles.failed}
                      onRetry={chatFiles.retry}
                      agents={agents}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                      onShow={(itemId) => {
                        setShowRequest((r) => ({ chatId: shownChat.id, itemId, n: (r?.n ?? 0) + 1 }))
                        closeFilesIfNarrow() // the sheet covers the chat
                      }}
                      onQuote={(block) => {
                        setDrafts((prev) => ({ ...prev, [shownChat.id]: withFileQuote(prev[shownChat.id] ?? '', block) }))
                        setComposerFocus((n) => n + 1)
                        closeFilesIfNarrow()
                      }}
                      onExplain={
                        canSend
                          ? (block, member) => {
                              void sendMessage(shownChat.id, explainFileText(block, member), emptyDraftFiles, undefined, false)
                              closeFilesIfNarrow()
                            }
                          : null
                      }
                    />
                  ) : shownSideView === 'changes' && shownChat ? (
                    <GitChangesPanel
                      key={shownChat.id}
                      chat={shownChat}
                      onBack={() => setSide('menu')}
                      onClose={closeSideView}
                      onLoaded={reloadChatGit}
                      onPickAgain={(card) => pickAgain(card.agent, shownChat.id, card.pickId)}
                      onQuote={(block) => {
                        setDrafts((prev) => ({ ...prev, [shownChat.id]: withFileQuote(prev[shownChat.id] ?? '', block) }))
                        setComposerFocus((n) => n + 1)
                        closeFilesIfNarrow()
                      }}
                      onExplain={
                        canSend
                          ? (block, member) => {
                              void sendMessage(shownChat.id, explainFileText(block, member), emptyDraftFiles, undefined, false)
                              closeFilesIfNarrow()
                            }
                          : null
                      }
                      onSendReview={
                        canSend
                          ? (text) => {
                              void sendMessage(shownChat.id, text, emptyDraftFiles, undefined, false)
                              closeFilesIfNarrow() // the sheet covers the chat, and the review is now a message in it
                            }
                          : null
                      }
                    />
                  ) : shownSideView === 'browser' ? (
                    <BrowserPanel onBack={shownChat ? () => setSide('menu') : undefined} />
                  ) : shownSideView === 'desktop' ? (
                    <DesktopPanel onBack={shownChat ? () => setSide('menu') : undefined} approvalPending={desktopApproval} />
                  ) : null}
                </div>
                {narrowScreen && !popout && (
                  <TabBar
                    railActive={railActive}
                    agentsPending={pendingElsewhere(approvals, null)}
                    agentsUnread={anyUnread(listedChats(live, agents))}
                    routinesWaiting={routinesWaiting}
                    workflowsWaiting={workflowsWaiting}
                    inboxBadge={countText(inboxWaitingCount)}
                    inboxNew={anyNewMessage(inbox.data)}
                    todosBadge={todosBadge}
                    onGo={(tab) => (tab === 'inbox' ? openInbox() : tab === 'todos' ? openTodos() : switchMode(tab))}
                    onList={() => setNavOpen(true)}
                  />
                )}
              </main>
              {!popout && islandBridge === null && splitId !== null && <SplitPane chatId={splitId} onClose={() => setSplit(null)} />}
              {attachInput}
              <FolderPickerHost />
              {islandBridge === null && !popout && <UpdateHost onWhatsNew={() => openSettings('about')} />}
              {teachOpen && <TeachPanel onClose={() => setTeachOpen(false)} onSend={teachToZumiBot} />}
              {cloneSource && (
                <CloneRoomDialog
                  key={cloneSource.id}
                  chat={cloneSource}
                  takenTitles={chats.map((c) => c.title)}
                  memberCount={(chats.find((c) => c.id === cloneSource.id) ?? cloneSource).group?.members.length ?? 0}
                  {...(cloneSource.group ? {} : { agents })}
                  // A council reads no handoff: every round starts fresh.
                  canSummarize={!isCouncil(cloneSource) && canSummarizeView(chatViews[cloneSource.id], !cloneSource.group)}
                  onClose={() => {
                    setCloneSource(null)
                  }}
                  onCreated={(meta) => roomCloned(cloneSource.id, meta)}
                />
              )}
              {packImport && (
                <AgentPackImport
                  key={packImport.key}
                  file={packImport.file}
                  onClose={() => setPackImport(null)}
                  onInstalled={(r) => {
                    const after = afterInstall(r)
                    setPackImport(null)
                    setPackNotice(after.notice)
                    refreshAgents()
                    setOpenAfterImport(after.open)
                  }}
                />
              )}
              {exportTarget && (
                <ExportDialog
                  key={`${exportTarget.chat.id}:${exportTarget.item ?? ''}`}
                  chat={exportTarget.chat}
                  item={exportTarget.item}
                  onClose={() => setExportTarget(null)}
                />
              )}
              {inviteTarget && (
                <InviteDialog
                  key={JSON.stringify(inviteTarget.scope)}
                  scope={inviteTarget.scope}
                  title={inviteTarget.title}
                  onClose={() => setInviteTarget(null)}
                />
              )}
              <ViewerHost />
              {missionPage !== null && (
                <MissionControl
                  chats={chats}
                  views={chatViews}
                  costs={turnCosts}
                  agents={agents}
                  popout={missionPage.popout}
                  canPopOut={canPopOutMission(api.desktop)}
                  onOpen={openChatFromNotification}
                  onClose={closeMission}
                  onPopOut={() => popOutMission(api.desktop, window.open.bind(window))}
                />
              )}
              {!popout && liveVoiceOpen && (
                <LiveVoicePanel
                  state={liveVoice}
                  onState={setLiveVoice}
                  onOpenChat={(id) => openChatFromNotification(id)}
                  onClose={() => setLiveVoiceOpen(false)}
                />
              )}
              {palette && (
                <CommandPalette
                  sources={paletteSources}
                  connected={connection === 'connected'}
                  onPick={pickPalette}
                  onPickMessage={(hit, query) => {
                    setPalette(false)
                    openMessage(hit, query)
                  }}
                  onClose={() => setPalette(false)}
                />
              )}
              {voicePage !== null && (
                <div className="voice-page" role="dialog" aria-label="Voice conversation" data-testid="voice-page">
                  <VoiceTalkView
                    agents={agents}
                    talk={voiceStatus?.talk ?? null}
                    available={talkShown}
                    autoStart={voicePage.start}
                    onOpenChat={(id) => {
                      setVoicePage(null)
                      openChatFromNotification(id)
                    }}
                    onClose={() => setVoicePage(null)}
                  />
                </div>
              )}
              {pendingNav && (
                <ConfirmDialog
                  title="Unsaved changes"
                  message={`This ${settings !== null ? 'vault item' : mode === 'routines' ? 'routine' : mode === 'workflows' ? 'workflow' : 'agent'} has unsaved changes. Save them before leaving?`}
                  buttons={[
                    { label: 'Save', value: 'save' },
                    { label: 'Discard', value: 'discard', danger: true },
                    { label: 'Cancel', value: 'cancel' }
                  ]}
                  initialFocus="cancel"
                  onResolve={(choice) => void resolveNavigation(choice)}
                />
              )}
            </div>
          </MainContexts>
        </DesktopShowContext.Provider>
      </AgentDesktopContext.Provider>
    </AgentBrowserContext.Provider>
  )
}
