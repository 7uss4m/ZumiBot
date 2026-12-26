import { useTurnEtas } from './net/useTurnEtas'
import { loadUiPref, useUiPref } from './state/uiPrefs'
import { AUTOPILOT_REFUSALS } from '@zumibot/shared/autopilot'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode
} from 'react'
import { flushSync } from 'react-dom'
import { ATTACH_MAX_BYTES, stageErrors } from '@zumibot/shared/attachments'
import type { CommandPick } from '@zumibot/shared/commands'
import { sideParts } from '@zumibot/shared/btw'
import { isArchived } from '@zumibot/shared/archive'
import type { SearchHit } from '@zumibot/shared/search'
import type { Routine } from '@zumibot/shared/routines'
import { groupKey, type SidebarSection } from '@zumibot/shared/sidebarLayout'
import type { DesktopTarget } from '@zumibot/shared/desktop'
import type { FleetOpenTarget } from '@zumibot/shared/fleet'
import {
  isGroup,
  type AgentSummary,
  type BranchNode,
  type ChatConflict,
  type ChatMeta,
  type ClaudeProfile,
  type StageResult
} from '@zumibot/shared/types'
import { engineReturnDue } from '@zumibot/shared/engineSwitch'
import { chatEngine, engineOfAgent, isSwitchEngine } from '@zumibot/shared/engine'
import { INITIAL_LIVE_VOICE_STATE, type LiveVoiceState } from '@zumibot/shared/liveVoice'
import { LiveVoiceBody, LiveVoicePanel } from './components/LiveVoicePanel'
import { modelFits } from '@zumibot/shared/chatModel'
import { lastTurn, limitHit } from '@zumibot/shared/limitResume'
import { DEFAULT_EFFORT, engineChatEffort, engineChatMode } from '@zumibot/shared/chatRun'
import { api } from './api'
import { AgentBrowserContext, useAgentBrowser } from './useAgentBrowser'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ZUMI_LEARN_COMMAND } from '@zumibot/shared/learn'
import { ZUMI_TEACH_COMMAND } from '@zumibot/shared/teach'
import type { PickChip, PickRole } from '@zumibot/shared/picks'
import type { TabOffer } from '@zumibot/shared/webTab'
import { addPick, removePick, setRole, changeLocal, isLocal, keepPicks } from './state/draftPicks'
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
import { useCardEdits } from './useCardEdits'
import { CardEditToast } from './components/CardEditToast'
import { TodosPanel } from './components/TodosPanel'
import { useDispatch } from './useDispatch'
import { DispatchPanel } from './components/DispatchPanel'
import { LineagePanel } from './components/LineagePanel'
import { XrayPanel } from './components/XrayPanel'
import { ConflictsPanel } from './components/ConflictsPanel'
import { OutlinePanel } from './components/OutlinePanel'
import { outlineStore, useOutline } from './net/useOutline'
import { OUTLINE_GONE } from './state/outline'
import { BranchMapPanel } from './components/BranchMapPanel'
import { WhiteboardPanel } from './components/WhiteboardPanel'
import { jumpOf } from './state/branchMap'
import { ProcessesPanel } from './components/ProcessesPanel'
import { TerminalPanel } from './components/TerminalPanel'
import { useChatTerminals, useTerminalAvailability, useTerminalCounts } from './useTerminals'
import { terminalButtonShown } from './state/terminals'
import { useOutboundPeers } from './useOutboundPeers'
import { useProcessCounts, useProcesses } from './useProcesses'
import { processesBadge, processMark } from './state/processes'
import { DispatchLinkContext, type DispatchLink } from './components/dispatchLink'
import { RunLinkContext, type RunLink } from './components/runLink'
import { cliMissing } from './state/agentEngine'
import { dispatchBadge, linkState, waitingIds } from './state/dispatchPanel'
import { CardDialog, TodoBoard } from './components/TodoBoard'
import { TodoCardEnvContext, type TodoCardEnv } from './components/TodoCard'
import { boardBadge } from './state/todoBoard'
import { InboxPage } from './components/InboxPage'
import { InboxMessages } from './components/InboxMessages'
import { InboxWaiting } from './components/InboxWaiting'
import { InboxReminders } from './components/InboxReminders'
import { useInboxMessages, useMarkInboxSeen } from './net/useInboxMessages'
import { useCoach } from './net/useCoach'
import { reviewWeekSummary } from './state/coach'
import { useRatings } from './net/useRatings'
import { useWhiteboardCount } from './net/useWhiteboardCount'
import { useReminders } from './net/useReminders'
import { useWelcomeBack } from './net/useWelcomeBack'
import { WelcomeBackCard } from './components/WelcomeBackCard'
import type { WelcomeTarget } from '@zumibot/shared/welcomeBack'
import { useWorkflowApprovals } from './net/useWorkflowApprovals'
import { useTurnCosts } from './net/useTurnCosts'
import { useInboxHolds } from './useInboxHolds'
import { useFleet } from './useFleet'
import { answerPayload, buildReport, inboxCount, mergeForeign, type ForeignOrigin } from './state/fleet'
import {
  answeredLine,
  anyNewMessage,
  countText,
  heldSeenAt,
  loadKey,
  messageView,
  needsOlder,
  ownPending,
  waitingChats,
  waitingEntries,
  type InboxAnswer,
  type WaitingEntry
} from './state/inbox'
import { historyComplete, panelView } from './state/todosPanel'
import { SidePanel } from './components/SidePanel'
import { routeSend, sideThreads } from './state/sideQuestions'
import { learnRequest } from './state/learn'
import { remindRest } from '@zumibot/shared/reminders'
import type { ChatRating } from '@zumibot/shared/ratings'
import { remindersByItem, upcoming } from './state/reminders'
import { startedNotice } from './state/sendNotices'
import { browserZone } from './state/later'
import { useAgentCursors } from './useAgentCursors'
import { useNotifications } from './useNotifications'
import { useSharedItem } from './useSharedItem'
import { mergeSharedDraft } from './state/shareTarget'
import { useTalkShown, useVoiceStatus } from './useDictation'
import { VoiceTalkView } from './components/VoiceTalkView'
import { askableAgents } from './state/agentAsk'
import { chatToOpen, islandAgents, islandMarks, pendingApproval, popupAgentOf, type IslandTarget } from './state/island'
import { islandOpenAsk, islandTargetOf, recentRows } from './state/islandView'
import { useListLayout, useSidebarLayout } from './useSidebarLayout'
import {
  appStatusStore,
  changeAccent,
  changeTheme,
  loadAccount,
  quiet,
  report,
  setClaudePath,
  setError,
  useAppStatus,
  useAppStatusEffects
} from './useAppStatus'
import { routinesStore, useRoutines } from './useRoutines'
import { sidePanelStore, useSidePanel } from './useSidePanel'
import type { LiveAsk } from './state/sidePanelStore'
import { islandStore, registerIslandWakeHost, useIsland, useIslandEffects } from './useIsland'
import type { WakeBefore } from './state/islandStore'
import { initialLocation, navigationStore, useNavigation } from './useNavigation'
import { parseLocation, type JumpTarget } from './state/navigationStore'
import { chatsStore, useChats } from './useChats'
import { NO_PICKS, upsertChat } from './state/chatsStore'
import { AgentEditor, type EditorHandle, type SavedAgent } from './components/AgentEditor'
import { ArchivedNav } from './components/ArchivedNav'
import { BotIcon } from './components/BotIcon'
import { ChatView } from './components/ChatView'
import { setPendingLooks } from './screenCapture'
import { ClaudeBanner } from './components/ClaudeBanner'
import { HubRetry } from './components/HubRetry'
import { canRetryHub, errorAfterHub, type AppError } from './state/hubError'
import { TeleportDialog } from './components/TeleportDialog'
import { useTeleport } from './useTeleport'
import { endError, type TeleportMode } from './state/teleport'
import { CloneRoomDialog } from './components/CloneRoomDialog'
import { TeachPanel, type TeachFrame } from './components/TeachPanel'
import { AgentPackImport } from './components/AgentPackImport'
import type { InviteScope } from '@zumibot/shared/invite'
import { ExportDialog } from './components/ExportDialog'
import { RevertDialog } from './components/RevertDialog'
import { revertToastText } from './state/revertDialog'
import { InviteDialog } from './components/InviteDialog'
import { MAKE_REPEATABLE, repeatableRequest, type RepeatablePick } from './state/makeRepeatable'
import { autoskillText } from './state/autoskill'
import { useAutoskill } from './net/useAutoskill'
import type { AutoskillKind, AutoskillSuggestion } from '@zumibot/shared/autoskill'
import { TURN_INTO_APP_PROMPT, canTurnIntoApp } from './state/chatToApp'
import { ConfirmDialog } from './components/ConfirmDialog'
import { UpdateHost } from './components/UpdateHost'
import { ConnectionBar, OFFLINE_REASON } from './components/ConnectionBar'
import { AppLinkContext, CardLinkContext } from './components/Markdown'
import { islandLinkTarget, pathToOpen } from './state/appLink'
import { forkDraftKey, parseForkDraft, staysInPopout } from './state/popout'
import { IslandNewChat, IslandView, type IslandIcon, type IslandPopup } from './components/IslandView'
import type { IslandBarMode, IslandSize } from '@zumibot/shared/islandLayout'
import type { IslandAsk } from './components/DynamicIsland'
import type { ApprovalDecision } from '@zumibot/shared/types'
import { connectionBarLabel } from './state/connectionBar'
import { FolderPickerHost } from './components/FolderPickerHost'
import { MemberStack } from './components/MemberStack'
import { MobileBar } from './components/MobileBar'
import { PopoutGone, PopoutHeader } from './components/PopoutHeader'
import { isMac } from './components/WorkflowMenu'
import { NewChatView } from './components/NewChatView'
import { RoutineEditor } from './components/RoutineEditor'
import { RoutinesSidebar } from './components/RoutinesSidebar'
import { Sidebar } from './components/Sidebar'
import { SidebarToggle, SidebarToggleContext } from './components/SidebarToggle'
import { HistoryButtons } from './components/HistoryButtons'
import { SettingsNav, SettingsPage } from './components/Settings'
import { jumpToSetting } from './settingsJump'
import type { SettingsItem } from './state/settingsSearch'
import { Rail, type RailEntry } from './components/Rail'
import { MissionControl } from './components/MissionControl'
import { WrappedView } from './components/WrappedView'
import { TabBar } from './components/TabBar'
import { ShortcutSheet } from './components/ShortcutSheet'
import { TYPING_FIELD } from './typingHold'
import { CommandPalette } from './components/CommandPalette'
import { ViewerHost } from './components/FileViewer'
import type { PaletteSources, PaletteTarget } from './state/commandPalette'
import { WorkflowsMode, WorkflowsNav } from './components/WorkflowsMode'
import { useBoardAgents } from './net/useBoardAgents'
import { useWorkflows } from './net/useWorkflows'
import { anyWaiting as anyWorkflowWaiting } from './state/workflows'
import { AppsSidebar } from './components/AppsSidebar'
import { MiniAppView } from './components/MiniAppView'
import { useMiniApps } from './net/useMiniApps'
import { miniAppUpdateDraft } from './state/miniApps'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import { ProcessMark, SidePanelMenu, SidePanelToggle } from './components/SidePanelMenu'
import { saveRailMode as storeRailMode, type RailMode } from './state/railMode'
import { isSidebarKey, loadSidebarCollapsed, saveSidebarCollapsed } from './state/sidebarCollapsed'
import { anyWaiting } from './state/routinesList'
import { errorMessage } from './errors'
import { NARROW_QUERY, useNarrow } from './media'
import { refFileName, type RefTarget } from '@zumibot/shared/refs'
import { islandBridge } from './net/island'
import { SplitPane } from './components/SplitPane'
import { loadSplitChat, saveSplitChat, splitStillValid } from './state/splitView'
import { appHistory, historyKey } from './net/appHistory'
import { openChatWindow, popoutBridge, popoutChatId } from './net/popout'
import { panelPage } from './net/panel'
import { NOT_IN_PANEL, lastPanelChat, rememberPanelChat } from './state/panel'
import { usePanelShell } from './usePanelShell'
import { PanelHeader, PanelHome, PanelSettings } from './components/PanelPage'
import { canPopOutMission, openChatFromMessage, openFromPopout, popOutMission } from './net/missionWindow'
import { onBeforeSignedOut } from './net/signedOut'
import type { ApprovalReply } from './state/approvals'
import { anyUnread, listedChats, unreadElsewhere } from './state/unread'
import { liveChats } from './state/archive'
import { chatPanelId, splitEmbedChats } from './state/embeds'
import { saveDrafts, sessionDrafts } from './state/draftStore'
import { isNotConnected, pendingFromItems } from './state/resync'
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
import { emptyChatView } from './state/chatView'
import { failSend, unconfirmed, unqueued, type PendingSend, type UserItem } from './state/pendingSends'
import { forgetPreview, rememberPreview } from './state/localPreviews'
import { newChatTarget, newGroupTarget } from './state/newChat'
import { failureMessage, quietRejection, rejectedSendState, shouldRestoreDraft } from './state/sendFailure'
import { chatTitle, reusableChat, type NewChatFolder } from './state/sidebarTree'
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
import { createUndoSends, type HeldMessage } from './state/undoSend'
import { explainText } from './state/reply'
import { explainFileText, filesCount, withFileQuote } from './state/filesPanel'
import { isChatView, isOpenBrowser, isOpenDesktop, panelLive, pendingHandoff, shownSide, type LiveView } from './state/sidePanel'
import { useGitStatus } from './useGitStatus'
import { useConflicts } from './useConflicts'
import { SnowLayer } from './components/SnowLayer'
import { PanelTabContext } from './components/TabChip'
import { desktopApprovalPending } from './state/desktopView'
import { screenPending } from './state/screenShare'
import {
  MISSION,
  MISSION_POPOUT,
  VOICE,
  appsPath,
  archivedPath,
  historyStep,
  inboxFromPath,
  inboxPath,
  missionFromPath,
  pathFor,
  routinesPath,
  settingsPath,
  todosPath,
  workflowsPath,
  type SettingsSection
} from './state/route'

// The Mission Control pop-out window: this page shows only Mission Control, like the island page shows only the island.
const missionPopout = initialLocation.mission?.popout === true
// Pages that draw none of the app's lists or views (the island, the Mission Control pop-out): they load none of them.
// A chat popout does load what its one chat shows, so it is not in this one (see pageMode).
const noApp = islandBridge !== null || missionPopout

export type { RoutineView, View } from './state/navigationStore'

