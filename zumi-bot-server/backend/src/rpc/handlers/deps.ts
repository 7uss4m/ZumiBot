import type { ChannelService } from '../../core/channels/channelService'
import type { ChannelStore } from '../../core/channels/channelStore'
import type { UiPrefs } from '@zumibot/shared/uiPrefs'
import type { ChannelPlatform } from '@zumibot/shared/channels'
import type { CoachActions } from '../../core/coach/coachActions'
import type { EmbedAdmin } from '../../core/embeds/embedAdmin'
import type { EmbedService } from '../../core/embeds/embedService'
import type { HumanMode } from '../../core/embeds/humanMode'
import type { RatingService } from '../../core/ratings/ratingService'
import type { WhiteboardService } from '../../wiring/whiteboard'
import type { ReminderService } from '../../core/reminders/reminderService'
import type { AutopilotService } from '../../core/autopilot/autopilotService'
import type { InviteService } from '../../core/invites/inviteService'
import type { ShareService } from '../../core/share/shareService'
import type { AuditLog } from '../../core/audit/auditLog'
import type { PackService } from '../../core/packs/packService'
import type { AgentStore } from '../../core/agents/agentStore'
import type { AttachmentStore } from '../../core/attachments/attachmentStore'
import type { SideQuestions } from '../../core/btw/sideQuestions'
import type { GitChangesService } from '../../core/git/changes'
import type { DiffTours } from '../../core/tour/tourService'
import type { ConflictRadar } from '../../core/git/conflictRadar'
import type { WorktreeService } from '../../core/git/worktrees'
import type { ChatService } from '../../core/chat/chatService'
import type { CommandResolver } from '../../core/chat/commandResolver'
import type { GroupService } from '../../core/chat/groupService'
import type { CouncilService } from '../../core/chat/councilService'
import type { ReadMarks } from '../../core/chat/readMarks'
import type { CatchUps } from '../../core/chat/catchUpService'
import type { WelcomeBack } from '../../core/welcome/welcomeBack'
import type { CommitMessages } from '../../core/git/commitMessages'
import type { GitStaging } from '../../core/git/staging'
import type { Rewrites } from '../../core/chat/rewriteService'
import type { TurnTimes } from '../../core/usage/turnTimes'
import type { TurnCosts } from '../../core/usage/turnCosts'
import type { LimitResumes } from '../../core/chat/limitResumes'
import type { LaterSends } from '../../core/chat/laterSends'
import type { TaskQueue } from '../../core/chat/taskQueue'
import type { RoomSummaries } from '../../core/chat/roomSummary'
import type { ChatTitles } from '../../core/chat/chatTitleService'
import type { SnapshotStore } from '../../core/files/snapshotStore'
import type { BrowserShots } from '../../core/browser/browserShots'
import type { ChatTmp } from '../../core/chat/chatTmp'
import type { RestoreResult } from '../../core/files/restoreFile'
import type { RevertPreview, RevertResult } from '@zumibot/shared/fileRevert'
import type { AgyInfo, CodexInfo, Engine, EngineCaps, GrokInfo, OllamaInfo } from '@zumibot/shared/engine'
import type { ChatStore } from '../../core/store/chatStore'
import type { SettingsStore } from '../../core/store/settingsStore'
import type { MemoryStore } from '../../core/memory/memoryStore'
import type { MemoryTurns } from '../../core/memory/memoryTurns'
import type { ProofService } from '../../core/proof/proofService'
import type { TodoService } from '../../core/todos/todoService'
import type { TaskCards } from '../../core/todos/taskCards'
import type { Routed } from '../../core/todos/commentAsks'
import type { RouteInput } from '../../core/todos/commentRouting'
import type { AttemptSets } from '../../core/attempts/attemptSets'
import type { PullRequests } from '../../core/github/pullRequests'
import type { PrWatcher } from '../../core/github/prWatcher'
import type { DispatchService } from '../../core/dispatch/dispatchService'
import type { LineageService } from '../../core/lineage/lineageService'
import type { XrayService } from '../../core/xray/xrayService'
import type { ProcessService } from '../../core/processes/processService'
import type { CheckLoop } from '../../core/checks/checkLoop'
import type { GoalLoop } from '../../core/goals/goalLoop'
import type { TerminalService } from '../../core/terminals/terminalService'
import type { SearchIndex } from '../../core/search/searchIndex'
import type { ApprovalStore } from '../../core/store/approvalStore'
import type { LaunchTrust } from '../../core/acp/launchTrust'
import type { AguiLookup } from '../../core/agui/aguiEndpoint'
import type { AguiTestResult } from '@zumibot/shared/agui'
import type { AcpTestResult } from '@zumibot/shared/acp'
import type { ListSections } from '../../core/store/listSections'
import type { SidebarStore } from '../../core/store/sidebarStore'
import type { RoutineRunner } from '../../core/routines/routineRunner'
import type { RoutineEditing } from '../../core/routines/routineEditing'
import type { HistoryStore } from '../../core/history/historyStore'
import type { RoutineDef, WorkflowDef } from '@zumibot/shared/definitionHistory'
import type { WorkflowEditing } from '../../core/workflows/workflowEditing'
import type { RoutineStore } from '../../core/routines/routineStore'
import type { WorkflowRunner } from '../../core/workflows/workflowRunner'
import type { WorkflowStore } from '../../core/workflows/workflowStore'
import type { WorkflowMessages } from '../../core/workflows/workflowMessages'
import type { RecordingStore } from '../../core/browser/recordingStore'
import type { ItemsFeed } from '../itemsFeed'
import type { JevStore } from '../../core/jev/jevStore'
import type { LocalServer } from '../../core/local/localServer'
import type { LocalStore } from '../../core/local/localStore'
import type { UsageService } from '../../core/usage/usageService'
import type { WrappedService } from '../../core/wrapped/wrappedService'
import type { createBrowserApplication } from '../../core/browser/browserApplication'
import type { DesktopApplication } from '../../core/desktop/desktopApplication'
import type { PickService } from '../../core/picks/pickService'
import type { WorkflowTrigger } from '@zumibot/shared/workflows'
import type { SidebarLayout } from '@zumibot/shared/sidebarLayout'
import type { HubAssignee, HubState, HubModule } from '@zumibot/shared/hub'
import type { ChatPush, ChatWorktree, ClaudeAccount, ClaudeProfile, GhState, ServerMode } from '@zumibot/shared/types'
import type { VoiceCheck, VoiceStatus } from '@zumibot/shared/voice'
import type { LiveVoiceService } from '../../core/liveVoice/liveVoiceService'
import type { VoiceStore } from '../../core/voice/voiceStore'
import type { JevCheck } from '@zumibot/shared/jev'
import type { ExtensionsService } from '../../core/extensions/extensionsService'
import type { ConnectorsService } from '../../core/connectors/connectorsService'
import type { VaultStore } from '../../core/vault/vaultStore'
import type { VaultApprovals } from '../../core/vault/vaultApprovals'
import type { ScreenRequests } from '../../core/screen/screenRequests'
import type { TabRequests } from '../../core/webtab/tabRequests'
import type { InputRequests } from '../../core/terminalInput/inputRequests'
import type { UpdateService } from '../../core/update/updateService'
import type { RestoreService } from '../../core/backup/restoreService'
import type { Diagnostics } from '../../core/diagnostics/diagnostics'
import type { SpendCaps } from '../../core/caps/spendCaps'
import type { NightShift } from '../../core/nightShift/nightShift'
import type { IsolationService } from '../../core/isolation/isolationService'
import type { WebPickStore } from '../../core/webpick/webPickStore'
import type { PeerStore } from '../../core/peers/peerStore'
import type { PeerClient } from '../../core/peers/peerClient'
import type { TeleportService } from '../../core/teleport/teleportService'
import type { PeersView } from '@zumibot/shared/peers'
import type { PeerReplies } from '../../core/peers/peerReplies'
import type { MiniAppBridge } from '../../core/miniapps/miniAppBridge'
import type { MiniAppRefreshService } from '../../core/miniapps/miniAppRefresh'
import type { MiniAppShareService } from '../../core/miniapps/miniAppShareService'
import type { MiniAppStore } from '../../core/miniapps/miniAppStore'
import type { RememberingAdmin } from '../../wiring/remembering'

/** The board's work services, handed to `app.ts` once built: Night Shift drives them (they close over handler internals, so they stay built here). */
export interface BoardWork {
  taskCards: TaskCards
  attemptSets: AttemptSets
  /** Where a new chat of an agent runs for a folder, as a card's chat is placed (the hub worker starts cards with it). */
  place(agent: string, dir: string): Promise<{ cwd: string; worktree?: ChatWorktree }>
}

export interface HandlerDeps {
  /** Called once by `createHandlers`, right after the TaskCards and AttemptSets exist. */
  boardWork?(w: BoardWork): void
  /** Freezes the picked elements a message sends (`chats:send`'s eighth argument); the Changes panel's cards, Re-shoot and Pick again. */
  picks: Pick<PickService, 'forSend' | 'release' | 'list' | 'reshoot' | 'replace'>
  side: Pick<SideQuestions, 'ask' | 'follow' | 'list' | 'stop' | 'again' | 'stopChat' | 'renameAgent'>
  browsers?: Pick<Awaited<ReturnType<typeof createBrowserApplication>>, 'status' | 'clear' | 'renameAgent' | 'removeAgents'>
  desktops?: Pick<DesktopApplication, 'status' | 'clear' | 'renameAgent' | 'removeAgents'>
  agents: AgentStore
  chats: ChatStore
  settings: SettingsStore
  sidebar: SidebarStore
  /** The Routines and Workflows columns' sections; tells every tab itself. */
  listSections: Pick<ListSections, 'get' | 'save' | 'copied'>
  approvals: ApprovalStore
  /**
   * The ACP launches confirmed on this machine (`protocol-launch.json`): Agent Studio's Save is the only place a launch is
   * confirmed. Absent (tests that do not look at it): nothing is confirmed, so no ACP agent runs.
   */
  launchTrust?: Pick<LaunchTrust, 'confirm' | 'rename' | 'remove' | 'confirmed'>
  /** Agent Studio's Test of an ACP agent's saved, confirmed launch (`core/acp/acpTest.ts`). Absent: refused with a fixed sentence. */
  acpTest?(agent: string): Promise<AcpTestResult>
  /** Agent Studio's Test of a remote agent's saved, confirmed endpoint (`core/agui/aguiTest.ts`). Absent: refused with a fixed sentence. */
  aguiTest?(agent: string): Promise<AguiTestResult>
  /**
   * What agents:save checks a remote agent's endpoint with, as a run does: the dev hook (devEnv) and, in tests, the name lookup.
   * Absent: no local address is allowed, and names resolve through DNS.
   */
  aguiEndpoint?: { allowLocal: boolean; lookup?: AguiLookup }
  routineStore: RoutineStore
  runner: RoutineRunner
  scheduler: { rearm(): Promise<void> }
  /** `<origin>/hooks/<id>`; read at call time, since local mode learns its origin after listening. */
  hookUrl(id: string): string
  /** Tells every tab the routines or their runs changed. */
  routinesChanged(): void
  /** The save and remove shared with Zumi Bot; built from the deps above when absent (tests). */
  routineEditing?: RoutineEditing
  /** Saved versions of routines and workflows; absent in tests that do not look at history (none listed). */
  routineHistory?: HistoryStore<RoutineDef>
  workflowHistory?: HistoryStore<WorkflowDef>
  workflowStore: WorkflowStore
  workflowRunner: Pick<
    WorkflowRunner,
    'run' | 'stopRun' | 'stopAllOf' | 'retry' | 'approve' | 'testStep' | 'problems' | 'taskDropped' | 'chatRemoved'
  >
  /** Spend caps; absent in tests that do not look at them (no caps, and their RPCs refuse). */
  spendCaps?: Pick<SpendCaps, 'status' | 'allowMore' | 'continueWorkflow'>
  nightShift?: Pick<
    NightShift,
    'view' | 'save' | 'startNow' | 'stopShift' | 'allowMore' | 'retry' | 'kept' | 'reports' | 'setArchived' | 'remove' | 'restore'
  >
  workflowScheduler: { rearm(): Promise<void> }
  /** Tells every tab the workflows or their runs changed (`workflows:changed`, summaries only). */
  workflowsChanged(): void
  /** The save and remove shared with Zumi Bot; built from the deps above when absent (tests). */
  workflowEditing?: WorkflowEditing
  /** The Inbox's Messages (a Notify step's text), kept in `workflow-messages.json`. */
  inbox: Pick<WorkflowMessages, 'list' | 'setArchived' | 'remove' | 'restore' | 'markSeen'>
  /** Tells every tab the Inbox changed (`inbox:changed`, an empty payload: the tab refetches). */
  inboxChanged(): void
  /** Browser recordings (`browser-recordings.json`); they follow an agent's rename and delete. */
  recordings: Pick<RecordingStore, 'list' | 'get' | 'update' | 'remove' | 'renameAgent' | 'removeAgents'>
  /** Tells every tab the recordings changed (`recordings:changed`, an empty payload: the tab refetches). */
  recordingsChanged(): void
  /** The Agent Coach's suggestions; `renameAgent` moves an agent's proposals and switch entry with the agent. */
  coach: Pick<CoachActions, 'list' | 'apply' | 'applyMany' | 'dismiss' | 'dismissMany' | 'undo'> & {
    renameAgent(from: string, to: string): Promise<void>
    reviewWeek(): Promise<import('@zumibot/shared/coach').CoachReviewResult>
    weekDownCount(): Promise<number>
  }
  /** Autoskill's offers (docs/architecture/autoskill.md). */
  autoskill: Pick<import('../../core/autoskill/autoskillService').AutoskillService, 'list' | 'accept' | 'dismiss'>
  /** Tells every tab the suggestions changed (`coach:changed`, an empty payload: the tab refetches). */
  coachChanged(): void
  /** Reply ratings (docs/architecture/ratings.md); `renameAgent` moves an agent's ratings with it. */
  ratings: Pick<RatingService, 'list' | 'set'> & { renameAgent(from: string, to: string): Promise<void> }
  /** The user's twin (docs/architecture/twin.md): Settings › Twin. */
  twin: Pick<import('../../core/twin/twinService').TwinService, 'status' | 'setSettings' | 'entries' | 'review' | 'learnFromHistory'>
  /** Whiteboard mode (docs/architecture/whiteboard.md): per-chat boards stored under `<dataDir>/whiteboards/`. */
  whiteboard: Pick<WhiteboardService, 'get' | 'save' | 'apply'>
  /** Website embeds (docs/architecture/website-embed.md): Settings › Website. */
  embeds: Pick<EmbedAdmin, 'list' | 'save' | 'remove' | 'rotateKey' | 'status'>
  /** The owner's jump-in to a website chat: Hand back (`chats:send` on one goes to `ownerSend` in the guard, rpc/embedGuard.ts). */
  human: Pick<HumanMode, 'handBack'>
  /** Stop, archive and delete of a website chat leave no queued visitor message to start a turn on it. */
  embedQueue: Pick<EmbedService, 'dropQueued'>
  /** `/remind` (docs/architecture/reminders.md); `closeTarget` is the chat-delete hook. */
  reminders: Pick<ReminderService, 'list' | 'add' | 'edit' | 'snooze' | 'done' | 'cancel' | 'closeTarget'>
  /** Remembered threads (`wiring/remembering.ts`): per-machine settings, weekly spend, held count and threads. */
  remembering?: RememberingAdmin
  /** Autopilot (docs/architecture/autopilot.md). */
  autopilot: Pick<AutopilotService, 'list' | 'start' | 'answerSpec' | 'answerPlan' | 'control' | 'dismissReport' | 'readSpec' | 'saveSpec'>
  /** Share links (docs/architecture/chat-export.md). */
  shares: Pick<ShareService, 'create' | 'list' | 'revoke'>
  /** Scoped invites (docs/architecture/invites.md); the wiring's copy tells every tab (`invites:changed`) after each change. */
  invites: Pick<InviteService, 'create' | 'list' | 'revoke'>
  /** The server's public origin, for an invite's link: the configured one, never read from a request. */
  inviteOrigin(): string
  /** Tells every tab an agent's remembered rules changed. */
  approvalsChanged(agent: string): void
  memory: { store: MemoryStore; turns: MemoryTurns; autoMemoryOff(): Promise<boolean> }
  /** Tells every tab an agent's memory changed. */
  memoryChanged(agent: string): void
  /** On a hub: whether `name@label` is an agent a paired server offered (TaskCards.peerAgent); absent: no such agents. */
  peerAgent?(assignee: string): Promise<{ label: string } | { error: string } | null>
  /** Agents of other servers a card here may go to (docs/architecture/hub.md); absent: none. */
  hubAssignees?(): Promise<HubAssignee[]>
  /** Clips of finished cards (proof-reel.md). Absent (tests that do not look at it): the methods refuse. */
  proof?: Pick<ProofService, 'setRecord' | 'record' | 'canRecord' | 'sendBack' | 'host'>
  /** The to-do list; the service itself tells every tab (`todos:changed`) after each change. */
  todos: Pick<
    TodoService,
    | 'list'
    | 'board'
    | 'userAdd'
    | 'userCreate'
    | 'userCheck'
    | 'userRemove'
    | 'userRestore'
    | 'userEdit'
    | 'card'
    | 'cardUrl'
    | 'userAssign'
    | 'userStatus'
    | 'userOutbox'
    | 'userStartTask'
    | 'userAnswer'
    | 'userReopen'
    | 'userMarkShift'
    | 'userSetNightAttempts'
    | 'userSetFolder'
    | 'userSetPriority'
    | 'userSetParent'
    | 'userDropTask'
    | 'userStartAttempts'
    | 'userKeepAttempt'
    | 'userDropAttempts'
    | 'userComment'
    | 'commentRouted'
    | 'userEditComment'
    | 'userDeleteComment'
    | 'agentReply'
    | 'commentStep'
  > &
    Partial<Pick<TodoService, 'setAgentCards'>>
  /** The chats' dispatched agents; the service tells every tab (`dispatch:changed`) about once a second while a turn runs. */
  dispatch: Pick<DispatchService, 'list' | 'get'>
  /** Recorded-edit attribution, resolved on request. */
  lineage?: Pick<LineageService, 'files' | 'file'>
  /** Turn X-ray: a reply's timeline, read from the items, dispatch file, audit log, usage records and session logs. */
  xray?: Pick<XrayService, 'get'>
  /** Mission Control's cost of each chat+agent's current or last turn; the service tells every tab (`chats:turnCost`) itself. */
  turnCosts: Pick<TurnCosts, 'list'>
  /** The time-left hint of each running turn; the service tells every tab (`chats:turnEta`) itself. */
  turnTimes: Pick<TurnTimes, 'list' | 'renameAgent'>
  /** Background processes; the service tells every tab (`processes:changed`, `processes:output`) itself. */
  processes?: Pick<ProcessService, 'list' | 'read' | 'stop' | 'restart' | 'forget' | 'counts' | 'endChat' | 'removeChat' | 'run'>
  /** A single chat's check command, run after each turn (chat-check.md). */
  checks?: Pick<CheckLoop, 'set'>
  /** `/reach-goal`'s loop (reach-goal.md): the chip's Stop and Dismiss. */
  goals?: Pick<GoalLoop, 'stop'>
  /** Terminals: the connection-aware calls are built in wiring/terminals.ts; here only the list and the end on archive. */
  terminals?: Pick<TerminalService, 'availability' | 'list' | 'endChat'>
  /** The full-text index over every chat's messages, kept up to date by the store's items and removal listeners. */
  search: Pick<SearchIndex, 'search'>
  /** Tells every tab the sidebar layout changed. */
  sidebarChanged(layout: SidebarLayout): void
  suggestedRepliesChanged(on: boolean): void
  /** Tells every page the look-and-feel switches as they are now. */
  uiPrefsChanged(prefs: Partial<UiPrefs>): void
  /** Rename with AI (Haiku, chatTitle.ts); pushes the new meta itself. Absent: the method is refused. */
  chatTitles?: Pick<ChatTitles, 'rename'>
  chatService: ChatService
  groupService: GroupService
  // A running council round follows an agent rename like a running room does.
  councilService: Pick<CouncilService, 'renameAgent'>
  tasks: TaskQueue
  summaries: Pick<RoomSummaries, 'summarize' | 'cancel'>
  /** Turns a leading /command into the agent's saved prompt; the routine runner has its own `forRoutine` call. */
  commands: Pick<CommandResolver, 'forSend' | 'forRerun'>
  /** Sends a chat push to every tab (the same path ChatService pushes through). */
  push(p: ChatPush): void
  reads: Pick<ReadMarks, 'markUnread'>
  /** The Welcome back card (`core/welcome/welcomeBack.ts`). */
  welcome: Pick<WelcomeBack, 'get' | 'active' | 'dismiss'>
  /** The one-line summary at a long unread part's New line (`catchUpService.ts`). */
  catchUps: Pick<CatchUps, 'get'>
  /** The composer's Rewrite: Haiku's clearer version of a draft (`rewriteService.ts`). */
  rewrites: Pick<Rewrites, 'rewrite'>
  /** Chats the usage limit stopped, waiting to continue at the reset. */
  limits: Pick<LimitResumes, 'dontContinue' | 'continueNow'>
  /** `/later` messages waiting on their chats (agent-commands.md, /later). */
  later: Pick<LaterSends, 'add' | 'cancel' | 'sendNow'>
  /** After a chat is deleted: drops its held notifications and clears the ones on screen. */
  chatRemoved?(chatId: string): void
  attachments: AttachmentStore
  snapshots: Pick<SnapshotStore, 'copy' | 'removeChat'>
  /** "Restore to before this change" in the Files panel (`core/files/restoreFile.ts`). */
  restoreFile(chatId: string, path: string, fromId: string, toId: string): Promise<RestoreResult>
  /** Preview of reverting every file changed from a reply (`core/files/revertFiles.ts`). */
  previewRevert(chatId: string, fromItemId: string): Promise<RevertPreview>
  /** Reverts the selected files in the chat's plan from a reply (`core/files/revertFiles.ts`). */
  revertFiles(chatId: string, fromItemId: string, paths: string[]): Promise<RevertResult>
  browserShots: Pick<BrowserShots, 'removeChat'>
  tmp: Pick<ChatTmp, 'remove'>
  feed: ItemsFeed
  claude: {
    status(): Promise<string | null>
    setPath(path: string): Promise<string | null>
  }
  // What Codex reports here (found, models). Absent: reported as not found.
  codexInfo?(): Promise<CodexInfo>
  agyInfo?(): Promise<AgyInfo>
  ollamaInfo?(): Promise<OllamaInfo>
  grokInfo?(): Promise<GrokInfo>
  liveVoice?: Pick<
    LiveVoiceService,
    | 'status'
    | 'start'
    | 'stop'
    | 'setMuted'
    | 'setVoiceMuted'
    | 'setMode'
    | 'setAgent'
    | 'newChat'
    | 'getSettings'
    | 'saveSettings'
    | 'getBrain'
    | 'saveBrain'
    | 'checkRuntime'
    | 'installLocal'
    | 'startOllama'
    | 'stopOllama'
    | 'unloadOllamaModel'
    | 'pullOllamaModel'
  >
  /** Which of the agents a card comment names it is addressed to, with a line for each (Haiku). Absent: all are asked. */
  routeComment?(input: RouteInput): Promise<Routed | null>
  // What each engine can do (default engineCaps); a test turns a flag off through it.
  caps?(engine: Engine): EngineCaps
  account(): Promise<ClaudeAccount>
  claudeProfiles?(): Promise<ClaudeProfile[]>
  switchClaudeProfile?(id: string): Promise<{ restarted: boolean }>
  usage: Pick<UsageService, 'query'>
  /** ZumiBot Wrapped's recap (wrapped.md); absent in tests that do not look at it (wrapped:get refuses). */
  wrapped?: Pick<WrappedService, 'get'>
  /** Git worktrees for chats and rooms (`core/git/worktrees.ts`); absent in tests that do not look at them (no chat isolates, no git chip). */
  worktrees?: Pick<WorktreeService, 'topOf' | 'create' | 'status' | 'release' | 'headOf'>
  /** The gh CLI and the pull requests opened from a chat's worktree branch (see review-loop.md); absent without git. */
  github?: {
    state(): Promise<GhState>
    prs: Pick<PullRequests, 'draftPr' | 'createPr' | 'refreshPr' | 'sendCheck'>
    watcher: Pick<PrWatcher, 'watch' | 'stop'>
  }
  /** The Changes panel's list and diffs (`core/git/changes.ts`); absent in tests that do not look at them. */
  gitChanges?: Pick<GitChangesService, 'list' | 'diff'>
  /** The Changes panel's stage, discard and commit (`core/git/staging.ts`), and Haiku's commit message; absent as gitChanges is. */
  gitStaging?: Pick<GitStaging, 'stage' | 'unstage' | 'discard' | 'commit'>
  commitMessages?: Pick<CommitMessages, 'write'>
  /** Guided tours of a chat's diff (`core/tour/tourService.ts`). */
  tours: Pick<DiffTours, 'get' | 'start' | 'cancel' | 'forget'>
  /** Cross-worktree conflict radar (`core/git/conflictRadar.ts`); absent in tests that do not look at it. */
  conflictRadar?: Pick<ConflictRadar, 'get' | 'chatChanged'>
  // A fixed folder for built-in agents (their chats never ask for one), or null.
  builtInCwd(agentName: string): string | null
  home: string
  mode: ServerMode
  // ZUMIBOT_TEST_PICK_FOLDER (read through devEnv): the folder browser is skipped and this one is used.
  testPickFolder: string | null
  local: { store: Pick<LocalStore, 'status' | 'save'>; check: LocalServer['check'] }
  jev: {
    store: Pick<JevStore, 'status' | 'setKey' | 'setSwitches'>
    check(): Promise<JevCheck>
    // null while Jev or its switch is off
    suggestAgent(text: string, agents: readonly { name: string; description: string }[]): Promise<string | null>
  }
  voice: {
    store: Pick<VoiceStore, 'status' | 'set' | 'renameAgent'>
    check(): Promise<VoiceCheck>
  }
  voiceChanged(s: VoiceStatus): void
  /** The encrypted vault; the store tells every tab itself (`vault:changed`, wired in app.ts). */
  vault: Pick<VaultStore, 'status' | 'keyFile' | 'list' | 'get' | 'save' | 'delete' | 'removeApproval' | 'reset' | 'renameAgent'>
  /** Self-update; the service tells every tab itself (`update:changed`, wired in app.ts). */
  update: Pick<UpdateService, 'seen' | 'check' | 'install' | 'rollBack' | 'busy'>
  /** Settings › Backup's restore steps (the download and upload pieces are HTTP routes). */
  restore: Pick<RestoreService, 'start' | 'inspect' | 'restore' | 'cancel'>
  /** Settings › Diagnostics (`core/diagnostics/`). */
  diagnostics: Diagnostics
  // Channels (Telegram): absent in tests that build handlers without them.
  channels?: { services: Record<ChannelPlatform, ChannelService>; store: Pick<ChannelStore, 'renameAgent'> }
  /** A held reply to a peer server's agent, answered from its chat card or the Inbox. */
  peerReplies: Pick<PeerReplies, 'answer'>
  /** The names exposed to paired servers follow an agent rename. Absent in tests that do not look at peers. */
  peers?: Pick<PeerStore, 'renameAgent'>
  /**
   * Settings › Peers (`peers:*`). `origin`: the public address a pair code carries (empty in Local mode, which is no owner).
   * `changed` tells every tab the new view; it never carries a pair code. Absent: the methods refuse with a fixed sentence.
   */
  peerAdmin?: {
    store: Pick<PeerStore, 'view' | 'invite' | 'outbound' | 'updateInbound' | 'updateOutbound' | 'removeInbound' | 'removeOutbound'>
    client: Pick<PeerClient, 'pair' | 'agents'>
    origin(): string
    changed(view: PeersView): void
    /** The hub this server uses (docs/architecture/hub.md); absent: `peers:setHub` refuses. */
    hub?: {
      store: Pick<PeerStore, 'hub' | 'setHub'>
      check(peerId?: string): Promise<HubState>
      /** The user's Retry: asks the hub again, and reloads everything from it when it answers. */
      retry?(): Promise<void>
      status(): { state: HubState; you: string | null }
      /** What the hub said it serves at the last check (absent: only the board). */
      served?(): readonly HubModule[]
    }
    /** An inbound peer's label changed: its agents' names on the board move with it. */
    inboundRenamed?(from: string, to: string): Promise<void>
  }
  /** Settings › Chrome extension (`webpick:*`). `origin`: the address a pair code carries. Absent: the methods refuse. */
  webPick?: { store: Pick<WebPickStore, 'view' | 'code' | 'remove'>; origin(): string }
  /** Moving a chat to a paired server and back. Absent: the methods refuse with a fixed sentence. */
  teleport?: Pick<TeleportService, 'options' | 'check' | 'move' | 'bringBack' | 'cancel' | 'unlock'>
  /** A card's first-use approval, answered from its chat card. */
  vaultApprovals: Pick<VaultApprovals, 'answer'>
  /** A screen look's Deny or Stop, answered from its chat card (the frame itself goes up over HTTP). Absent in tests that build handlers without it. */
  screenRequests?: Pick<ScreenRequests, 'answer'>
  tabRequests?: Pick<TabRequests, 'answer'>
  inputRequests?: Pick<InputRequests, 'answer'>
  /** Check mailbox: one IMAP sign-in with the trigger's Vault login (`checkMailbox`); absent in tests that do not look at it. */
  checkMail?(trigger: Extract<WorkflowTrigger, { kind: 'email' }>): Promise<{ messages: number } | { error: string }>
  /** What agents load and the user's Claude Code config; the service tells every tab itself (`extensions:changed`, wired in app.ts). */
  extensions: Pick<
    ExtensionsService,
    | 'loadout'
    | 'server'
    | 'saveServer'
    | 'removeServer'
    | 'setPlugin'
    | 'skill'
    | 'saveSkill'
    | 'removeSkill'
    | 'setSkill'
    | 'saveHook'
    | 'removeHook'
    | 'engineCommands'
    | 'forget'
  >
  /** The claude.ai connector switches; the service tells every tab itself (`connectors:changed`, wired in app.ts). */
  connectors: Pick<ConnectorsService, 'list' | 'setAgent' | 'setRemember'>
  /** The audit log, read-only here apart from its cap; absent in tests that don't need it. */
  audit?: Pick<AuditLog, 'list' | 'get' | 'getFacets' | 'status' | 'verify' | 'setCap' | 'approvedCommands'>
  /** Agent packs (export and import; the upload itself is an HTTP route); absent in tests that don't need them. */
  packs?: Pick<PackService, 'exportPlan' | 'exportPreview' | 'choicesFor' | 'install' | 'discard'>
  // Agent isolation: only these UI calls change it; no agent tool or bridge reaches them.
  isolation?: Pick<IsolationService, 'get' | 'set' | 'rename' | 'status'>
  /** Pinned Live Mini-Apps (`core/miniapps/`). Absent in tests that do not exercise `miniapps:*`. */
  miniAppStore?: Pick<
    MiniAppStore,
    'list' | 'get' | 'pin' | 'update' | 'remove' | 'renameAgent' | 'getState' | 'setState' | 'getData' | 'setData' | 'setError'
  >
  /** Bridge actions (`readFile`, `sendPrompt`, `runWorkflow`, `ask`, `confirmAsk`) for Live Mini-Apps. */
  miniAppBridge?: Pick<MiniAppBridge, 'readFile' | 'sendPrompt' | 'runWorkflow' | 'ask' | 'confirmAsk'>
  /** Quiet refresh schedule management and delete cleanup for pinned Mini-Apps. */
  miniAppRefresh?: Pick<MiniAppRefreshService, 'setRefresh' | 'refreshNow' | 'cleanupForRemovedApp'> &
    Partial<Pick<MiniAppRefreshService, 'reconcileList'>>
  /** Live share links for Mini-Apps (review, create, revoke, resume). */
  miniAppShare?: Pick<MiniAppShareService, 'reviewShare' | 'share' | 'list' | 'revoke' | 'resumeShare' | 'resumeData' | 'revokeApp'>
  /** Tells every tab the pinned Mini-Apps list changed (`miniapps:changed`). */
  miniAppsChanged?(): void
  /** Tells every tab a pinned Mini-App's data feed changed or was cleared (`miniapps:dataChanged`). */
  miniAppDataChanged?(payload: { id: string; updatedAt: number | null }): void
}

export type Handlers = Record<string, (...args: unknown[]) => Promise<unknown>>

/** What an area file returns: plain functions that may throw synchronously; `createHandlers` wraps each to reject instead. */
export type AreaHandlers = Record<string, (...args: any[]) => unknown>