const NO_RATINGS: readonly ChatRating[] = []
const NO_CONFLICTS: readonly ChatConflict[] = []
const MINUTE_MS = 60_000
const POPOUT_TOAST_MS = 4000
const POPOUT_CLOSE_WAIT_MS = 150
const NO_SECTIONS: readonly SidebarSection[] = [] // while the sidebar layout loads

// Test-only: main passes ZUMIBOT_TEST_OPEN=editor:<file> as ?testOpen=<file>.
const testOpenFile = (): string | null => new URLSearchParams(location.search).get('testOpen')

// Only a desktop shell new enough to have the island offers its Settings section.
const hasIsland = api.desktop?.island !== undefined

// A chat popped out into a window of its own (`/chat/<id>?popout=1`): that one chat, no rail, sidebar, palette or history.
// Chrome's side panel (`/panel`) is laid out as one, but moves between chats and its own list.
const popout = popoutChatId !== null || panelPage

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
  openCard,
  toggleSidebar,
  children
}: {
  todoCardEnv: ComponentProps<typeof TodoCardEnvContext.Provider>['value']
  openInAgentBrowser?: (url: string) => void
  /** Opens a card's link over the page; null where it goes to the board instead (the board itself). */
  openCard: ((taskId: string) => void) | null
  /** Hides or shows the column beside the rail; null where the view has none to hide. */
  toggleSidebar: (() => void) | null
  children: ReactNode
}) {
  return (
    <TodoCardEnvContext.Provider value={todoCardEnv}>
      <LinkMenuContext.Provider value={{ openInAgentBrowser }}>
        <AppLinkContext.Provider value={popout ? openOutsidePopout : null}>
          <CardLinkContext.Provider value={popout ? null : openCard}>
            <SidebarToggleContext.Provider value={popout ? null : toggleSidebar}>{children}</SidebarToggleContext.Provider>
          </CardLinkContext.Provider>
        </AppLinkContext.Provider>
      </LinkMenuContext.Provider>
    </TodoCardEnvContext.Provider>
  )
}

export default function App() {
  const {
    agents,
    hiddenAgents,
    naming,
    chats,
    chatViews,
    drafts,
    draftFiles,
    draftPicks,
    sendErrors,
    sendNotices,
    loadingOlder,
    pendingSends,
    replies,
    toolsOpen,
    newDraft,
    approvals,
    peerLive,
    chatsLoaded,
    agentsLoaded,
    newGit
  } = useChats()
  const {
    view,
    editorKey,
    pendingNav,
    navOpen,
    mode,
    routeChat,
    routineView,
    newRoutineKey,
    workflowsRoute,
    appsRouteId,
    settings,
    archive,
    todosPage,
    todosView,
    todosFilter,
    inboxPage,
    inboxFilter,
    inboxOpenFilter,
    voicePage,
    missionPage,
    jump,
    palette,
    shortcutSheet
  } = useNavigation()
  const { claudePath, codexInfo, agyInfo, grokInfo, error, errorLoad, theme, accent, account, connection, everConnected, graceElapsed, vps } =
    useAppStatus()
  useAppStatusEffects(pageMode)
  const outboundPeers = useOutboundPeers()
  const teleporting = useTeleport((e) => {
    const error = endError(e)
    if (error !== null) chatsStore.setSendError(e.chatId, error)
  })
  const [teleportTarget, setTeleportTarget] = useState<{ chatId: string; mode: TeleportMode } | null>(null)
  // Read from the list: a chat deleted under the dialog takes it along.
  const teleportChat = teleportTarget && chats.find((c) => c.id === teleportTarget.chatId)
  // The room the Clone room dialog copies (or the single chat Continue with… hands on), as it was when the dialog opened:
  // a source deleted meanwhile fails on the server, and the dialog shows why.
  const [cloneSource, setCloneSource] = useState<ChatMeta | null>(null)
  const [teachOpen, setTeachOpen] = useState(false)
  // The Export dialog: a chat, and the agent message whose reply it offers (null = the whole chat only).
  const [exportTarget, setExportTarget] = useState<{ chat: ChatMeta; item: string | null } | null>(null)
  const [wrappedOpen, setWrappedOpen] = useState(false)
  const [revertTarget, setRevertTarget] = useState<{ chat: ChatMeta; fromItemId: string; initialPaths?: ReadonlySet<string> } | null>(null)
  const [revertToast, setRevertToast] = useState<string | null>(null)
  useEffect(() => {
    if (revertToast === null) return
    const t = setTimeout(() => setRevertToast(null), 5000)
    return () => clearTimeout(t)
  }, [revertToast])
  const [inviteTarget, setInviteTarget] = useState<{ scope: InviteScope; title: string } | null>(null)
  // The Import agent pack dialog: the file it stages (the key remounts it for the same file chosen twice), and the line shown once it installed.
  const [packImport, setPackImport] = useState<{ file: File; key: number } | null>(null)
  const [packNotice, setPackNotice] = useState<string | null>(null)
  // The agent to open in Agent Studio once the agents list holds it (an install's push may come after its answer).
  const [openAfterImport, setOpenAfterImport] = useState<string | null>(null)
  const navToggle = useRef<HTMLButtonElement>(null)
  const { routines, routinesLoaded } = useRoutines()
  const workflows = useWorkflows(connection === 'connected' && !noApp)
  const miniApps = useMiniApps(connection === 'connected' && !noApp)
  const welcomeDigest = useWelcomeBack(connection === 'connected' && !noApp)
  // Per-app external reload counters incremented when state is reset from AppsSidebar.
  const [miniAppReloads, setMiniAppReloads] = useState<Record<string, number>>({})
  const talkShown = useTalkShown()
  // The shell runs the wake word only where voice requests work; the island page has no such bridge.
  useEffect(() => {
    if (!islandBridge) api.desktop?.island?.reportWake?.(talkShown)
  }, [talkShown])
  const voiceStatus = useVoiceStatus()
  const {
    side,
    sideFocus,
    todosFocus,
    dispatchFocus,
    xrayFocus,
    linesFocus,
    processFocus,
    changesFocus,
    showRequest,
    composerFocus,
    liveAsk,
    terminalFor,
    terminalAsk,
    repick,
    pendingUrl
  } = useSidePanel()
  // Set where the shown chat and the live views are known, below: Esc needs both and is wired before them.
  const listShown = useRef(false) // a chat view (the list, Files, side questions) is on screen, not just chosen
  const liveBehind = useRef<LiveView | null>(null) // a browser or desktop open in the panel waits behind a chat view
  const askingSides = useRef(new Set<string>())
  const startingRuns = useRef(new Set<string>()) // chats with a /run-workflow on its way
  const schedulingLater = useRef(new Set<string>()) // chats with a /later on its way
  const startingAutopilot = useRef(new Set<string>()) // chats with an /autopilot on its way
  const schedulingRemind = useRef(false) // a /remind on its way
  const {
    picks: islandPicks,
    agent: islandAgent,
    voiceAgent: islandVoiceAgent,
    last: islandLast,
    layout: islandLayout,
    voice: islandVoice,
    wake: islandWake,
    folder: islandFolder
  } = useIsland()
  useIslandEffects()
  // The sidebar's "next in" text; once a minute is fine-grained enough.
  const [now, setNow] = useState(() => Date.now())

  // Latest values for async callbacks (a send can settle minutes after the render that started it).
  const latest = useRef({ chats, chatViews, drafts, view, newDraft, pendingSends, settings, todosPage, inboxPage, mode, agents, workflows })
  latest.current = { chats, chatViews, drafts, view, newDraft, pendingSends, settings, todosPage, inboxPage, mode, agents, workflows }
  // Composer messages held for Undo send (undoSend.ts); each goes through the render's latest sendMessage when its time is up.
  const fireHeld = useRef<(chatId: string, held: HeldMessage) => void>(() => {})
  const [heldSends] = useState(() => createUndoSends<HeldMessage>((chatId, held) => fireHeld.current(chatId, held)))
  const heldUntil = useSyncExternalStore(heldSends.subscribe, heldSends.getSnapshot)
  // Leaving the page sends what is held rather than losing it: the socket takes the frame before the page goes.
  useEffect(() => {
    const flush = (): void => heldSends.flushAll()
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [heldSends])
  // The browser's own Stop sharing answers the chat's waiting looks; the capture store reads them from here.
  useEffect(() => {
    setPendingLooks((chatId) => screenPending(latest.current.chatViews[chatId]?.items ?? []).map((i) => i.id))
    return () => setPendingLooks(() => [])
  }, [])

  const creating = useRef(false)
  const initialLoaded = useRef(false)
  const editorHandle = useRef<EditorHandle | null>(null)
  const navigating = useRef(false)
  const pendingTestOpen = useRef(testOpenFile())

  const sidebarLayout = useSidebarLayout(quiet)
  const routineLayout = useListLayout('routines', quiet)
  const workflowLayout = useListLayout('workflows', quiet)
  // Read when a clone lands, which can be minutes after its dialog opened: the agents and layout may have changed.
  const placing = useRef({ agents, layout: sidebarLayout.layout })
  placing.current = { agents, layout: sidebarLayout.layout }

  // The built-in agent is protected: it has no editor.
  const isBuiltInFile = useCallback((filePath: string | null) => agents.some((a) => a.builtIn && a.filePath === filePath), [agents])

  const openEditor = useCallback(
    (filePath: string | null, focusMemory = false) => {
      if (isBuiltInFile(filePath)) return
      // A memory line's View in the To-dos page's box: the editor is an Agents view, so it leaves the page for that mode.
      navigationStore.openEditor(filePath, focusMemory)
      chatsStore.leaveGroupMode()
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

  const openChat = useCallback((chatId: string) => {
    // A popout shows its own chat only: a fork, an ask card or a link to another chat opens outside it.
    if (!staysInPopout(popoutChatId, chatId)) return openOutsidePopout(pathFor(chatId))
    // A chat shows in Agents mode: leaving the To-dos page for one (a fork or an ask card in its box) switches to it.
    navigationStore.openChat(chatId)
    chatsStore.leaveGroupMode()
    chatsStore.ensureItems(chatId)
  }, [])

  const openChatInAgents = useCallback((chatId: string, jumpTarget?: JumpTarget) => {
    if (!staysInPopout(popoutChatId, chatId)) return openOutsidePopout(pathFor(chatId))
    navigationStore.openChatInAgents(chatId, jumpTarget)
    chatsStore.leaveGroupMode()
    chatsStore.ensureItems(chatId)
  }, [])

  // What the ask cards need. The chat they ask is not the open one, so its items are loaded on request (an ask card
  // with cards waiting on the user) and then kept current by its pushes, as for any chat opened once. Answering and
  // opening reach the app's own functions through the ref, which the render below keeps current.
  const askActions = useRef<{ answer: AskEnv['answer']; open: AskEnv['open']; openSide: AskEnv['openSide'] } | null>(null)
  const askEnv = useMemo<AskEnv>(
    () => ({
      chats,
      pendingByChat: approvals,
      itemsOf: (chatId) => chatViews[chatId]?.items,
      load: chatsStore.loadAsked,
      answer: (chatId, requestId, reply, agent) => askActions.current?.answer(chatId, requestId, reply, agent),
      open: (chatId) => askActions.current?.open(chatId),
      openSide: (chatId, entryId) => askActions.current?.openSide(chatId, entryId),
      peers: outboundPeers,
      peerLive
    }),
    [chats, approvals, chatViews, outboundPeers, peerLive]
  )

  // A layout effect, so Back to a chat never paints the blank in between; a chat that no longer exists leaves the
  // new-chat screen, and the address follows it there.
  useLayoutEffect(() => {
    if (routeChat === null || !chatsLoaded || !agentsLoaded) return
    if (!latest.current.chats.some((c) => c.id === routeChat)) {
      navigationStore.resolveRouteChatMissing()
      return
    }
    if (!staysInPopout(popoutChatId, routeChat)) {
      navigationStore.resolveRouteChatMissing()
      return openOutsidePopout(pathFor(routeChat))
    }
    navigationStore.resolveRouteChat(routeChat)
    chatsStore.leaveGroupMode()
    chatsStore.ensureItems(routeChat)
  }, [routeChat, chatsLoaded, agentsLoaded])

  // The first connect loads everything; a reconnect reloads what may have changed while the socket was down.
  const resync = useCallback((first: boolean) => {
    loadAccount()
    routinesStore.resync(quiet)
    const open = latest.current.view.kind === 'chat' ? latest.current.view.chatId : null
    chatsStore.resync(first, open, quiet)
    if (first) appStatusStore.loadFirst(quiet)
  }, [])

  // No push tells another page a chat was deleted, so a popout asks for the list again whenever it comes forward: its
  // own chat gone, it says so instead of keeping a composer whose every send fails.
  useEffect(() => {
    if (!popout) return
    const recheck = (): void => chatsStore.reloadChatList(quiet)
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [])

  useEffect(() => {
    onBeforeSignedOut(() => saveDrafts(sessionDrafts(), chatsStore.draftsSnapshot()))
    return api.connection.onStatus((s) => {
      if (s !== 'connected') return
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
        if (live) appStatusStore.setCodexInfo(info)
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
        if (live) appStatusStore.setAgyInfo(info)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [agyInUse, connection])

  const grokInUse = agents.some((a) => a.provider === 'grok') || chats.some((c) => c.engine === 'grok') || limitStopped
  useEffect(() => {
    if (!grokInUse || connection !== 'connected') return
    let live = true
    api.grokInfo().then(
      (info) => {
        if (live) appStatusStore.setGrokInfo(info)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [grokInUse, connection])

  // Live Voice (Jarvis): its state for the rail button, its panel and the island's orb; the island's mute hotkeys.
  const [liveVoice, setLiveVoice] = useState<LiveVoiceState>(INITIAL_LIVE_VOICE_STATE)
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false)
  const [islandLiveVoiceOpen, setIslandLiveVoiceOpen] = useState(false)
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

  // The rail's account menu lists the saved Claude Code accounts and switches between them.
  const [claudeProfiles, setClaudeProfiles] = useState<ClaudeProfile[]>([])
  const loadClaudeProfiles = useCallback(() => {
    if (!noApp) api.app.claudeProfiles().then(setClaudeProfiles, quiet)
  }, [])
  useEffect(() => {
    if (connection === 'connected') loadClaudeProfiles()
  }, [connection, loadClaudeProfiles])
  const openAccountMenu = useCallback(() => {
    loadAccount()
    loadClaudeProfiles()
  }, [loadClaudeProfiles])
  const switchClaudeProfile = useCallback((id: string) => {
    api.app.switchClaudeProfile(id).catch(report)
  }, [])

  // The error strip, with Retry when the hub is away (hubError.ts); a list that failed only for that clears once the hub is back.
  const appError: AppError | null = error === null ? null : { text: error, load: errorLoad }
  const setAppError = (next: AppError | null): void => setError(next?.text ?? null, next?.load ?? false)
  useEffect(
    () =>
      api.peers.onChanged((v) => {
        const cur = appStatusStore.getState()
        const next = errorAfterHub(cur.error === null ? null : { text: cur.error, load: cur.errorLoad }, v)
        setError(next?.text ?? null, next?.load ?? false)
      }),
    []
  )

  // A /routines or /workflows address opens that mode; it is remembered like a switch there, so the root opens it next time too.
  useEffect(() => {
    if (initialLocation.routines !== null) rememberRailMode('routines')
    else if (initialLocation.workflows !== null) rememberRailMode('workflows')
    else if (initialLocation.apps !== null) rememberRailMode('apps')
  }, [])

  // Only the Routines sidebar shows the time; refresh it on entering and then every minute.
  useEffect(() => {
    if (mode !== 'routines') return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), MINUTE_MS)
    return () => clearInterval(t)
  }, [mode])

  // Dismissing the drawer hands focus back to its toggle.
  const closeNav = useCallback(() => {
    navigationStore.closeNav()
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
      sidePanelStore.close(liveBehind.current)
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
      if (!narrow.matches) navigationStore.closeNav()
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
      navigationStore.closeNav()
      go(...args)
    }

  // The column beside the rail, hidden for more room (wide screens only: on a small one it is the drawer). The Inbox and
  // To-dos have no column, and Settings keep theirs, since their section list is the only way around them.
  const [sidebarCollapsed, setCollapsed] = useState<boolean>(loadSidebarCollapsed)
  const setSidebarCollapsed = (collapsed: boolean): void => {
    setCollapsed(collapsed)
    saveSidebarCollapsed(collapsed)
  }
  // The pressed button goes away with the press, so the focus moves to the one that takes its place.
  const refocusToggle = useRef(false)
  const toggleSidebar = (): void => {
    refocusToggle.current = true
    setSidebarCollapsed(!sidebarCollapsed)
  }
  useEffect(() => {
    if (!refocusToggle.current) return
    refocusToggle.current = false
    document.querySelector<HTMLElement>(sidebarCollapsed ? '.sidebar-show' : '#sidebar .sidebar-toggle')?.focus()
  }, [sidebarCollapsed])
  const canCollapse = settings === null && inboxPage === null && todosPage === null
  useEffect(() => {
    if (pageMode || !canCollapse) return
    const onKey = (e: KeyboardEvent): void => {
      if (!isSidebarKey(e) || window.matchMedia(NARROW_QUERY).matches) return
      // A terminal's Ctrl+B is its own (tmux's prefix); an open dialog or menu may sit in the column.
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('.xterm')) return
      // ProseMirror cancels Ctrl+B even with no bold to toggle, so from the message box a cancelled key is still ours.
      if (e.defaultPrevented && !target?.closest('.ProseMirror')) return
      if (document.querySelector('.modal-backdrop, [role="dialog"], .menu, [role="menu"]')) return
      e.preventDefault()
      if (!e.repeat) setSidebarCollapsed(!sidebarCollapsed)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canCollapse, sidebarCollapsed])

  // Every move away from the editor goes through here so unsaved edits are never dropped silently.
  const navigate = (go: () => void): void => {
    if (navigating.current) return
    if (editorHandle.current?.isDirty()) navigationStore.setPendingNav(go)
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
    navigationStore.closeNav()
    navigate(() => openChat(chatId))
  }

  // On a small screen Settings opened from the account open on their section list, which is their drawer.
  const openSettings = (section: SettingsSection, usageChat: string | null = null, list = false): void => {
    if (popout) return openOutsidePopout(settingsPath(section))
    navigationStore.closeMission() // Ctrl+, and the palette work over Mission Control, which would hide Settings
    navigate(() => {
      navigationStore.openSettings(section, usageChat, list && window.matchMedia(NARROW_QUERY).matches)
    })
  }

  // The view under Settings is still there, so leaving them returns to it.
  const closeSettings = (): void => {
    navigationStore.closeSettings()
  }

  // The main area starts empty, so a live chat never shows beside the archived list. On a small screen it opens on
  // the list, which is its drawer.
  const openArchived = (): void => {
    navigate(() => {
      setSidebarCollapsed(false) // the archived list is the column: hidden, the pick would seem to do nothing
      navigationStore.openArchived(window.matchMedia(NARROW_QUERY).matches)
    })
  }

  // Like the Inbox: the board has no column, so a phone's drawer holds only the rail and closes on the pick. Opened again
  // from Settings (or the page itself), it keeps the card it showed.
  const openTodos = (): void => {
    navigate(() => {
      navigationStore.openTodos()
    })
  }

  // The Inbox has no column, so a phone's drawer holds only the rail and closes on the pick. Opened again from Settings
  // (or the page itself), it stays as it was.
  const openInbox = (): void => {
    navigate(() => {
      navigationStore.openInbox()
    })
  }

  // The Inbox on its Reminders chip: from a chat's reminder chip, where the page may be closed or open on another chip.
  const openInboxReminders = (focusNew = false): void => {
    navigate(() => {
      navigationStore.openInboxReminders(focusNew)
    })
  }

  // The New reminder box took its focus: drop the flag so a later visit to the Inbox does not ask again.
  const clearInboxFocusNew = navigationStore.clearInboxFocusNew

  // The rail's logo: the root (Agents' new-chat screen) from any view, through the same guard.
  const openHome = (): void => {
    navigate(() => {
      navigationStore.openHome()
    })
  }

  // Opened from inside the app, Mission Control is a history entry this app pushed, so Close goes back over it; opened by
  // its address, Close replaces it with the root.
  const missionPushed = useRef(false)
  useEffect(() => {
    if (missionPage === null) missionPushed.current = false
  }, [missionPage])
  const openMission = useCallback(() => {
    // Already at its address (loaded there, or the palette's row picked while it shows): no entry is pushed, so Close must not go back.
    if (missionFromPath(location.pathname) === null) missionPushed.current = true
    navigationStore.openMission()
  }, [])
  const closeMission = useCallback(() => {
    if (missionPushed.current) {
      missionPushed.current = false
      history.back() // the popstate handler hides the page
      return
    }
    history.replaceState(history.state, '', '/')
    navigationStore.closeMission()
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
    navigationStore.dismissNavAndMission() // a page over the app would hide where the click goes (not inside navigate: onPop shows it through there)
    navigate(() => {
      navigationStore.openInboxMessage(messageId)
    })
  }, []) // navigate reads only refs and store actions

  // A card reminder's notification opens its card on the board (the same page `/todos/<id>` loads).
  const openTodoCard = useCallback((taskId: string) => {
    navigationStore.dismissNavAndMission()
    navigate(() => {
      navigationStore.openTodoCard(taskId)
    })
  }, []) // navigate reads only refs and store actions
  // A row in the side panel's To-dos opens its card in the board's dialog; a popout has no board, so the main window does.
  const openCardFromPanel = useCallback(
    (taskId: string) => (popout ? openOutsidePopout(todosPath(taskId)) : openTodoCard(taskId)),
    [openTodoCard]
  )

  // A chat opened from the list stays open, with its archived note, once the sidebar is back.
  const closeArchived = (): void => {
    navigationStore.closeArchived()
  }

  useEffect(() => {
    if (pageMode) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.repeat) return
      if (document.activeElement?.closest(`${TYPING_FIELD}, input, select, [contenteditable]:not([contenteditable="false"])`)) return
      if (shortcutSheet) {
        e.preventDefault()
        navigationStore.setShortcutSheet(false)
        return
      }
      if (document.querySelector('.modal-backdrop, [role="dialog"], .menu, [role="menu"]')) return
      e.preventDefault()
      navigationStore.setShortcutSheet(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shortcutSheet])

  // Ctrl+K (Cmd+K on a Mac) opens the palette from anywhere, or closes it. Another dialog (unsaved changes, a confirm,
  // Clone room) keeps the keyboard; inside the palette its own box takes the key first.
  useEffect(() => {
    if (pageMode) return // the island and the popouts draw no palette, so the key stays the composer's
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.defaultPrevented) return
      if (document.querySelector('.modal-backdrop:not(.palette-backdrop)')) return
      e.preventDefault()
      if (!e.repeat) {
        if (navigationStore.getState().shortcutSheet) {
          navigationStore.setShortcutSheet(false)
          navigationStore.setPalette(true)
        } else navigationStore.togglePalette()
      }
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
  }, [settings, navOpen]) // openSettings and closeSettings read only refs and store actions

  // The mic in the top bar: a tap, so the page may start listening at once.
  const openVoice = navigationStore.openVoice

  // A notification click takes the same path as a /chat/<id> address, so a chat deleted since falls back to the
  // empty view; it goes through the unsaved-changes guard like any other move.
  const openChatFromNotification = useCallback((chatId: string) => {
    navigationStore.dismissNavAndMission() // as in openInboxMessage; a tile click arrives here too
    navigate(() => {
      navigationStore.routeToChat(chatId)
    })
  }, []) // navigate reads only refs and store actions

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
      const parsed = parseLocation(location.pathname, location.search)
      navigate(() => navigationStore.applyPopState(parsed))
    }
    const stop = appHistory.start()
    window.addEventListener('popstate', onPop)
    return () => {
      stop()
      window.removeEventListener('popstate', onPop)
    }
  }, []) // navigate reads only refs and store actions, so the first render's copy stays right

  // The top bar's Back and Forward by key. With nowhere to go the key stays the browser's.
  useEffect(() => {
    if (pageMode) return
    const onKey = (e: KeyboardEvent): void => {
      const step = historyKey(e, isMac())
      if (step === null || e.defaultPrevented || document.querySelector('.modal-backdrop')) return
      const { canBack, canForward } = appHistory.getState()
      if (step === 'back' ? !canBack : !canForward) return
      e.preventDefault()
      if (step === 'back') appHistory.back()
      else appHistory.forward()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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
    if (step === 'push') appHistory.push(wantPath)
    else if (step === 'replace') history.replaceState(history.state, '', wantPath)
    lastPath.current = wantPath
  })

  // A routine the URL named that does not exist, or one deleted elsewhere while open: once the list is in, Routines shows
  // nothing open and the address is corrected in place (the path was held back meanwhile, so lastPath is not this one).
  useLayoutEffect(() => {
    if (!routinesLoaded || !routineMissing) return
    navigationStore.setRoutineView(null)
    lastPath.current = null
  }, [routinesLoaded, routineMissing])

  useLayoutEffect(() => {
    if (!miniApps.loaded || !appMissing) return
    navigationStore.setAppsRouteId(null)
    lastPath.current = null
  }, [miniApps.loaded, appMissing])

  // Leaving Agents for Routines unmounts the editor, so it gets the same unsaved-changes guard as any other navigation.
  // The rail is also there under Settings, To-dos and Archived: its Agents and Routines entries leave them, the drawer stays as it is.
  const switchMode = (m: RailMode): void => {
    if (m === mode && settings === null && !archive && todosPage === null && inboxPage === null) return
    navigate(() => navigationStore.switchMode(m)) // either editor may hold unsaved edits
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
    navigate(() => navigationStore.setWorkflowsRoute({ workflowId, runId, ...(audit ? { audit: true } : {}) }))
  }
  const newWorkflowGuarded = (): void => {
    navigate(() => navigationStore.newWorkflow())
  }

  // Re-clicking the open routine must not prompt or reset it.
  const openRoutineGuarded = (id: string | null): void => {
    if (routineView && routineView.id === id && id !== null) return
    // A fresh key per New routine: after Discard the old editor would otherwise keep its edits.
    navigate(() => navigationStore.openRoutine(id))
  }

  // Opening a run's chat leaves Routines, so it goes through the same unsaved-changes guard.
  const openRunChat = (chatId: string): void => {
    navigate(() => {
      if (!staysInPopout(popoutChatId, chatId)) return openOutsidePopout(pathFor(chatId))
      navigationStore.openRunChat(chatId)
      chatsStore.leaveGroupMode()
      chatsStore.ensureItems(chatId)
    })
  }

  // The Watching chip's Open in Routines: leaves the chat for the routine, through the same guard. A popout opens it outside.
  const openWatchRoutine = (id: string): void => {
    if (popout) return openOutsidePopout(routinesPath({ id }))
    navigate(() => navigationStore.goToRoutine(id))
  }

  // The Watching chip's Open in Workflows: a watch with follow-up steps, opened on the workflow itself.
  const openWatchWorkflow = (workflowId: string): void => openWorkflowRun(workflowId, null)

  // The bar over a workflow step's chat leaves Agents for the run, through the same guard.
  const openWorkflowRun = (workflowId: string, runId: string | null): void => {
    if (popout) return openOutsidePopout(workflowsPath(workflowId, runId, false))
    navigate(() => navigationStore.goToWorkflow({ workflowId, runId }))
  }

  // A message search hit: its chat, scrolled to the message once its view has mounted (see the jump effect).
  const openMessage = (hit: SearchHit, query: string): void => {
    navigationStore.dismissNavAndMission() // the palette's hits show over Mission Control too
    navigate(() => {
      openChatInAgents(hit.chatId, { chatId: hit.chatId, itemId: hit.itemId, query })
    })
  }

  // The Audit log's Show in chat and a card's creator chat link: opens the chat scrolled to the item, as a search hit is.
  const openItem = useCallback(
    (chatId: string, itemId: string | null): void => {
      navigationStore.closeNav()
      navigate(() => {
        openChatInAgents(chatId, itemId !== null ? { chatId, itemId } : undefined)
      })
    },
    [openChatInAgents]
  )

  const openMiniAppSourceChat = (chatId: string, prefill?: string): void => {
    if (!chats.some((c) => c.id === chatId)) return
    navigate(() => {
      const apply = (): void => {
        openChatInAgents(chatId)
        if (prefill) {
          chatsStore.updateDraft(chatId, (prev) => (prev?.trim() ? `${prev}\n\n${prefill}` : prefill))
          sidePanelStore.focusComposer()
        }
      }
      // After an async editor save in resolveNavigation, keep view, draft prefill and focusComposer in one render.
      if (prefill) flushSync(apply)
      else apply()
    })
  }

  // A palette row, through the same unsaved-changes guard as the rail and the sidebar. The views that pick their own
  // drawer state (To-dos, Archived) and Settings keep doing so.
  const pickPalette = (t: PaletteTarget): void => {
    navigationStore.setPalette(false)
    if (t.kind === 'action' && t.action === 'shortcuts') return navigationStore.setShortcutSheet(true)
    if (t.kind === 'view' && t.view === 'wrapped') return setWrappedOpen(true)
    if (t.kind === 'view' && t.view === 'mission') return openMission()
    navigationStore.closeMission() // the palette opens over Mission Control: whatever it picks must show
    if (t.kind === 'view' && t.view === 'todos') return openTodos()
    if (t.kind === 'view' && t.view === 'inbox') return openInbox()
    if (t.kind === 'view' && t.view === 'archived') return openArchived()
    if (t.kind === 'settings') return openSettings(t.section)
    navigationStore.closeNav()
    switch (t.kind) {
      case 'view':
        if (t.view === 'agents' || t.view === 'routines' || t.view === 'workflows' || t.view === 'apps') switchMode(t.view)
        return
      case 'chat':
        return navigate(() => openChatInAgents(t.chatId))
      case 'agent':
        return navigate(() => {
          navigationStore.toMode('agents')
          // An agent whose file has an error cannot chat: Agent Studio shows why. Zumi Bot has no editor.
          if (t.broken && !isBuiltInFile(t.filePath)) openEditor(t.filePath)
          else void openAgentChat(t.name)
        })
      case 'routine':
        return navigate(() => navigationStore.goToRoutine(t.id))
      case 'workflow':
        return navigate(() => navigationStore.goToWorkflow({ workflowId: t.id, runId: null }))
      case 'app':
        return navigate(() => navigationStore.goToApp(t.id))
      case 'action':
        if (t.action === 'new-reminder' || t.action === 'show-reminders') return openInboxReminders(t.action === 'new-reminder')
        if (t.action === 'teach') return setTeachOpen(true)
        return navigate(() => {
          if (t.action === 'new-routine' || t.action === 'new-workflow') {
            // Fresh keys, as their New buttons give: a blank editor even after an earlier one was discarded.
            if (t.action === 'new-routine') navigationStore.goToRoutine(null)
            else navigationStore.goToNewWorkflow()
            return
          }
          if (t.action === 'new-agent') {
            navigationStore.toMode('agents')
            openEditor(null)
          } else if (t.action === 'new-group') {
            // After an async editor save in resolveNavigation, keep mode/view and group newDraft in one render.
            flushSync(() => {
              navigationStore.toMode('agents')
              navigationStore.setView({ kind: 'empty' })
              chatsStore.enterGroupMode()
            })
          } else {
            // After an async editor save in resolveNavigation, keep mode/view and single newDraft in one render.
            flushSync(() => {
              navigationStore.toMode('agents')
              navigationStore.setView({ kind: 'empty' })
              chatsStore.leaveGroupMode()
            })
          }
        })
    }
  }

  // Show the saved routine at once; the pushed snapshot may arrive a moment later.
  const routineSaved = (saved: Routine): void => {
    routinesStore.saved(saved)
    navigationStore.setRoutineView({ id: saved.id })
  }

  // A copy opens on its RPC answer, which may come before the push that lists it; listed first so it never reads as missing.
  const routineDuplicated = (copy: Routine): void => {
    routinesStore.duplicated(copy)
    navigate(() => navigationStore.setRoutineView({ id: copy.id }))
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
    navigationStore.setPendingNav(null)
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
    const { renamedFrom, name } = saved
    const renamed = Boolean(renamedFrom && renamedFrom !== name)
    // AgentEditor calls onSaved after an async save RPC (DefaultLane); keep renamed view and chat/draft updates in one render.
    flushSync(() => {
      navigationStore.editorSaved(saved.filePath)
      if (renamed && renamedFrom) {
        // Main already rewrote the stored chats; mirror it on the local copies so concurrent meta pushes survive.
        chatsStore.renameAgents([{ from: renamedFrom, to: name }])
      }
    })
    chatsStore.refreshAgents()
  }

  // Duplicate saved any edits first, so opening the copy never asks about unsaved changes.
  const agentDuplicated = (copy: SavedAgent): void => {
    chatsStore.refreshAgents()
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
      // After async create RPC (DefaultLane), keep chats/chatViews and view in one render so ChatView mounts with its meta immediately.
      flushSync(() => {
        chatsStore.chatCreated(meta)
        navigationStore.setView({ kind: 'chat', chatId: meta.id })
      })
      return meta.id
    } catch (e) {
      report(e)
      return null
    } finally {
      creating.current = false
    }
  }

  // The agent start screen keeps the draft's text and, for the same agent, its folder; it never opens the folder dialog.
  const showAgentStart = (agentName: string): void => {
    // openAgentChat can reach here after async calls (DefaultLane); keep newDraft and start view in one render.
    flushSync(() => {
      chatsStore.showAgentStart(agentName)
      navigationStore.setView({ kind: 'start' })
    })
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
    chatsStore.updateDraft(chatId, (prev) => (prev?.trim() ? `${prev}\n${text}` : text))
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

  // Autoskill: Zumi Bot's chat (as for makeRepeatable) gets /make-repeatable naming every example chat still here. False:
  // nothing was sent, so the offer stays.
  const makeAutoskill = async (s: AutoskillSuggestion, kind: AutoskillKind): Promise<boolean> => {
    const text = autoskillText(s, kind, latest.current.chats)
    if (text === null) return false
    const cwd = await api.app.lastFolder(ZUMI_BOT_NAME)
    const chatId = await newChat(ZUMI_BOT_NAME, cwd === null ? 'none' : { cwd })
    if (chatId === null) return false
    await sendMessage(chatId, text, emptyDraftFiles, undefined, false, { agent: ZUMI_BOT_NAME, name: MAKE_REPEATABLE })
    return true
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
    chatsStore.clearDraftIf(chatId, sent)
    await sendMessage(target, text, emptyDraftFiles, undefined, false, { agent: ZUMI_BOT_NAME, name: ZUMI_LEARN_COMMAND })
  }

  // Teach by showing: the frames are staged as the message's images, then Zumi Bot's chat (as for makeRepeatable) gets
  // /learn-from-demo as a command pick. A frame that does not stage fails the send, so the step and image numbers agree.
  const teachToZumiBot = async (text: string, frames: TeachFrame[]): Promise<void> => {
    const ready: DraftFiles = { files: [], error: null }
    for (const f of frames) {
      const r = await api.attachments.stageBytes(f.name, new Uint8Array(await f.blob.arrayBuffer()))
      if (!r.ok) {
        for (const d of ready.files)
          if (d.status === 'ready') {
            forgetPreview(d.attachment.id)
            void api.attachments.discard(d.attachment.id).catch(() => undefined)
          }
        throw new Error(r.error)
      }
      // Like the composer: the sent bubble draws before the server files these, so show them from memory.
      rememberPreview(r.attachment, f.blob)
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
    navigationStore.agentDeleted(filePath)
    chatsStore.refreshAgents()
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
    chatsStore.setForkDraft(openedChatId, draft.text, {
      files: draft.attachments.map((a) => ({ key: a.id, name: a.name, status: 'ready' as const, attachment: a })),
      error: null
    })
  }, [openedChatId])

  // A pick lands in its own chat's draft, open or not; the composer takes focus only when that chat is on screen.
  const onPicked = (chatId: string, chip: PickChip): void => {
    const { draft, error } = addPick(chatsStore.getState().draftPicks[chatId] ?? NO_PICKS, chip)
    chatsStore.updatePicks(chatId, () => draft)
    if (error !== null) chatsStore.setSendError(chatId, error)
    const { view: shown } = latest.current
    if (shown.kind === 'chat' && shown.chatId === chatId) sidePanelStore.focusComposer()
  }

  const discardFile = (id: string): void => {
    api.attachments.discard(id).catch(report)
  }

  // Stages each job's file into the draft; a file whose chip was removed (or chat deleted) meanwhile is discarded.
  const stageJobs = (key: string, jobs: { name: string; ref?: RefTarget; run: () => Promise<StageResult> }[]): void => {
    const keyed = jobs.map((j) => ({ ...j, key: crypto.randomUUID() }))
    const { draft, accepted } = addStaging(chatsStore.getState().draftFiles[key] ?? emptyDraftFiles, keyed)
    chatsStore.updateFiles(key, () => draft)
    for (const job of keyed.filter((j) => accepted.includes(j.key))) {
      // A side ask on the new-chat screen can move this upload into its newly opened chat.
      const owner = (): string => {
        const current = chatsStore.getState().draftFiles
        return Object.keys(current).find((k) => current[k].files.some((f) => f.key === job.key)) ?? key
      }
      job.run().then(
        (r) => {
          const target = owner()
          if (r.ok && !chatsStore.getState().draftFiles[target]?.files.some((f) => f.key === job.key)) {
            forgetPreview(r.attachment.id)
            discardFile(r.attachment.id)
          }
          chatsStore.updateFiles(target, (d) => settle(d, job.key, r))
        },
        () =>
          chatsStore.updateFiles(owner(), (d) => settle(d, job.key, { ok: false, name: job.name, error: stageErrors.unreadable(job.name) }))
      )
    }
  }

  // A `#` pick: the chat's or card's snapshot goes in like a picked file; one already in the draft is not added twice.
  const addRef = (key: string, ref: RefTarget, title: string): void => {
    if (hasRef(chatsStore.getState().draftFiles[key] ?? emptyDraftFiles, ref)) return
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
    const file = chatsStore.getState().draftFiles[key]?.files.find((f) => f.key === fileKey)
    if (file?.status === 'ready') {
      forgetPreview(file.attachment.id)
      discardFile(file.attachment.id)
    }
    chatsStore.updateFiles(key, (d) => removeFile(d, fileKey))
  }

  // Visible even while another chat is open; the open chat already shows it inline.
  const openViewChatId = (): string | null => (latest.current.view.kind === 'chat' ? latest.current.view.chatId : null)
  const reportElsewhere = (chatId: string, message: string): void => chatsStore.reportElsewhere(chatId, message, openViewChatId())
  const failChat = (chatId: string, message: string): void => chatsStore.failChat(chatId, message, openViewChatId())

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
    picks: PickChip[] = NO_PICKS,
    boxCleared = false,
    // The side panel's open tab, read at the click; a held message brings its own.
    tab: TabOffer | null = panelShell.takeTab()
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
      ...(picks.length > 0
        ? {
            picks: picks.map((p) => ({
              id: p.id,
              role: p.role,
              label: p.label,
              page: p.page,
              ...(isLocal(p) ? { withheld: true as const } : {})
            }))
          }
        : {}),
      ...(replyTo === undefined ? {} : { replyTo })
    }
    let undoPicks = async (): Promise<void> => undefined
    chatsStore.beginSend(chatId, { asTask, text, item, fromComposer, clearPicks: picks.length > 0, boxCleared })
    const ids = attachments.map((a) => a.id)
    const drop = (list: PendingSend[]) => list.filter((p) => p.item.id !== item.id)
    try {
      const kept = await keepPicks(picks, {
        record: (e) => api.webPick.record(chatId, e),
        discard: (gone) => api.webPick.discard(chatId, gone)
      })
      undoPicks = kept.undo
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
        kept.refs.length > 0 ? kept.refs : undefined,
        tab ?? undefined
      )
      chatsStore.updatePending(chatId, drop)
    } catch (e) {
      const { chats: cs, chatViews: views, drafts: ds } = latest.current
      const items = views[chatId]?.items ?? []
      const sentTo = cs.find((c) => c.id === chatId)
      const where = rejectedSendState(items, item.id, sentTo?.tasks, sentTo?.steering)
      // Only the reply was lost (queued, or stored when the socket dropped mid-turn): nothing to restore or report.
      if (quietRejection(where, isNotConnected(e))) {
        chatsStore.updatePending(chatId, drop)
        return
      }
      // Stored: the message went through and the turn failed after it.
      const stored = where === 'stored'
      if (!stored) void undoPicks()
      const restore = fromComposer && !stored && shouldRestoreDraft(items, startIndex, text, ds[chatId] ?? '')
      if (restore) chatsStore.restoreSendDraft(chatId, { text, replyTo, files, picks })
      if (stored) {
        chatsStore.updatePending(chatId, drop)
        failChat(chatId, failureMessage(errorMessage(e), text, false))
      } else if (asTask) {
        // No bubble to mark: the error says it, quoting the text when it could not go back in the box.
        failChat(chatId, failureMessage(`Message failed to send: ${errorMessage(e)}`, text, restore))
      } else {
        // It never reached the chat: it stays, dimmed, and its warning says why.
        chatsStore.updatePending(chatId, (list) => failSend(list, item.id, errorMessage(e)))
        reportElsewhere(chatId, `Message failed to send: ${errorMessage(e)}`)
      }
    }
  }

  // `/run-workflow <name> <input>` in a chat: the server finds the workflow (the Workflows list's pick, else by the name)
  // and starts it with the input.
  const runWorkflowFromChat = async (chatId: string, text: string, workflowId?: string): Promise<void> => {
    if (startingRuns.current.has(chatId)) return
    startingRuns.current.add(chatId)
    chatsStore.clearSendFeedback(chatId)
    try {
      const run = await api.workflows.runFromChat(chatId, text, workflowId)
      // A new draft typed while the call was in flight belongs to the next send.
      chatsStore.clearDraftIf(chatId, text)
      const name = latest.current.workflows.workflows.find((w) => w.id === run.workflowId)?.name
      chatsStore.setSendNotice(chatId, startedNotice(name, run))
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
    chatsStore.clearSendFeedback(chatId)
    try {
      await api.chats.later(chatId, text, browserZone())
      // A new draft typed while the call was in flight belongs to the next send.
      chatsStore.clearDraftIf(chatId, text)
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
    chatsStore.clearSendFeedback(chatId)
    try {
      await api.autopilot.start(chatId, text)
      chatsStore.clearDraftIf(chatId, text)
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
    if (chatId !== null) chatsStore.clearSendFeedback(chatId)
    try {
      await api.reminders.add({
        text: remindRest(text) ?? '',
        target: chatId ? { kind: 'chat', chatId } : { kind: 'none' },
        via: 'composer',
        timeZone: browserZone()
      })
      // A new draft typed while the call was in flight belongs to the next send.
      if (chatId !== null) chatsStore.clearDraftIf(chatId, text)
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
      const { draftFiles: currentFiles, draftPicks: currentPicks } = chatsStore.getState()
      const files = currentFiles[chatId] ?? emptyDraftFiles
      const picks = currentPicks[chatId] ?? NO_PICKS
      if (!loadUiPref('undoSend')) {
        await sendMessage(chatId, text, files, replies[chatId], true, pick, messageId, how, picks)
        return
      }
      // Undo send: the box empties now and the message waits a few seconds, its Undo pill over the box.
      chatsStore.clearComposer(chatId, picks.length > 0)
      heldSends.hold(chatId, { text, files, replyTo: replies[chatId], pick, messageId, how, picks, tab: panelShell.takeTab() })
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
    chatsStore.clearSendFeedback(chatId)
    try {
      const entry = await api.btw.ask(chatId, route.question, crypto.randomUUID())
      // A new draft typed while the ask was in flight belongs to the next send.
      chatsStore.clearDraftIf(chatId, text)
      const shown = latest.current
      if (shown.view.kind === 'chat' && shown.view.chatId === chatId && shown.settings === null) sidePanelStore.openSide(chatId, entry.id)
    } catch (e) {
      failChat(chatId, errorMessage(e))
    } finally {
      askingSides.current.delete(chatId)
    }
  }

  fireHeld.current = (chatId, held) =>
    void sendMessage(
      chatId,
      held.text,
      held.files,
      held.replyTo,
      true,
      held.pick,
      held.messageId,
      held.how,
      held.picks,
      true,
      held.tab ?? null
    )
  const undoSend = (chatId: string): void => {
    const held = heldSends.undo(chatId)
    if (held === null) return
    chatsStore.undoSend(chatId, { text: held.text, replyTo: held.replyTo, files: held.files, picks: held.picks })
    const { view: shown } = latest.current
    if (shown.kind === 'chat' && shown.chatId === chatId) sidePanelStore.focusComposer()
  }

  // Send on the no-chat-open screen: start the chat it describes, then send the text there. The text is the
  // composer's: a dictation's held send comes before this render's newDraft has its transcript.
  const startChat = async (text: string, pick?: CommandPick): Promise<void> => {
    const draft = { ...newDraft, text }
    const target = newChatTarget(draft, agents)
    const files = chatsStore.getState().draftFiles.new ?? emptyDraftFiles
    const route = routeSend(text)
    // A reminder needs no chat: add it and leave the screen as it is, with the box emptied.
    if (route.kind === 'remind') {
      await scheduleRemind(null, text, () => chatsStore.setNewDraft((prev) => (prev.text === text ? { ...prev, text: '' } : prev)))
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
    chatsStore.consumeNewDraft(route.kind === 'btw' ? { chatId, text } : null)
    if (route.kind === 'btw') await sendFromComposer(chatId, text, pick)
    else await sendMessage(chatId, draft.text, files, undefined, true, pick)
  }

  // Send on the new-chat screen in group mode: create the group, then post the text there (send resolves once posted).
  const startGroup = async (text: string, pick?: CommandPick): Promise<void> => {
    const draft = { ...newDraft, text }
    const target = newGroupTarget(draft, agents)
    const files = chatsStore.getState().draftFiles.new ?? emptyDraftFiles
    const route = routeSend(text)
    if (route.kind === 'remind') {
      await scheduleRemind(null, text, () => chatsStore.setNewDraft((prev) => (prev.text === text ? { ...prev, text: '' } : prev)))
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
    // After async createGroup RPC (DefaultLane), keep chats/chatViews/drafts and view in one render.
    flushSync(() => {
      chatsStore.groupCreated(meta, route.kind === 'btw' ? text : null)
      navigationStore.setView({ kind: 'chat', chatId: meta.id })
    })
    if (route.kind === 'btw') await sendFromComposer(meta.id, text, pick)
    else await sendMessage(meta.id, draft.text, files, undefined, true, pick)
  }

  // The new-chat screen in group mode. No folder is pre-filled: a group with none runs in a scratch folder of its own.
  const newGroup = (): void => {
    // Can run after an async editor save in resolveNavigation; keep view and group newDraft in one render.
    flushSync(() => {
      navigationStore.setView({ kind: 'empty' })
      chatsStore.enterGroupMode()
    })
  }

  // The picked folder's git state: read again whenever the folder changes (and once the socket is back). Errors give null.
  const newCwd = newDraft.cwd
  const online = connection === 'connected'
  useEffect(() => {
    if (newCwd === null || !online) {
      chatsStore.clearNewGit()
      return
    }
    void chatsStore.refreshNewGit(newCwd)
  }, [newCwd, online])
  const toggleNewWorktree = (on: boolean): void => {
    if (newCwd === null) return
    api.app.setWorktreeFolder(newCwd, on).then(() => chatsStore.refreshNewGit(newCwd), report)
  }

  const chooseNewChatFolder = (): void => {
    api.app.pickFolder(newDraft.mode === 'group' ? null : newDraft.agentName).then((cwd) => {
      if (cwd !== null) chatsStore.setNewDraft((prev) => ({ ...prev, cwd }))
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
    chatsStore.dismissSendError(chatId)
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
    chatsStore.dismissSendError(chatId)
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
  // A branch map click: open the node's chat when it is another, then switch that chat's versions down to the node.
  const jumpToBranch = async (shownChatId: string, node: BranchNode): Promise<void> => {
    const { open, path } = jumpOf(node, shownChatId)
    if (open !== null) navigate(() => openChat(open))
    if (path.length > 0) await api.chats.showBranch(node.chatId, path)
  }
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
      }
      // A single chat's fork lists under its agent; only a room has a sidebar spot of its own.
      if (chat.group) placeUnder(chatId, chat)
      // After async fork RPC (DefaultLane), keep drafts/files/chats and opened view in one render.
      flushSync(() => {
        if (draft && !popout) {
          chatsStore.setForkDraft(chat.id, draft.text, {
            files: draft.attachments.map((a) => ({ key: a.id, name: a.name, status: 'ready' as const, attachment: a })),
            error: null
          })
        }
        chatsStore.upsertChat(chat)
        openChat(chat.id)
      })
    } catch (e) {
      failChat(chatId, errorMessage(e))
    }
  }

  const roomCloned = (sourceId: string, meta: ChatMeta): void => {
    // A continued single chat lists under its agent; only a room has a sidebar spot of its own.
    if (meta.group) placeUnder(sourceId, meta)
    // CloneRoomDialog calls onCreated after an async clone RPC (DefaultLane); keep cloneSource, chats and opened view in one render.
    flushSync(() => {
      setCloneSource(null)
      chatsStore.upsertChat(meta)
      navigate(() => openChat(meta.id))
    })
  }

  const setGroupRole = (chatId: string, role: string): void => {
    api.chats.setRole(chatId, role).then(chatsStore.upsertChat, report)
  }

  const reactTo = (chatId: string, itemId: string, emoji: string): void => {
    api.chats.react(chatId, itemId, emoji).then(chatsStore.upsertChat, report)
  }

  const markUnread = (chatId: string, itemId: string): void => {
    api.chats.markUnread(chatId, itemId).then(chatsStore.upsertChat, report)
  }

  const archiveChat = (chatId: string, on: boolean): void => {
    api.chats.archive(chatId, on).then(chatsStore.upsertChat, report)
  }

  const muteChat = (chatId: string, on: boolean): void => {
    api.chats.setMuted(chatId, on).then(chatsStore.upsertChat, report)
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
            sidePanelStore.openSide(id, entryId)
          })
        })
      }

  const renameChat = async (chatId: string, title: string): Promise<void> => {
    const trimmed = title.trim()
    if (trimmed === '') return
    try {
      const meta = await api.chats.rename(chatId, trimmed)
      chatsStore.upsertChat(meta)
    } catch (e) {
      report(e)
    }
  }

  // The server pushes the new title to every tab too; the upsert shows it here without waiting for the push.
  const renameChatWithAi = async (chatId: string): Promise<void> => {
    chatsStore.setNaming(chatId, true)
    try {
      const meta = await api.chats.renameWithAi(chatId)
      if (meta) chatsStore.upsertChat(meta)
    } catch (e) {
      report(e)
    } finally {
      chatsStore.setNaming(chatId, false)
    }
  }

  const deleteChat = async (chatId: string): Promise<void> => {
    try {
      await api.chats.remove(chatId)
    } catch (e) {
      report(e)
      return
    }
    // A message still held for Undo has no chat to go to: its files go with the draft's.
    const held = heldSends.undo(chatId)
    for (const f of [...(held?.files.files ?? []), ...(chatsStore.getState().draftFiles[chatId]?.files ?? [])]) {
      if (f.status === 'ready') discardFile(f.attachment.id)
    }
    // After async remove RPC (DefaultLane), keep chat removal and view reset in one render.
    flushSync(() => {
      chatsStore.deleteChat(chatId)
      navigationStore.chatDeleted(chatId)
    })
  }

  const connectionLabel = connectionBarLabel(connection, everConnected, graceElapsed)
  const openChatMeta = view.kind === 'chat' ? chats.find((c) => c.id === view.chatId) : undefined
  const shortcutEngine = openChatMeta
    ? engineReturnDue(openChatMeta, Date.now())
      ? 'claude'
      : chatEngine(openChatMeta, agents)
    : undefined
  // hiddenAgents: the Voice Assistant's chat (Live Voice's Open chat) opens with its history, though no picker offers it.
  const openChatAgent =
    openChatMeta &&
    (agents.find((a) => a.name === openChatMeta.agentName && a.error === null) ??
      agents.find((a) => a.name === openChatMeta.agentName) ??
      hiddenAgents.find((a) => a.name === openChatMeta.agentName))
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
  // Nor has the browser's side panel one inside it.
  const panelChatId = panelPage ? null : chatPanelId(shownChat)
  const panelShell = usePanelShell(shownChat?.id ?? null, onPicked)
  const [panelSettings, setPanelSettings] = useState(false)
  // A pick goes to a chat or waits on the list: neither shows under the settings.
  useEffect(() => {
    if (panelShell.picking) setPanelSettings(false)
  }, [panelShell.picking])
  const { tab: shellTab, setTabOff } = panelShell
  const panelTab = useMemo(() => (panelPage ? { tab: shellTab, setOff: setTabOff } : null), [shellTab, setTabOff])
  // Chrome's side panel opens on the chat it was left on, once.
  const panelOpened = useRef(!panelPage)
  useEffect(() => {
    if (panelOpened.current || !chatsLoaded || !agentsLoaded) return
    panelOpened.current = true
    const last = lastPanelChat()
    if (last !== null && chats.some((c) => c.id === last)) openChat(last)
  }, [chatsLoaded, agentsLoaded, chats, openChat])
  const shownPanelChat = panelPage ? (shownChat?.id ?? null) : null
  useEffect(() => {
    if (shownPanelChat !== null) rememberPanelChat(shownPanelChat)
  }, [shownPanelChat])
  const newPanelChat = async (agentName: string): Promise<void> => {
    try {
      // The panel has no folder picker: the agent's last folder, else a fresh one.
      const cwd = await api.app.lastFolder(agentName)
      await newChat(agentName, cwd === null ? 'none' : { cwd })
    } catch (e) {
      report(e)
    }
  }
  const [chatGit, reloadChatGit] = useGitStatus(
    !noApp && !panelPage && openChatMeta && chatPanelId(openChatMeta) !== null ? openChatMeta : null
  )
  const conflictsByChat = useConflicts(connection === 'connected' && !noApp)
  const chatFiles = useChatFiles(panelChatId, connection === 'connected')
  const sideQuestions = useSideQuestions(panelChatId, connection === 'connected')
  const storedTodos = useTodos(panelChatId, connection === 'connected')
  // The task board: fetched always, since it feeds the rail badge (the cards that wait on the user) and the Inbox's card
  // questions as well as the page.
  const storedBoard = useBoard(connection === 'connected' && !noApp)
  // Every view reads the lists with the card edits still on their way laid over them, so a change shows at once.
  const cardEdits = useCardEdits(storedBoard.board, storedTodos.items, () => {
    storedBoard.refresh()
    storedTodos.refresh()
  })
  const todos = { ...storedTodos, items: cardEdits.items }
  const board = { ...storedBoard, board: cardEdits.board }
  const whiteboardCount = useWhiteboardCount(panelChatId, connection === 'connected')
  const shownItems = shownChat ? chatViews[shownChat.id]?.items : undefined
  // A search hit's chat is on screen now (its list mounted with the request it had): ask it to scroll to the message.
  useEffect(() => {
    if (!jump || shownChat?.id !== jump.chatId) return
    sidePanelStore.showInChat(jump.chatId, jump.itemId, jump.query)
    navigationStore.setJump(null)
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
  // Whether shells are possible here and on (the side panel's Open Terminal row), and which chats have one running (the sidebar's mark).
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
        if (dispatchShownId !== null) sidePanelStore.openDispatchAt(dispatchShownId, toolId)
      }
    }),
    [dispatch.list, dispatchShownId]
  )
  // The Files panel's Explain sends into the shown chat, which needs its own CLI (codex for a Codex chat).
  const canSend =
    connection === 'connected' &&
    cliMissing(shownChat ? chatEngine(shownChat, agents) : 'claude', claudePath !== null, codexInfo, agyInfo, grokInfo) === null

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
  const coachPendingCount = useMemo(() => coach.entries.filter((e) => e.proposal.status === 'pending').length, [coach.entries])
  const [coachReviewing, setCoachReviewing] = useState(false)
  const [coachReviewStatus, setCoachReviewStatus] = useState<string | null>(null)
  const [coachReviewError, setCoachReviewError] = useState<string | null>(null)
  const coachReload = coach.reload
  useEffect(() => {
    if (inboxPage === null) {
      setCoachReviewStatus(null)
      setCoachReviewError(null)
    } else {
      // Refresh Coach entries and weekDownCount on Inbox open so ratings that just passed the 15-min quiet window appear.
      coachReload()
    }
  }, [inboxPage, coachReload])
  const reviewCoachWeek = useCallback(() => {
    if (coachReviewing) return
    navigationStore.setInboxFilter('coach')
    setCoachReviewing(true)
    setCoachReviewError(null)
    setCoachReviewStatus(null)
    void api.coach
      .reviewWeek()
      .then((res) => {
        coachReload()
        setCoachReviewStatus(reviewWeekSummary(res))
      })
      .catch((err) => {
        setCoachReviewError(err instanceof Error ? err.message : 'Could not review thumbs-down ratings.')
      })
      .finally(() => setCoachReviewing(false))
  }, [coachReviewing, coachReload])
  // Reminders: a fired one waits in the Inbox like a card (the rail counts it); the upcoming ones list under their chip.
  const reminders = useReminders(connection === 'connected' && !noApp)
  const autoskill = useAutoskill(connection === 'connected' && !noApp)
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
    for (const id of waitingChats(approvals, chats)) chatsStore.loadAsked(id)
  }, [waitingLoad, connection]) // approvals and chats only matter through waitingLoad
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
    for (const id of missionRunning.split(',')) chatsStore.ensureItems(id)
  }, [missionRunning, connection])
  const timeLeftOn = useUiPref('timeLeft')
  const turnEtas = useTurnEtas(connection === 'connected' && timeLeftOn)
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
      const tried = chatsStore.olderTriedFor(id, count)
      if (!needsOlder(pendingFromItems(view.items), count, historyComplete(view.start), tried)) continue
      chatsStore.recordOlderTried(id, count, tried + 1)
      chatsStore.loadOlder(id)
    }
  }, [chatViews, approvals, chats, connection, loadingOlder])
  const inboxEntries = useMemo(
    () =>
      waitingEntries({
        chats,
        pendingByChat: approvals,
        itemsOf: (id) => chatViews[id]?.items,
        approvals: workflowApprovals,
        cards: board.board?.open ?? [],
        coach: coach.entries,
        reminders: reminders.list,
        autoskill: autoskill.list
      }),
    [chats, approvals, chatViews, workflowApprovals, board.board, coach.entries, reminders.list, autoskill.list]
  )
  const inboxHolds = useInboxHolds()
  const inboxNewCount = useMemo(
    () =>
      inbox.data !== null && inboxHeld.current !== null && workflows.loaded
        ? messageView(inbox.data, inboxHeld.current, workflows).newCount
        : 0,
    [inbox.data, workflows, inboxPage] // inboxHeld.current only changes with inbox.data or inboxPage
  )
  // The address named a message: once it is lit, `/inbox/<id>` becomes `/inbox` in place, not a new history entry.
  const inboxFocused = (): void => {
    navigationStore.inboxFocused()
    if (settings === null && inboxFromPath(location.pathname)?.messageId != null) {
      history.replaceState(history.state, '', inboxPath(null))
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
  // Only the main window relays: a popout or island page would draw each tag twice.
  useAgentCursors(api, !islandBridge && !popout && !pageMode)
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
    openSettingsFromNotification: (section) => {
      navigationStore.dismissNavAndMission()
      openSettings(section)
    },
    openRunFromNotification: (workflowId, runId) => {
      navigationStore.dismissNavAndMission()
      openWorkflowRun(workflowId, runId)
    },
    // The island and popouts are no notification device: they only say which chat they show.
    presenceOnly: pageMode,
    // Every browser tab shows the waiting count; the island has no tab.
    ...(popoutTitle !== null ? { title: popoutTitle } : {}),
    tabBadge: islandBridge === null
  })

  // A phone share sheet launch (?shared=<id>) opens the new-chat composer with the stashed text and files, never auto-sending.
  useSharedItem(!pageMode, (text, files) => {
    navigationStore.dismissNavAndMission()
    navigationStore.setVoicePage(null)
    navigationStore.openHome()
    if (text !== '') {
      chatsStore.setNewDraft((d) => ({ ...d, mode: 'single', text: mergeSharedDraft(d.text, text) }))
    } else {
      chatsStore.leaveGroupMode()
    }
    if (files.length > 0) addFiles('new', files, 'pick')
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
    sidePanelStore.browserMoved(was, browser.state.open, !pendingBrowserCard)
  }, [browser.state.open])
  const desktopWasOpen = useRef(desktop.state.open)
  useEffect(() => {
    const was = desktopWasOpen.current
    desktopWasOpen.current = desktop.state.open
    sidePanelStore.liveMoved('desktop', was, desktop.state.open, !pendingDesktopCard)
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
  // Also while the panel's list shows, for its count: opening the outline from there then asks for nothing more.
  const outlineChatId = shownSideView === 'menu' || shownSideView === 'outline' ? panelChatId : null
  const outline = useOutline(
    outlineChatId !== null ? shownChat : null,
    shownItems,
    shownChat ? (chatViews[shownChat.id]?.start ?? null) : null,
    connection === 'connected'
  )
  const outlineJump = useRef(0)
  // The panel may be closed by then (a phone), so the chat says it.
  const outlineMissing = (): void => {
    if (shownSideView === 'outline') outlineStore.missing()
    else if (shownChat) chatsStore.setSendError(shownChat.id, OUTLINE_GONE)
  }
  liveBehind.current = liveInPanel
  const closeSideView = (): void => sidePanelStore.close(liveInPanel)
  const shownChatId = panelChatId
  useEffect(() => {
    sidePanelStore.keepTerminalRequest(shownSideView, shownChatId)
  }, [shownSideView, shownChatId])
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
        sidePanelStore.askTerminalRun(chatId, messageId, command)
      },
      open: sidePanelStore.openProcessAt,
      openTerminal: (chatId, id) => {
        sidePanelStore.askTerminalFocus(chatId, id)
      }
    }),
    // sidePanelStore actions are stable module-level functions, as the old setters and refs were.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [processes.list, shownTerminals, runInTerminal]
  )
  const closeFilesIfNarrow = (): void => {
    if (window.matchMedia(NARROW_QUERY).matches) closeSideView()
  }
  // A loaded message is there to jump to; any other is asked about first, so a jump never walks the history for one that is gone.
  const jumpFromOutline = async (chatId: string, itemId: string): Promise<void> => {
    const mine = ++outlineJump.current
    if (latest.current.chatViews[chatId]?.items.some((i) => i.id === itemId)) outlineStore.clearNote()
    else if ((await outlineStore.check(itemId)) !== 'there') return
    if (mine !== outlineJump.current || outlineStore.getState().chatId !== chatId) return
    sidePanelStore.showFromOutline(chatId, itemId)
    closeFilesIfNarrow()
  }
  // The panel icon, by what is on screen (a browser moved into a handoff card leaves the slot empty). Closing the panel
  // ends a browser or desktop it holds, shown or behind a chat view: hidden, it would keep capturing.
  const toggleSidePanel = (): void => {
    if (shownSideView !== null && browserInPanel) browser.close()
    if (shownSideView !== null && desktopInPanel) desktop.close()
    sidePanelStore.toggle(shownSideView)
  }
  const ensureSideBrowser = (agent: string, chatId: string): void => {
    if (!isOpenBrowser(browser.state.open, browser.state.target, agent, chatId)) browser.open({ agent, chatId })
  }
  // The list's Open Browser. The same agent's browser already open here comes back as it is; another starts a view.
  const openSideBrowser = (agent: string, chatId: string): void => {
    ensureSideBrowser(agent, chatId)
    sidePanelStore.setSide('browser')
  }
  // Pick again (a failed UI change in Changes): opens that agent's browser, and turns Pick mode on once its page is ready,
  // since a browser just opened has no page to pick from yet. The next pick replaces the card's target.
  const pickAgain = (agent: string, chatId: string, pickId: string): void => {
    ensureSideBrowser(agent, chatId)
    sidePanelStore.openBrowserForRepick(chatId, pickId)
  }
  // "Open in agent browser" on a chat link: opens that chat's agent browser, then takes control and goes to the address once its page is ready.
  const openUrlInBrowser =
    openChatMeta && openChatMeta.agentName
      ? (url: string): void => {
          ensureSideBrowser(openChatMeta.agentName, openChatMeta.id)
          sidePanelStore.openBrowserForUrl(openChatMeta.id, url)
        }
      : undefined
  useEffect(() => {
    if (pendingUrl === null) return
    const s = browser.state
    // Closed, moved to another chat, failed, or held by someone else: give up rather than loop.
    if (!s.open || s.target?.chatId !== pendingUrl.chatId || s.error || s.status?.control === 'other')
      return sidePanelStore.clearPendingUrl()
    if (s.status?.state !== 'ready') return
    if (!s.control) {
      if (!s.controlPending) void browser.takeControl(true)
      return
    }
    sidePanelStore.clearPendingUrl()
    browser.navigate({ op: 'navigate', url: pendingUrl.url })
  }, [pendingUrl, browser.state])
  useEffect(() => {
    if (repick === null) return
    const s = browser.state
    if (!s.open || s.target?.chatId !== repick.chatId) return sidePanelStore.clearRepick() // closed, or moved to another chat
    if (s.status?.state !== 'ready') return
    sidePanelStore.clearRepick()
    browser.pickMode(true, repick.pickId)
  }, [repick, browser.state])
  // The list's Open Desktop, the same way; Show on desktop always starts the view again with its mark.
  const openSideDesktop = (agent: string, chatId: string, marker?: { x: number; y: number }): void => {
    if (marker || !isOpenDesktop(desktop.state.open, desktop.state.target, agent, chatId)) desktop.open({ agent, chatId }, marker)
    sidePanelStore.setSide('desktop')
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
    sidePanelStore.setLiveAsk(null)
    if (shownChat?.id !== liveAsk.chatId) return // the chat did not show (gone, or its agent is)
    if (liveAsk.kind === 'desktop') openSideDesktop(liveAsk.agent, liveAsk.chatId, liveAsk.point ?? undefined)
    else if (liveAsk.surface === 'desktop') desktop.open(liveAsk.target)
    else browser.open(liveAsk.target)
  }, [liveAsk])
  const openFromInbox = (chatId: string, ask: LiveAsk | null): void =>
    navigate(() => {
      // Flush together when a live view is asked: outside a discrete event (e.g. after async editor save) useSyncExternalStore
      // flushes at SyncLane ahead of openChat's DefaultLane, which would run the liveAsk effect against the old shownChat.
      const apply = (): void => {
        openChat(chatId)
        sidePanelStore.setLiveAsk(ask)
      }
      if (ask !== null) flushSync(apply)
      else apply()
    })
  // A card's Open to-do →: its list on the To-dos page with that card open, as the rail's To-dos opens the page.
  const openTodoFromInbox = (todoId: string): void => navigate(() => navigationStore.openTodoCard(todoId))
  // A Welcome back card line: what it names, through the same guard as the Inbox's links.
  const openWelcomeTarget = (t: WelcomeTarget): void => {
    navigationStore.dismissNavAndMission()
    if (t.kind === 'chat') openFromInbox(t.chatId, null)
    else if (t.kind === 'card') openTodoFromInbox(t.todoId)
    else if (t.kind === 'report') openInboxMessage(t.shiftId)
    else if (t.kind === 'run') openWorkflowRun(t.workflowId, t.runId)
    else openWatchRoutine(t.routineId)
  }
  // The main window opens what the island asked for: its chat, and a live view beside it. The island has none of its own,
  // since a desktop stream or the side panel belong to the main window. Nothing else may be showing over the chat.
  const openFromIsland = (chatId: string, ask: LiveAsk | null): void => {
    if (!latest.current.chats.some((c) => c.id === chatId)) return
    navigate(() => {
      // IPC callbacks run at DefaultLane while useSyncExternalStore flushes at SyncLane; keep view, newDraft and liveAsk in one render.
      const apply = (): void => {
        openChatInAgents(chatId)
        sidePanelStore.setLiveAsk(ask)
      }
      if (ask !== null) flushSync(apply)
      else apply()
    })
  }
  // A popout asks this page to show a path (another chat, Settings, a run): it moves there as an in-app link moves it.
  useEffect(
    () =>
      api.desktop?.onOpenPath?.((path) => {
        const p = pathToOpen(path, location.origin, location.pathname + location.search + location.hash)
        if (p === null) return
        appHistory.push(p)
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

  // The island page. The bridge listeners attach in islandStore on subscribe, ahead of ready() and agents().
  const islandLoaded = islandPicks !== null && agentsLoaded
  // One more slot for the Live Voice orb beside the agents.
  const iconCount = iconAgents.length + (iconAgents.length > 0 ? 1 : 0)
  const popupOpen = popupAgent !== null || islandVoice || islandLiveVoiceOpen
  // The island hid to its dot bar over a maximized app (IslandView decides): the shell then takes clicks only there.
  const [islandBar, setIslandBar] = useState<IslandBarMode | IslandSize | null>(null)
  // The Dynamic Island's ask: the waiting card in the first island agent's oldest waiting chat, reloaded when its count moves.
  const askAgent = islandBridge ? iconAgents.find((a) => islandMarks(chats, a.name, approvals).waiting > 0)?.name ?? null : null
  const askTarget = askAgent === null ? null : chatToOpen(chats, askAgent, approvals, undefined)
  const askChatId = askTarget?.kind === 'chat' ? askTarget.chatId : null
  const askCount = askChatId === null ? 0 : (approvals[askChatId] ?? 0)
  const [islandAsk, setIslandAsk] = useState<IslandAsk | null>(null)
  useEffect(() => {
    if (askAgent === null || askChatId === null || askCount === 0) return setIslandAsk(null)
    let live = true
    api.chats
      .items(askChatId)
      .then((page) => {
        if (live) setIslandAsk({ agent: askAgent, chatId: askChatId, approval: pendingApproval(page.items) })
      })
      .catch(() => {
        if (live) setIslandAsk({ agent: askAgent, chatId: askChatId, approval: null })
      })
    return () => {
      live = false
    }
  }, [askAgent, askChatId, askCount])
  const answerIslandAsk = useCallback((ask: IslandAsk, decision: ApprovalDecision) => {
    if (!ask.approval) return
    setIslandAsk(null) // gone at once; the approvals push brings the next card, if any
    api.chats.answer(ask.chatId, ask.approval.id, decision).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => {
    if (islandBridge && islandLoaded) islandBridge.setShape(iconCount, popupOpen, islandBar)
  }, [islandLoaded, iconCount, popupOpen, islandBar])
  // Shown only once there is something true to draw: the picks, the agents and the chats (for the marks).
  const islandReadySent = useRef(false)
  useEffect(() => {
    if (!islandBridge || islandReadySent.current || !islandLoaded || !chatsLoaded) return
    islandReadySent.current = true
    islandBridge.ready()
  }, [islandLoaded, chatsLoaded])
  // A pick that stopped being an island agent (deleted, broken, unpicked) takes its popup with it.
  useEffect(() => {
    if (islandAgent !== null && islandLoaded && popupAgent === null) islandStore.setAgent(null)
  }, [islandAgent, islandLoaded, popupAgent])
  // Where this popup stands, kept for the icon's next click (a fork's new chat too).
  useEffect(() => {
    if (popupAgent === null) return
    const target = islandTargetOf(view, chats, popupAgent)
    if (target) islandStore.recordLast(popupAgent, target)
  }, [popupAgent, view, chats])
  // The new-chat state names the folder its first message will run in.
  const newState = popupAgent !== null && popupChat === undefined
  useEffect(() => {
    if (!islandBridge || popupAgent === null || !newState || connection !== 'connected') return
    let live = true
    api.app.newChatFolder(popupAgent).then(
      (cwd) => {
        if (live) islandStore.setFolder({ agent: popupAgent, cwd })
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [popupAgent, newState, connection])
  const restoreIslandTarget = useCallback(
    (target: IslandTarget, commit: () => void) => {
      commit()
      if (target.kind === 'chat') openChat(target.chatId)
      else navigationStore.setView({ kind: 'empty' })
    },
    [openChat]
  )
  // Timers, IPC callbacks and Esc/click handlers run outside render/effect; flush store + restored view in one render so
  // the islandLast effect never sees the restored popupAgent with a stale view.
  const restoreIslandTargetSync = useCallback(
    (target: IslandTarget, commit: () => void) => {
      flushSync(() => restoreIslandTarget(target, commit))
    },
    [restoreIslandTarget]
  )
  const wakeBeforeRef = useRef<() => WakeBefore | null>(() => null)
  wakeBeforeRef.current = () => {
    const target = popupAgent === null ? null : islandTargetOf(view, chats, popupAgent)
    return popupAgent !== null && target !== null ? { agent: popupAgent, target } : null
  }
  useLayoutEffect(() => {
    if (!islandBridge) return
    return registerIslandWakeHost({
      getBefore: () => wakeBeforeRef.current(),
      restore: restoreIslandTargetSync
    })
  }, [restoreIslandTargetSync])
  // Unmounting the voice view ends the talk and frees the mic; the shell is told it is over from here, whoever ended it.
  // VoiceTalkView invokes onEnded from useEffect (unavailable, buffered cancel replay, plain no-speech), so no flushSync here.
  const endIslandVoice = useCallback(() => {
    islandStore.endVoice(restoreIslandTarget)
  }, [restoreIslandTarget])
  const closeIslandVoice = useCallback(() => {
    islandStore.endVoice(restoreIslandTargetSync)
  }, [restoreIslandTargetSync])
  // Dismiss any open island popup (agent chat or Live Voice) when clicking outside the island window.
  useEffect(() => {
    if (!islandBridge || !popupOpen || islandVoice) return
    const onBlur = (): void => {
      if (islandLiveVoiceOpen) setIslandLiveVoiceOpen(false)
      if (popupAgent !== null) islandStore.close()
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [popupOpen, islandVoice, islandLiveVoiceOpen, popupAgent])
  // An icon: its popup closes when it is the open one, else opens at the chat or new-chat state chatToOpen picks.
  const clickIslandIcon = (name: string): void => {
    if (popupAgent === name) {
      islandStore.clickIcon(name, popupAgent)
      return
    }
    const target = chatToOpen(chats, name, approvals, islandLast[name])
    // Keep store (islandAgent) and App view (openChat/setView) in one render so islandLast never records a stale target.
    flushSync(() => {
      islandStore.clickIcon(name, popupAgent)
      if (target.kind === 'chat') openChat(target.chatId)
      else navigationStore.setView({ kind: 'empty' })
    })
  }
  // The first message of the popup's new-chat state: an ordinary chat in the agent's last folder, then the send of startChat.
  const startIslandChat = async (agentName: string, text: string, pick?: CommandPick): Promise<void> => {
    const key = `island-new:${agentName}`
    const files = chatsStore.getState().draftFiles[key] ?? emptyDraftFiles
    const route = routeSend(text)
    if (route.kind === 'remind') {
      await scheduleRemind(null, text, () => chatsStore.clearDraftIf(key, text, true))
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
    chatsStore.consumeIslandDraft(key, route.kind === 'btw' ? { chatId, text } : null)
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
        chatsStore.setSendError(chatId, errorMessage(e))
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
        chatsStore.setSendError(chatId, errorMessage(e))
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
  // A card's link clicked outside the board (a chat's message, a card ask) opens the card over the page, which stays put;
  // the board's own links keep moving its drawer. Leaving the page closes it.
  const [cardDialog, setCardDialog] = useState<string | null>(null)
  useEffect(() => setCardDialog(null), [view, settings, todosPage, inboxPage, mode, archive])
  const todoCardEnv = useMemo<TodoCardEnv>(
    () => ({
      agents: boardAgents.agents,
      nightAgents: boardAgents.nightAgents,
      chats,
      approvals,
      board: board.board,
      edits: cardEdits.edits,
      reminders: reminders.list,
      openChat: (chatId, itemId) => (itemId ? openItem(chatId, itemId) : navigate(() => openChat(chatId)))
    }),
    [boardAgents.agents, boardAgents.nightAgents, chats, approvals, board.board, cardEdits.edits, reminders.list, openChat, openItem]
  )
  // What the `#` list offers: the sidebar's chats (it drops archived ones and the open one itself) and every card on the board.
  const refSource = useMemo(
    () => ({ chats: listedChats(chats, agents), cards: board.board ? [...board.board.open, ...board.board.done] : [] }),
    [chats, agents, board.board]
  )
  const railActive: RailEntry =
    settings !== null ? 'settings' : inboxPage !== null ? 'inbox' : todosPage !== null ? 'todos' : archive ? 'archived' : mode

  // What opens a panel or a dialog the browser's side panel does not have: said, never a click that does nothing.
  const notHere = (): void => setError(NOT_IN_PANEL)
  const notInPanel: Partial<ComponentProps<typeof ChatView>> = {
    onOpenTodos: notHere,
    onOpenWhiteboard: notHere,
    onExportReply: notHere,
    onXrayReply: notHere,
    onRevertReply: notHere,
    onOpenProcesses: notHere,
    onToggleSide: notHere,
    onToggleConflicts: notHere,
    onToggleChanges: notHere,
    onOpenSide: notHere,
    onTeleport: notHere,
    onCloneRoom: notHere,
    onMakeRepeatable: notHere
  }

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
      turnEtas,
      state: chatViews[id] ?? emptyChatView,
      loadingOlder: loadingOlder[id] ?? false,
      onLoadOlder: (until) => chatsStore.loadOlder(id, until),
      pending: unqueued(unconfirmed(chatViews[id]?.items ?? [], pendingSends[id] ?? []), chat.tasks),
      draft: drafts[id] ?? '',
      sendError: sendErrors[id] ?? null,
      sendNotice: sendNotices[id] ?? null,
      onOpenSendNotice: () => {
        const notice = sendNotices[id]
        if (notice) openWorkflowRun(notice.workflowId, notice.runId)
      },
      onDismissSendNotice: () => chatsStore.dismissSendNotice(id),
      workflows: workflows.workflows,
      toolsOpen: toolsOpen[id] ?? false,
      claudeFound: claudePath !== null,
      codexInfo,
      agyInfo,
      grokInfo,
      offline: connection !== 'connected',
      onDraftChange: (text) => chatsStore.setDraft(id, text),
      onToolsOpenChange: (open) => chatsStore.setToolsOpen(id, open),
      onViewMemory: fromNav(openAgentMemory),
      onOpenTodos: (itemId) => sidePanelStore.openTodosAt(id, itemId),
      onOpenWhiteboard: () => sidePanelStore.setSide('whiteboard'),
      onOpenCard: (taskId) => (popout ? openOutsidePopout(todosPath(taskId)) : openTodoCard(taskId)),
      onSend: (text, pick, workflowId, how) => void sendFromComposer(id, text, pick, undefined, workflowId, how),
      heldUntil: heldUntil[id] ?? null,
      onUndoSend: () => undoSend(id),
      onContinue: () => void sendMessage(id, CONTINUE_TEXT, emptyDraftFiles, undefined, false),
      refs: refSource,
      onAddRef: (ref, title) => addRef(id, ref, title),
      files: draftFiles[id] ?? emptyDraftFiles,
      onAddFiles: (files, origin) => addFiles(id, files, origin),
      onPickFiles: () => pickFiles(id),
      onRemoveFile: (fileKey) => removeDraftFile(id, fileKey),
      picks: draftPicks[id] ?? NO_PICKS,
      onPickRole: (pickId: string, role: PickRole) => chatsStore.updatePicks(id, (d) => setRole(d, pickId, role)),
      onRemovePick: (pickId: string) => chatsStore.updatePicks(id, (d) => removePick(d, pickId)),
      onLocalPick: (pickId: string, patch: { picture?: boolean; text?: boolean }) =>
        chatsStore.updatePicks(id, (d) => changeLocal(d, pickId, patch)),
      onStop: () => stopChat(id),
      onPause: () => pauseChat(id),
      onResume: () => resumeChat(id),
      // The side panel's list is of the open chat only; elsewhere (the To-dos page) the line has no count.
      runningAgents: shownChat?.id === id ? (dispatch.list ?? []).filter((s) => s.status === 'running').length : 0,
      onDismissError: () => chatsStore.dismissSendError(id),
      onAnswerApproval: (requestId, reply, member) => answerApproval(id, requestId, reply, member),
      onAnswerPeerReply: (itemId, a) => answerPeerReply(id, itemId, a),
      onSetRole: (role) => setGroupRole(id, role),
      replyTo: replies[id] ?? null,
      onReplyChange: (itemId) => chatsStore.setReply(id, itemId),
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
      onXrayReply: (itemId) => sidePanelStore.openXrayAt(id, itemId),
      chatFiles: shownChat?.id === id ? chatFiles.list : null,
      onRevertReply: (itemId) => setRevertTarget({ chat, fromItemId: itemId }),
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
      onOpenProcesses: () => sidePanelStore.setSide('processes'),
      git: chat.id === openChatMeta?.id ? chatGit : null,
      conflicts: conflictsByChat[chat.id] ?? NO_CONFLICTS,
      conflictsOpen: shownSideView === 'conflicts' && shownChat?.id === chat.id,
      onToggleConflicts: () => sidePanelStore.toggleConflicts(shownSideView, liveInPanel),
      changesOpen: shownSideView === 'changes' && shownChat?.id === chat.id,
      onToggleChanges: () => sidePanelStore.toggleChanges(shownSideView, liveInPanel),
      sides: sideQuestions.list,
      onOpenSide: (sideId) => sidePanelStore.openSide(id, sideId),
      teleportStep: teleporting[id],
      onTeleport: (mode) => setTeleportTarget({ chatId: id, mode }),
      onCloneRoom: () => {
        setCloneSource(chat)
      },
      onMakeRepeatable: (pick) => void makeRepeatable(chat, pick),
      // Into this chat, as if typed but not from the box: the draft stays. Checked again: a reply may have started since.
      onTurnIntoApp: () => {
        const now = latest.current.chats.find((c) => c.id === id)
        if (now && canTurnIntoApp(now)) void sendMessage(id, TURN_INTO_APP_PROMPT, emptyDraftFiles, undefined, false)
      },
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
      ...(outlineChatId === id ? { onReading: outline.onReading } : {}),
      ...(shownChat?.id === id ? { onShowMissing: outlineMissing } : {}),
      focusRequest: composerFocus,
      ...(panelPage ? notInPanel : {})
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
      const missing = cliMissing(engineOfAgent(summary), claudePath !== null, codexInfo, agyInfo, grokInfo)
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
            onDraftChange={(text) => chatsStore.setDraft(key, text)}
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
      <AgentBrowserContext.Provider value={panelPage ? null : browser}>
        <AgentDesktopContext.Provider value={islandDesktop}>
          <DesktopShowContext.Provider value={show}>
            <AppLinkContext.Provider value={openLink}>
              <IslandView
                bridge={bridge}
                layout={islandLayout}
                icons={icons}
                openName={popupAgent}
                onIcon={clickIslandIcon}
                onBarMode={setIslandBar}
                ask={islandAsk}
                onAnswer={answerIslandAsk}
                shapeIcons={iconCount}
                popup={popup}
                error={error}
                onDismissError={() => setError(null)}
                onNewChat={() => navigationStore.setView({ kind: 'empty' })}
                onPickChat={openChat}
                onClose={islandStore.close}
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
                      wake={islandWake ? islandStore.subscribeWake : undefined}
                      onWakeStarted={islandStore.markWakeStarted}
                      onEnded={endIslandVoice}
                      onOpenChat={(id, agent) => {
                        // The request's chat opens in this popup; the shell keeps the window while the popup is up (no agent
                        // needs to be on the strip), and drops it when the popup closes.
                        if (agent === null) {
                          islandStore.openVoiceChat(null)
                          return bridge.openMain({ chatId: id, live: null })
                        }
                        // useVoiceTalk calls onOpenChat from socket pushes / promises (DefaultLane) while the store flushes at
                        // SyncLane; flush together so islandLast never records the old view under the new agent.
                        flushSync(() => {
                          islandStore.openVoiceChat(agent)
                          openChat(id)
                        })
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
                  if (islandVoice) closeIslandVoice()
                  setIslandLiveVoiceOpen(false)
                }}
                liveVoiceOrb={{
                  phase: liveVoice.muted && liveVoice.running ? 'muted' : liveVoice.phase,
                  running: liveVoice.running,
                  open: islandLiveVoiceOpen,
                  onClick: () => {
                    if (islandVoice) closeIslandVoice()
                    if (popupAgent) islandStore.close()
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
    <AgentBrowserContext.Provider value={panelPage ? null : browser}>
      <AgentDesktopContext.Provider value={panelPage ? null : desktop}>
        <DesktopShowContext.Provider value={showOnDesktop}>
          <MainContexts
            todoCardEnv={todoCardEnv}
            openInAgentBrowser={openUrlInBrowser}
            openCard={todosPage === null ? setCardDialog : null}
            toggleSidebar={canCollapse ? toggleSidebar : null}
          >
            <div className={popout ? 'shell popout' : sidebarCollapsed ? 'shell nav-collapsed' : 'shell'}>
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
                  onAccountOpen={openAccountMenu}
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
                  onPalette={() => navigationStore.setPalette(true)}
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
                  onSection={fromNav((section) => navigate(() => navigationStore.setSettings({ section, usageChat: null })))}
                  vps={vps}
                  onItem={fromNav((item: SettingsItem) =>
                    navigate(() => {
                      navigationStore.setSettings({ section: item.section, usageChat: null })
                      jumpToSetting(item)
                    })
                  )}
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
                  layout={routineLayout}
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
                  layout={workflowLayout}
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
                  onOpen={fromNav((id: string) => navigationStore.setAppsRouteId(id))}
                  onOpenSourceChat={fromNav((chatId: string) => openMiniAppSourceChat(chatId))}
                  onAppUpdated={() => miniApps.reload()}
                  onResetState={(id: string) => {
                    setMiniAppReloads((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
                  }}
                  onDeleted={(id: string) => {
                    if (appsRouteId === id) navigationStore.setAppsRouteId(null)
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
                  onTeleport={fromNav((chat: ChatMeta, mode: TeleportMode) => setTeleportTarget({ chatId: chat.id, mode }))}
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
                <SnowLayer />
                {panelPage ? (
                  <PanelHeader
                    chat={shownChat}
                    agents={agents}
                    shell={panelShell}
                    settings={panelSettings}
                    onSettings={() => setPanelSettings(true)}
                    onBack={() => {
                      if (panelSettings) return setPanelSettings(false)
                      rememberPanelChat(null)
                      navigationStore.setView({ kind: 'empty' })
                    }}
                  />
                ) : popout ? (
                  <PopoutHeader
                    chat={openChatMeta ?? null}
                    agents={agents}
                    sideOpen={shownSideView !== null}
                    onToggleSide={toggleSidePanel}
                    processMark={shownChat ? processMark(processCounts[shownChat.id] ?? 0) : null}
                    onOpenProcesses={() => sidePanelStore.setSide('processes')}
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
                    onOpenNav={() => navigationStore.setNavOpen(true)}
                    toggleRef={navToggle}
                    onTalk={talkShown ? openVoice : undefined}
                    action={
                      narrowScreen && shownChat !== null && panelChatId !== null && todosPage === null ? (
                        <>
                          <ProcessMark
                            mark={processMark(processCounts[shownChat.id] ?? 0)}
                            onOpen={() => sidePanelStore.setSide('processes')}
                          />
                          <SidePanelToggle open={shownSideView !== null} onToggle={toggleSidePanel} />
                        </>
                      ) : undefined
                    }
                  />
                )}
                {connectionLabel && <ConnectionBar label={connectionLabel} />}
                {appError && (
                  <div className="error-strip" role="alert">
                    <span>{appError.text}</span>
                    {canRetryHub(appError) && <HubRetry onView={(v) => setAppError(errorAfterHub(appError, v, true))} />}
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
                    {!popout && sidebarCollapsed && canCollapse && (
                      <div className="sidebar-show-bar">
                        <SidebarToggle hidden />
                        <HistoryButtons />
                      </div>
                    )}
                    {routeChat !== null ? null : panelPage && panelSettings ? (
                      <PanelSettings />
                    ) : popout ? (
                      shownChat ? (
                        <DispatchLinkContext.Provider value={dispatchLink}>
                          <RunLinkContext.Provider value={runLink}>
                            <PanelTabContext.Provider value={panelTab}>
                              <ChatView key={shownChat.id} {...chatViewProps(shownChat, openChatAgent ?? null)} popout />
                            </PanelTabContext.Provider>
                          </RunLinkContext.Provider>
                        </DispatchLinkContext.Provider>
                      ) : panelPage ? (
                        <PanelHome
                          chats={chats}
                          agents={agents}
                          loaded={chatsLoaded && agentsLoaded}
                          waitingOn={(id) => (approvals[id] ?? 0) > 0}
                          shell={panelShell}
                          onOpen={openChat}
                          onNew={(name) => void newPanelChat(name)}
                        />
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
                        onClearUsageChat={() => navigationStore.setSettings({ section: 'usage', usageChat: null })}
                        onOpenWrapped={() => setWrappedOpen(true)}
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
                        onFilter={navigationStore.setInboxFilter}
                        {...(inboxOpenFilter ? { openFilter: inboxOpenFilter } : {})}
                        waitingCount={inboxWaitingCount}
                        coachCount={coachPendingCount}
                        weekDownCount={coach.weekDownCount}
                        onReviewWeek={reviewCoachWeek}
                        reviewingWeek={coachReviewing}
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
                            coachOnly={inboxFilter === 'coach'}
                            weekDownCount={coach.weekDownCount}
                            reviewingWeek={coachReviewing}
                            reviewStatus={coachReviewStatus}
                            reviewError={coachReviewError}
                            onReviewWeek={reviewCoachWeek}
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
                            onMakeAutoskill={makeAutoskill}
                            onAutoskillReload={autoskill.reload}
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
                        edits={cardEdits.edits}
                        agents={boardAgents.agents}
                        nightAgents={boardAgents.nightAgents}
                        hubNote={boardAgents.hubNote}
                        hubAway={boardAgents.hubAway}
                        chats={chats}
                        approvals={approvals}
                        openId={todosPage.taskId}
                        onOpen={(taskId) => navigationStore.setTodosPage({ taskId })}
                        onRefresh={board.refresh}
                        now={now}
                        view={todosView}
                        onView={navigationStore.setTodosView}
                        filter={todosFilter}
                        onFilter={navigationStore.setTodosFilter}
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
                          onDeleted={() => navigationStore.setRoutineView(null)}
                          onDuplicated={routineDuplicated}
                          onClose={() => navigationStore.setRoutineView(null)}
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
                        onAskFix={(app: PinnedMiniApp, message: string) => {
                          if (app.chatId) openMiniAppSourceChat(app.chatId, message)
                        }}
                        onAppUpdated={() => miniApps.reload()}
                        onDeleted={(id) => {
                          if (appsRouteId === id) navigationStore.setAppsRouteId(null)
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
                        onDeleted={() => navigationStore.setView({ kind: 'empty' })}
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
                        grokInfo={grokInfo}
                        offline={connection !== 'connected'}
                        onDraftChange={chatsStore.setNewDraft}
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
                      onOpenFiles={() => sidePanelStore.setSide('files')}
                      onOpenLines={() => sidePanelStore.openLines(shownChat.id, '')}
                      gitChanged={chatGit !== null && !chatGit.removed && shownChat.id === openChatMeta?.id ? chatGit.changed : null}
                      onOpenChanges={() => sidePanelStore.setSide('changes')}
                      onOpenSides={() => sidePanelStore.openSides()}
                      onOpenTodos={() => sidePanelStore.openTodos()}
                      dispatchBadge={dispatchBadge(dispatch.list ?? [])}
                      onOpenDispatch={() => sidePanelStore.openDispatch()}
                      processesBadge={processesBadge(processes.list ?? [])}
                      onOpenProcesses={() => sidePanelStore.setSide('processes')}
                      onOpenBranches={() => sidePanelStore.setSide('branches')}
                      outlineCount={outline.rows?.length ?? null}
                      onOpenOutline={() => sidePanelStore.setSide('outline')}
                      whiteboardCount={whiteboardCount}
                      onOpenWhiteboard={() => sidePanelStore.setSide('whiteboard')}
                      terminalRunning={terminalButtonShown(terminalAvailability, shownChat) ? (terminalCounts[shownChat.id] ?? 0) : null}
                      onOpenTerminal={() => sidePanelStore.openTerminal(shownChat.id)}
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
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                      onShowInChat={(id) => {
                        sidePanelStore.showInChat(shownChat.id, id)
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
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'lines' && shownChat ? (
                    <LineagePanel
                      onQuote={(block) => {
                        chatsStore.updateDraft(shownChat.id, (prev) => withFileQuote(prev ?? '', block))
                        sidePanelStore.focusComposer()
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
                      key={shownChat.id}
                      chatId={shownChat.id}
                      running={shownChat.inFlight}
                      agents={agents}
                      focus={linesFocus}
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                      onShow={(o) => {
                        openChatInAgents(o.chatId, { chatId: o.chatId, itemId: o.itemId })
                        closeFilesIfNarrow()
                      }}
                      canAsk={(o) => o.writable === true}
                      onAsk={(o, block) => {
                        openChatInAgents(o.chatId)
                        chatsStore.updateDraft(o.chatId, (prev) => withFileQuote(prev ?? '', o.room ? `@${o.agent}\n${block}` : block))
                        sidePanelStore.focusComposer()
                        closeFilesIfNarrow()
                      }}
                    />
                  ) : shownSideView === 'xray' && shownChat && xrayFocus?.chatId === shownChat.id ? (
                    <XrayPanel
                      chatId={shownChat.id}
                      itemId={xrayFocus.itemId}
                      focusRequest={xrayFocus.n}
                      connected={connection === 'connected'}
                      onBack={() => sidePanelStore.setSide('menu')}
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
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'conflicts' && shownChat ? (
                    <ConflictsPanel
                      key={shownChat.id}
                      chat={shownChat}
                      conflicts={conflictsByChat[shownChat.id] ?? NO_CONFLICTS}
                      allChats={chats}
                      agents={agents}
                      offline={connection !== 'connected'}
                      onOpenChat={(target) => navigate(() => openChat(target))}
                      onOpenFile={(path) =>
                        sidePanelStore.openChangesAt(shownChat.id, path, shownChat.worktree?.base ? 'base' : 'uncommitted')
                      }
                      onPauseChat={(targetId) => pauseChat(targetId)}
                      onAskRebase={(targetId, text) => void sendMessage(targetId, text, emptyDraftFiles, undefined, false)}
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'outline' && shownChat ? (
                    <OutlinePanel
                      key={shownChat.id}
                      outline={outline}
                      onJump={(id) => void jumpFromOutline(shownChat.id, id)}
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'branches' && shownChat ? (
                    <BranchMapPanel
                      key={shownChat.id}
                      chat={shownChat}
                      refreshKey={`${chats.length}:${shownItems?.length ?? 0}:${shownItems?.at(-1)?.id ?? ''}`}
                      connected={connection === 'connected'}
                      onJump={(node) => jumpToBranch(shownChat.id, node)}
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'whiteboard' && shownChat ? (
                    <WhiteboardPanel
                      key={shownChat.id}
                      chat={shownChat}
                      connected={connection === 'connected'}
                      running={shownChat.inFlight}
                      onSend={
                        canSend && !isArchived(shownChat) && !shownChat.asked
                          ? (text) => {
                              void sendMessage(shownChat.id, text, emptyDraftFiles, undefined, false)
                              closeFilesIfNarrow()
                            }
                          : null
                      }
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                    />
                  ) : shownSideView === 'terminal' && shownChat ? (
                    <TerminalPanel
                      key={shownChat.id}
                      chat={shownChat}
                      connected={connection === 'connected'}
                      requested={terminalFor === shownChat.id}
                      ask={terminalAsk?.chatId === shownChat.id ? terminalAsk : null}
                      onAskTaken={sidePanelStore.takeTerminalAsk}
                      onBack={() => sidePanelStore.setSide('menu')}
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
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                      onShowInChat={(itemId) => {
                        sidePanelStore.showInChat(shownChat.id, itemId)
                        closeFilesIfNarrow()
                      }}
                      onOpenCard={openCardFromPanel}
                    />
                  ) : shownSideView === 'files' && shownChat ? (
                    <FilesPanel
                      key={shownChat.id}
                      chat={shownChat}
                      list={chatFiles.list}
                      failed={chatFiles.failed}
                      onRetry={chatFiles.retry}
                      agents={agents}
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                      onShow={(itemId) => {
                        sidePanelStore.showInChat(shownChat.id, itemId)
                        closeFilesIfNarrow() // the sheet covers the chat
                      }}
                      onQuote={(block) => {
                        chatsStore.updateDraft(shownChat.id, (prev) => withFileQuote(prev ?? '', block))
                        sidePanelStore.focusComposer()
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
                      {...(shownChat.asked
                        ? {}
                        : {
                            onRevertSelected: (paths) => setRevertTarget({ chat: shownChat, fromItemId: '*', initialPaths: paths })
                          })}
                    />
                  ) : shownSideView === 'changes' && shownChat ? (
                    <GitChangesPanel
                      key={shownChat.id}
                      chat={shownChat}
                      focus={changesFocus?.chatId === shownChat.id ? changesFocus : null}
                      onBack={() => sidePanelStore.setSide('menu')}
                      onClose={closeSideView}
                      onLoaded={reloadChatGit}
                      onPickAgain={(card) => pickAgain(card.agent, shownChat.id, card.pickId)}
                      onQuote={(block) => {
                        chatsStore.updateDraft(shownChat.id, (prev) => withFileQuote(prev ?? '', block))
                        sidePanelStore.focusComposer()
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
                    <BrowserPanel onBack={shownChat ? () => sidePanelStore.setSide('menu') : undefined} />
                  ) : shownSideView === 'desktop' ? (
                    <DesktopPanel onBack={shownChat ? () => sidePanelStore.setSide('menu') : undefined} approvalPending={desktopApproval} />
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
                    onList={() => navigationStore.setNavOpen(true)}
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
              {teleportChat && teleportTarget && (
                <TeleportDialog
                  key={`${teleportTarget.chatId}:${teleportTarget.mode}`}
                  chat={teleportChat}
                  mode={teleportTarget.mode}
                  onClose={() => setTeleportTarget(null)}
                  onOpenPeers={() => {
                    setTeleportTarget(null)
                    openSettings('peers')
                  }}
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
                    chatsStore.refreshAgents()
                    setOpenAfterImport(after.open)
                  }}
                />
              )}
              {wrappedOpen && <WrappedView onClose={() => setWrappedOpen(false)} />}
              {exportTarget && (
                <ExportDialog
                  key={`${exportTarget.chat.id}:${exportTarget.item ?? ''}`}
                  chat={exportTarget.chat}
                  item={exportTarget.item}
                  onClose={() => setExportTarget(null)}
                />
              )}
              {revertTarget && (
                <RevertDialog
                  key={`${revertTarget.chat.id}:${revertTarget.fromItemId}`}
                  chat={revertTarget.chat}
                  fromItemId={revertTarget.fromItemId}
                  {...(revertTarget.initialPaths !== undefined ? { initialPaths: revertTarget.initialPaths } : {})}
                  onClose={() => setRevertTarget(null)}
                  onReverted={(result) => {
                    setRevertTarget(null)
                    setRevertToast(revertToastText(result))
                    chatFiles.retry()
                  }}
                />
              )}
              {revertToast !== null && (
                <div className="revert-toast" role="status" data-testid="revert-toast">
                  <span>{revertToast}</span>
                  <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setRevertToast(null)}>
                    ✕
                  </button>
                </div>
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
              {welcomeDigest !== null && !pageMode && (
                <WelcomeBackCard
                  digest={welcomeDigest}
                  onOpen={openWelcomeTarget}
                  onDismiss={() => void api.welcome.dismiss().catch(() => {})}
                />
              )}
              {cardEdits.failures.length > 0 && (
                <CardEditToast failure={cardEdits.failures[0]} onOpen={openCardFromPanel} onDismiss={cardEdits.dismiss} />
              )}
              {todosPage === null && (
                <CardDialog taskId={cardDialog} board={board.board} onRefresh={board.refresh} onClose={() => setCardDialog(null)} />
              )}
              {shortcutSheet && (
                <ShortcutSheet
                  agent={openChatMeta && !isGroup(openChatMeta) ? openChatMeta.agentName : null}
                  folder={openChatMeta?.cwd ?? null}
                  runOn={shortcutEngine && isSwitchEngine(shortcutEngine) ? shortcutEngine : undefined}
                  commands={openChatMeta && !isGroup(openChatMeta) ? (openChatAgent?.commands ?? []) : []}
                  onClose={() => navigationStore.setShortcutSheet(false)}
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
                    navigationStore.setPalette(false)
                    openMessage(hit, query)
                  }}
                  onClose={() => navigationStore.setPalette(false)}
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
                      navigationStore.setVoicePage(null)
                      openChatFromNotification(id)
                    }}
                    onClose={() => navigationStore.setVoicePage(null)}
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
