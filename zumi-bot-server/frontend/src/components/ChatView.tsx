import type { TurnEta } from '@zumibot/shared/turnEta'
import { AutopilotCard } from './AutopilotCard'
import { AutopilotPlanCard } from './AutopilotPlanCard'
import { AutopilotRunCard } from './AutopilotRunCard'
import { showsRun } from '../state/autopilotRun'
import { showsPlan } from '../state/autopilotPlan'
import { useAutopilotRuns } from '../net/useAutopilotRuns'
import { runOfChat } from '../state/autopilot'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ApprovalReply } from '../state/approvals'
import type { ChatViewState } from '../state/chatView'
import type { PickChip, PickRole } from '@zumibot/shared/picks'
import type { Reminder } from '@zumibot/shared/reminders'
import type { ChatRating, Rating } from '@zumibot/shared/ratings'
import type { RoutinesSnapshot } from '@zumibot/shared/routines'
import type { DraftFiles } from '../state/draftFiles'
import { isSending, type PendingSend } from '../state/pendingSends'
import { replyOptionsOf } from '../state/replyOptions'
import { useSuggestedRepliesOn } from '../useSuggestedReplies'
import { sentTexts } from '../state/promptHistory'
import {
  GROUP_LABEL,
  GROUP_PLACEHOLDER,
  findAgent,
  memberAgents,
  membersLabel,
  missingAgent,
  threadItems,
  workingMembers
} from '../state/groupChat'
import { findReplied, withQuote } from '../state/reply'
import { chatTitle, folderName } from '../state/sidebarTree'
import { loadSet, saveSet } from '../state/storedSet'
import { isCouncil } from '@zumibot/shared/council'
import { engineReturnDue, foundTargets } from '@zumibot/shared/engineSwitch'
import {
  chatEngine,
  engineCaps,
  isSwitchEngine,
  type AgyInfo,
  type CodexInfo,
  type GrokInfo,
  type OllamaInfo,
  type SwitchEngine
} from '@zumibot/shared/engine'
import { COUNCIL_CHIP_TEXT } from '../state/councilRound'
import { isChatMode, isEffort, type ChatMode, type Effort } from '@zumibot/shared/chatRun'
import { pauseControl } from '../state/pause'
import { TRAYS_KEY, tasksHeld, type TrayName } from '../state/tasks'
import { takesSteers, type SendHow } from '../state/sendKeys'
import { visibleTasks } from '../state/runBlocks'
import { newLineItem, sinceOnChange, sinceOnOpen } from '../state/unread'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import type { CommandPick } from '@zumibot/shared/commands'
import type { SideQuestion } from '@zumibot/shared/btw'
import { ISLAND_BTW_NOTICE, ISLAND_RUN_WORKFLOW_NOTICE } from '../state/island'
import { offersRunWorkflow, type SendNotice } from '../state/sendNotices'
import { routeSend } from '../state/sideQuestions'
import { askableAgents } from '../state/agentAsk'
import { displayName } from '@zumibot/shared/frontmatter'
import { ISLAND_LEARN, learnIssue, NO_CHAT_LEARN } from '@zumibot/shared/learn'
import { NO_CHAT_REMEMBER, rememberIssue } from '@zumibot/shared/remember'
import { GOAL_ROOM } from '@zumibot/shared/reachGoal'
import type { RefTarget } from '@zumibot/shared/refs'
import type { TodoItem } from '@zumibot/shared/todos'
import type { AgentSummary, ChatConflict, ChatMeta, GitStatus, GroupInfo } from '@zumibot/shared/types'
import type { ChatFileList } from '@zumibot/shared/files'
import { BotIcon } from './BotIcon'
import { Caret } from './Caret'
import { EngineInfo } from './EngineInfo'
import { RemoteChip } from './RemoteChip'
import { OFFLINE_REASON } from './ConnectionBar'
import { AskedBar } from './AskedBar'
import { TeleportBar, TeleportChip, TeleportOffer } from './TeleportBar'
import { isLocked } from '@zumibot/shared/teleport'
import { teleportMode, type Progresses, type TeleportMode } from '../state/teleport'
import { ConflictChip } from './ConflictChip'
import { GitChip } from './GitChip'
import { WebsiteBar } from './WebsiteBar'
import { PrChip } from './PullRequest'
import { privateControls } from '../state/localModels'
import { worktreeArchiveLine } from '../state/gitStatus'
import { isWebsiteChat } from '../state/embeds'
import { WorkflowChatBar } from './WorkflowChatBar'
import type { AskEnv } from './AskCard'
import { Composer } from './Composer'
import { CostChip } from './CostChip'
import { WatchChip } from './WatchChip'
import type { WorkflowsSnapshot } from '@zumibot/shared/workflows'
import { CheckChip } from './CheckChip'
import { GoalChip } from './GoalChip'
import { chatModelSource, modelPicker } from '../state/commandModel'
import { effortPicker, modePicker } from '../state/runPickers'
import { RUN_SETTINGS_LABEL, runSettingsChanged } from '../state/newChat'
import { ColdNotice } from './ColdNotice'
import { ContextMeter } from './ContextMeter'
import { DropZone } from './DropZone'
import { FolderIcon } from './FolderIcon'
import { MemberStack } from './MemberStack'
import { MemberList } from './MembersMenu'
import { MenuIcon } from './MenuIcon'
import { MessageList } from './MessageList'
import { ModelPicker } from './ModelPicker'
import { ChoicePicker } from './ChoicePicker'
import { RunPicker } from './RunPicker'
import { RoleChip } from './RoleMenu'
import { SharedChip } from './SharedChip'
import { ProcessMark, SidePanelToggle } from './SidePanelMenu'
import { useNarrow } from '../media'
import { useFitRow } from '../useFitRow'
import { useEngineCommands } from '../net/useEngineCommands'
import { coldNoticeShown } from '../state/contextMeter'
import { chatCaps, cliMissing, missingFeaturesTitle, roomMissingFeaturesTitle } from '../state/agentEngine'
import { TasksTray } from './TasksTray'
import { UndoSendPill } from './UndoSendPill'
import { LaterTray } from './LaterTray'
import { ReplyOptions } from './ReplyOptions'
import { PausingLine } from './PausingLine'
import { MakeRepeatableMenu } from './MakeRepeatableMenu'
import { canTurnIntoApp, showTurnIntoApp } from '../state/chatToApp'
import { canMakeRepeatable, repeatableKinds, type RepeatablePick } from '../state/makeRepeatable'
import { ScreenShareBar } from './ScreenShareBar'
import { screenPending } from '../state/screenShare'
import type { PeerReplyPress } from '../state/peerReply'

interface Props {
  chat: ChatMeta
  agents: AgentSummary[]
  /** A single chat's agent; null for a group chat. */
  agent: AgentSummary | null
  turnEtas?: ReadonlyMap<string, TurnEta>
  state: ChatViewState
  /** An older page of the history is on its way. */
  loadingOlder: boolean
  onLoadOlder: (until?: string) => void
  /** Messages sent but not yet in the items, shown after them as sent; a failed one is marked. */
  pending: PendingSend[]
  draft: string
  /** The last send or stop failure for this chat; App owns it so it survives switching chats. */
  sendError: string | null
  /** The info line after a `/run-workflow` start; cleared by the chat's next send. */
  sendNotice: SendNotice | null
  onOpenSendNotice: () => void
  onDismissSendNotice: () => void
  /** Whether the chat's tool runs are open; App owns it so it survives switching chats. */
  toolsOpen: boolean
  claudeFound: boolean
  /** The workflows `/run-workflow ` lists in the box. */
  workflows: readonly { id: string; name: string }[]
  /** What the box's `#` lists: every chat and board card. */
  refs: { chats: readonly ChatMeta[]; cards: readonly TodoItem[] }
  /** A `#` pick: stages the chat's or card's snapshot as a file in this chat's draft. */
  onAddRef: (ref: RefTarget, title: string) => void
  /** What Codex reports here; undefined until it answers. A Codex chat's composer waits on codex, never on claude. */
  codexInfo?: CodexInfo
  /** What the Antigravity or Grok CLI reports here; undefined until it answers. */
  agyInfo?: AgyInfo
  /** What local Ollama reports here; undefined until it answers. */
  ollamaInfo?: OllamaInfo
  /** What the Grok Build CLI (`grok`) reports here; undefined until it answers. */
  grokInfo?: GrokInfo
  /** The socket is down: sending waits for the reconnect. */
  offline: boolean
  onDraftChange: (text: string) => void
  onToolsOpenChange: (open: boolean) => void
  /** Opens an agent's Memory in Agent Studio. */
  onViewMemory: (agent: string) => void
  /** Opens the To-dos panel on the reply with this item id. */
  onOpenTodos: (itemId: string) => void
  /** Opens the chat's Whiteboard side panel. */
  onOpenWhiteboard?: () => void
  /** Opens a task card on the board by id; also enables Send to Board / Night Shift on messages. */
  onOpenCard?: (cardId: string) => void
  onSend: (text: string, pick?: CommandPick, workflowId?: string, how?: SendHow) => void
  /** When the message held for Undo send goes; null when none waits. */
  heldUntil: number | null
  onUndoSend: () => void
  /** Sends the Continue message after the members paused, leaving the draft as it is. */
  onContinue: () => void
  files: DraftFiles
  onAddFiles: (files: File[], origin: 'paste' | 'drop') => void
  onPickFiles: () => void
  onRemoveFile: (key: string) => void
  /** Elements picked in the Browser panel, waiting to go with the next message. */
  picks: PickChip[]
  onPickRole: (id: string, role: PickRole) => void
  onRemovePick: (id: string) => void
  onLocalPick?: (id: string, patch: { picture?: boolean; text?: boolean }) => void
  onStop: () => void
  /** Asks the server to pause the running reply, and to continue a paused chat. */
  onPause: () => void
  onResume: () => void
  /** The dispatched agents still running in this chat, for the pausing line; 0 when not known. */
  runningAgents?: number
  onDismissError: () => void
  onAnswerApproval: (requestId: string, reply: ApprovalReply, agent?: string) => void
  /** A held reply to a peer server's agent, answered from its card in the thread. */
  onAnswerPeerReply?: (itemId: string, a: PeerReplyPress) => Promise<void>
  /** A group chat's role text was saved. */
  onSetRole: (role: string) => void
  /** The id of the agent message the next message replies to, or null. */
  replyTo: string | null
  onReplyChange: (itemId: string | null) => void
  onReact: (itemId: string, emoji: string) => void
  /** Sends a question about part of an agent message: the selected text quoted, replying to that message. */
  onExplain: (itemId: string, selected: string) => void
  /** Each resolves once the request settles; a failure is shown through the chat's send error. */
  onEdit: (itemId: string, text: string, command?: CommandPick) => Promise<void>
  onResend: (itemId: string) => Promise<void>
  onSwitchVersion: (itemId: string, index: number) => Promise<void>
  /** Opens the new chat the fork made. */
  onFork: (itemId: string) => Promise<void>
  onMarkUnread: (itemId: string) => void
  /** The one-line summary of the items after `since`, shown under the New line; null: none (short part or no answer). */
  onCatchUp: (since: number) => Promise<string | null>
  /** The composer's Rewrite: Haiku's clearer version of the draft; absent hides the button (the island). */
  onRewrite?: (draft: string) => Promise<string | null>
  /** Opens Export with an agent message's reply picked. */
  onExportReply: (itemId: string) => void
  /** Opens an agent message's Turn X-ray in the side panel. */
  onXrayReply: (itemId: string) => void
  /** The open chat's changed/attached files, for reply Revert actions. */
  chatFiles?: ChatFileList | null
  /** Opens the Revert preview dialog for an agent message's reply. */
  onRevertReply?: (itemId: string) => void
  /** This chat's open reminders by message id (`remindersByItem`): the bell and the chip under a message. Absent: neither. */
  reminders?: ReadonlyMap<string, Reminder>
  /** Opens the Inbox on its Reminders chip. */
  onOpenReminders?: () => void
  /** Reply ratings for this chat; hidden in compact (island popup) view. */
  ratings?: { list: readonly ChatRating[]; onRate: (itemId: string, rating: Rating | null, note: string | null) => Promise<void> }
  /** The routines and their runs, for the Watching chip (quiet routines aimed at this chat), and opening one in Routines. Absent: no chip. */
  watches?: {
    snapshot: RoutinesSnapshot
    workflows: WorkflowsSnapshot | null
    onOpen: (routineId: string) => void
    onOpenWorkflow: (workflowId: string) => void
  }
  /** Removes a queued message before it is sent; resolves false when that failed. */
  onDropTask: (taskId: string) => Promise<boolean>
  /** Sends a queued message now; offered only while the queue holds its tasks (a paused group, or a held chat). */
  onSendTask: (taskId: string) => Promise<boolean>
  /** The Later tray's × and Send now on a /later message; each resolves false when it failed. */
  onLaterCancel: (id: string) => Promise<boolean>
  onLaterNow: (id: string) => Promise<boolean>
  /** Compacts the agent's context (a room: the member's); a failure is shown through the chat's send error. */
  onCompact: (note: string, agent?: string) => void
  /** A single chat back on its agent's own model (a command had started it on another). */
  /** A model picked by hand for this chat; null = back to the agent's own, where commands may set one. */
  onSetModel: (model: string | null) => void
  onSetPermissionMode: (mode: ChatMode | null) => void
  onSetEffort: (effort: Effort | null) => void
  /** Don't continue: a chat the usage limit stopped stays stopped at the reset, its tasks held; a failure shows as the send error. */
  onCancelResume: () => void
  /** Continue now: the usage limit wait's continue goes in at once, ahead of the queued tasks; a failure shows as the send error. */
  onContinueNow: () => void
  /** Continue on… now: this chat runs on that native engine until the limit resets, then the next message reseeds on Claude. */
  onContinueOn?: (engine: SwitchEngine) => void
  /** Opens the Usage page filtered to this chat. */
  onOpenUsage: () => void
  /** The side panel (its list, Files, side questions or the browser) is on screen; the icon above the chat opens and closes it. */
  sideOpen: boolean
  onToggleSide: () => void
  /** The chat's running background processes, as the header's mark shows them (null: none, so no mark). */
  processMark?: { count: string; label: string } | null
  onOpenProcesses?: () => void
  /** The chat's side questions: their chips sit in the list; the side panel's list opens their view. */
  sides: SideQuestion[]
  onOpenSide: (id: string) => void
  /** A room: opens the Clone room dialog. */
  onCloneRoom: () => void
  /** Move to another server: how far this chat is on its way, and opening the dialog. */
  teleportStep?: Progresses[string]
  onTeleport: (mode: TeleportMode) => void
  /** Make repeatable: hands the finished chat to Zumi Bot as the picked kind. */
  onMakeRepeatable: (pick: RepeatablePick) => void
  /** Turn into app: sends the chat's agent the set prompt to pin a refreshing dashboard of the chat's data. */
  onTurnIntoApp: () => void
  /** A cloned room's handoff card: whether the room it came from is still listed, and opening it. */
  handoffSourceExists: boolean
  onOpenHandoffSource: () => void
  /** An asked chat (another agent started it): whether the chat it was asked from is still listed, and opening it. */
  askedSourceExists: boolean
  onOpenAskedSource: () => void
  onOpenChat: (chatId: string) => void // an Autopilot card's chat, from the run card
  /** A workflow Agent step's chat: the step's name in the workflow now (undefined once gone), and opening the run. */
  workflowStepName: string | undefined
  /** Sends the continue text after the user allowed a command Auto mode refused. */
  onAllowed?: (text: string) => void
  /** Sends a suggested reply's text alone: the draft, its files and its reply quote stay in the box. */
  onPickReply: (text: string) => void
  onOpenWorkflowRun: () => void
  /** What the ask cards in the chat need: the asked chats, their live cards, answering and opening them. */
  asks: AskEnv
  /** The chat is in Archived: a note over it says so, with Unarchive. Sending a message brings it back by itself. */
  archived: boolean
  onUnarchive: () => void
  /** Show in chat from the Files panel, To-dos or Side questions, or a search hit (with its query). */
  showRequest: { itemId: string; n: number; query?: string; outline?: true } | null
  /** See MessageList: given while the chat's outline shows. */
  onReading?: (itemId: string | null) => void
  onShowMissing?: () => void
  /** Bumped by App when it put a quote in the draft: the composer takes the caret. */
  focusRequest: number
  /** The chat's branch and uncommitted count for the git chip (App reads it, the side panel's list shows it too); null hides the chip. */
  git: GitStatus | null
  /** Cross-worktree overlapping file edits involving this chat; empty hides the conflict chip. */
  conflicts?: readonly ChatConflict[]
  /** The side panel shows this chat's Conflicts: the warning icon reads pressed, and a click closes it again. */
  conflictsOpen?: boolean
  onToggleConflicts?: () => void
  /** The side panel shows this chat's Changes: the git chip reads pressed, and a click closes it again. */
  changesOpen: boolean
  onToggleChanges: () => void
  /**
   * The island's popup: the chat as a quick exchange. No top bar, side chips, to-dos links, memory link, pickers row,
   * cold notice or workflow bar; the history, older pages and the New line stay.
   */
  compact?: boolean
  /** A popout window: its own header (App) names the chat and holds the side panel's icon, so this row does not. */
  popout?: boolean
}

// Stable, so the island's list does not see a new array on every render.
const NO_SIDES: SideQuestion[] = []

/** The picked folder, and for a worktree chat the folder it really runs in. */
const folderTitle = (chat: ChatMeta): string => (chat.worktree ? `${chat.worktree.folder}\nWorktree: ${chat.cwd}` : chat.cwd)

/** The chat's folder, locked. A compact row keeps only its icon; the name and the whole path stay in its title. */
function FolderChip({ chat, iconOnly }: { chat: ChatMeta; iconOnly: boolean }) {
  return (
    <button
      type="button"
      className="picker set"
      data-testid="chat-folder"
      disabled
      data-tip={folderTitle(chat)}
      aria-label={iconOnly ? `Folder: ${folderName(chat.worktree?.folder ?? chat.cwd)}` : undefined}
    >
      <FolderIcon />
      {!iconOnly && <span className="picker-text">{folderName(chat.worktree?.folder ?? chat.cwd)}</span>}
    </button>
  )
}

/** The group's members picker (opens a read-only list of who is in the group) and its locked folder. */
function GroupPickers({
  chat,
  group,
  agents,
  working,
  onSetRole,
  meter,
  cost,
  gitChip
}: {
  chat: ChatMeta
  group: GroupInfo
  agents: AgentSummary[]
  working: readonly string[]
  onSetRole: (role: string) => void
  meter: ReactNode
  cost: ReactNode
  gitChip: ReactNode
}) {
  // Opens upward: the pickers sit at the bottom of the window.
  const [menu, setMenu] = useState<{ left: number; bottom: number } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const menuRef = useRef<HTMLDivElement>(null)
  useDismiss(menu !== null, closeMenu, menuRef)
  useFitInViewport(menuRef, menu)
  // On a phone the locked folder is in the side panel, so the row keeps to one line; a narrow pane keeps its icon.
  const narrow = useNarrow()
  const fit = useFitRow(!narrow)
  return (
    <>
      <div ref={fit.ref} className={fit.compact ? 'pickers one-line compact' : 'pickers one-line'}>
        <button
          type="button"
          className={menu ? 'picker set members-picker open' : 'picker set members-picker'}
          data-testid="chat-members"
          aria-expanded={menu !== null}
          data-tip="Members"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu(menu ? null : { left: r.left, bottom: window.innerHeight - r.top + 4 })
          }}
        >
          <MemberStack agents={memberAgents(group.members, agents)} size={20} working={working} max={3} />
          <span className="picker-text">{membersLabel(group.members.length)}</span>
          <Caret />
        </button>
        {!narrow && <FolderChip chat={chat} iconOnly={fit.compact} />}
        <EngineInfo text={roomMissingFeaturesTitle(chatCaps(chat, agents))} />
        {gitChip}
        <RoleChip role={group.role} onSave={onSetRole} />
        {isCouncil(chat) && <EngineInfo text={COUNCIL_CHIP_TEXT} label="Council" testId="council-chip" />}
        <span className="pickers-end">
          {meter}
          {cost}
        </span>
      </div>
      {menu && (
        <div
          ref={menuRef}
          className="menu picker-menu"
          style={{ left: menu.left, bottom: menu.bottom }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <MemberList agents={agents} members={group.members} working={working} />
        </div>
      )}
    </>
  )
}

export function ChatView({
  turnEtas,
  chat,
  agents,
  agent,
  state,
  loadingOlder,
  onLoadOlder,
  pending,
  draft,
  sendError,
  sendNotice,
  onOpenSendNotice,
  onDismissSendNotice,
  toolsOpen,
  claudeFound,
  workflows,
  refs,
  onAddRef,
  codexInfo,
  agyInfo,
  ollamaInfo,
  grokInfo,
  offline,
  onDraftChange,
  onToolsOpenChange,
  onViewMemory,
  onOpenTodos,
  onOpenWhiteboard,
  onOpenCard,
  onSend,
  heldUntil,
  onUndoSend,
  onContinue,
  files,
  onAddFiles,
  onPickFiles,
  onRemoveFile,
  picks,
  onPickRole,
  onRemovePick,
  onLocalPick,
  onStop,
  onPause,
  onResume,
  runningAgents = 0,
  onDismissError,
  onAnswerApproval,
  onAnswerPeerReply,
  onSetRole,
  replyTo,
  onReplyChange,
  onReact,
  onExplain,
  onEdit,
  onResend,
  onSwitchVersion,
  onFork,
  onMarkUnread,
  onCatchUp,
  onRewrite,
  onExportReply,
  onXrayReply,
  chatFiles = null,
  onRevertReply,
  reminders,
  onOpenReminders,
  ratings,
  watches,
  onDropTask,
  onSendTask,
  onLaterCancel,
  onLaterNow,
  onCompact,
  onSetModel,
  onSetPermissionMode,
  onSetEffort,
  onCancelResume,
  onContinueNow,
  onContinueOn,
  onOpenUsage,
  sideOpen,
  onToggleSide,
  processMark = null,
  onOpenProcesses,
  sides,
  onOpenSide,
  onCloneRoom,
  teleportStep,
  onTeleport,
  onMakeRepeatable,
  onTurnIntoApp,
  handoffSourceExists,
  onOpenHandoffSource,
  askedSourceExists,
  onOpenAskedSource,
  onOpenChat,
  workflowStepName,
  onAllowed,
  onPickReply,
  onOpenWorkflowRun,
  asks,
  archived,
  onUnarchive,
  showRequest,
  onReading,
  onShowMissing,
  focusRequest: externalFocus,
  git,
  conflicts,
  conflictsOpen = false,
  onToggleConflicts,
  changesOpen,
  onToggleChanges,
  compact = false,
  popout = false
}: Props) {
  // The row over the chat names it (its agent or members, then its title) and holds the side panel's icon: Files and the
  // browser are chosen inside the panel. On a small screen the mobile bar (App) does both, so this row shows only for
  // the archived note there: a row of its own would cost a line.
  const narrow = useNarrow()
  // A website visitor's chat: the owner reads it and may answer as Support team (WebsiteBar); nothing else in this view writes to it
  // or reads its side panels.
  const website = isWebsiteChat(chat)
  // The row under the composer goes compact when its full layout would not fit: on a phone, or a narrow pane.
  const fit = useFitRow(!narrow && !compact)
  const short = narrow || fit.compact
  // Only the pickers row shows it, and the island's popup has none. The Watching chip rides along: an asked chat (another
  // agent's, read-only) has none.
  const gitChip = (
    <>
      <TeleportChip chat={chat} disabled={offline || chat.inFlight} onMove={() => onTeleport('move')} />
      <GitChip status={git} worktree={chat.worktree} open={changesOpen} onToggle={onToggleChanges} />
      {conflicts && conflicts.length > 0 && onToggleConflicts && (
        <ConflictChip
          chat={chat}
          conflicts={conflicts}
          allChats={refs.chats}
          agents={agents}
          offline={offline}
          open={conflictsOpen}
          onToggle={onToggleConflicts}
        />
      )}
      <PrChip pr={chat.pr} />
      {watches && !chat.asked && (
        <WatchChip
          chatId={chat.id}
          snapshot={watches.snapshot}
          workflows={watches.workflows}
          onOpenRoutine={watches.onOpen}
          onOpenWorkflow={watches.onOpenWorkflow}
        />
      )}
    </>
  )
  const archiveLine = archived ? worktreeArchiveLine(chat.worktree) : null
  const archivedNote = archived && (
    <div className="archived-note" role="status" data-testid="archived-note">
      <MenuIcon name="archive" />
      <span className="archived-note-text">
        {chat.asked
          ? `Archived. A new ask from @${displayName(chat.asked.by)}${chat.asked.peer ? ` on ${chat.asked.peer.label}` : ''} brings it back.`
          : 'Archived. Sending a message brings it back.'}
        {archiveLine !== null && (
          <span className="archived-worktree" data-testid="archived-worktree">
            {archiveLine}
          </span>
        )}
      </span>
      <button type="button" className="archived-unarchive" data-testid="archived-unarchive" onClick={onUnarchive}>
        Unarchive
      </button>
    </div>
  )
  const title = chatTitle(chat, agents)
  const repeatKinds = repeatableKinds(chat, agents)
  // Only with a server to move to; without one the row menu still opens the dialog, which says how to pair.
  const showMove = teleportMode(chat) === 'move' && asks.peers.some((p) => p.mine)
  const titleIcon = chat.group ? (
    <MemberStack agents={memberAgents(chat.group.members, agents)} size={22} working={workingMembers(chat)} max={3} />
  ) : agent ? (
    <BotIcon icon={agent.icon} color={agent.error === null ? agent.color : null} builtIn={agent.builtIn} working={false} size={22} />
  ) : null
  const top =
    narrow || popout ? (
      <>
        <SharedChip chat={chat} row />
        {archivedNote && <div className="chat-top">{archivedNote}</div>}
      </>
    ) : (
      <>
        <div className="chat-top">
          <div className="chat-title" data-testid="chat-title">
            {titleIcon}
            <h1 className="chat-title-text" data-tip={title}>
              {title}
            </h1>
            <SharedChip chat={chat} />
          </div>
          {!compact && !website && onOpenProcesses && <ProcessMark mark={processMark} onOpen={onOpenProcesses} />}
          {!compact && !website && showTurnIntoApp(chat, agents, state.items) && (
            <button
              type="button"
              className="head-btn make-repeatable-btn"
              data-testid="turn-into-app"
              aria-label="Turn into app"
              data-tip={canTurnIntoApp(chat) ? 'Turn into app' : 'Wait for the reply to finish'}
              disabled={!canTurnIntoApp(chat)}
              onClick={onTurnIntoApp}
            >
              <MenuIcon name="apps" className="glyph" />
            </button>
          )}
          {!compact && !website && repeatKinds.length > 0 && (
            <MakeRepeatableMenu kinds={repeatKinds} disabled={!canMakeRepeatable(chat, agents)} onPick={onMakeRepeatable} />
          )}
          {!compact && showMove && (
            <button
              type="button"
              className="head-btn"
              data-testid="chat-teleport"
              aria-label="Move to another server"
              data-tip={chat.inFlight ? 'Wait for the reply to finish' : 'Move to another server'}
              disabled={offline || chat.inFlight}
              onClick={() => onTeleport('move')}
            >
              <MenuIcon name="globe" className="glyph" />
            </button>
          )}
          {!website && <SidePanelToggle open={sideOpen} onToggle={onToggleSide} />}
        </div>
        {archivedNote && <div className="chat-top">{archivedNote}</div>}
      </>
    )
  // The trays the user collapsed: remembered per browser, the same in every chat.
  const [collapsed, setCollapsed] = useState(() => loadSet(TRAYS_KEY))
  // Every tab holds the list; only this chat's open run shows, as a card over the composer.
  const autopilotRuns = useAutopilotRuns(!offline)
  const autopilotRun = chat.group || chat.asked ? null : runOfChat(autopilotRuns.list, chat.id)
  const toggleTray = (tray: TrayName): void => {
    const next = new Set(collapsed)
    if (!next.delete(tray)) next.add(tray)
    saveSet(TRAYS_KEY, next)
    setCollapsed(next)
  }
  // Quoting puts the selected text in the draft, after what is typed, replies to its message and moves the caret there.
  const [ownFocus, setOwnFocus] = useState(0)
  // App's bumps count from when this view opened, so a quote put in another chat's draft does not focus this one.
  const firstFocus = useRef(externalFocus)
  const focusRequest = ownFocus + (externalFocus - firstFocus.current)
  const quote = (itemId: string, selected: string): void => {
    onReplyChange(itemId)
    onDraftChange(withQuote(draft, selected))
    setOwnFocus((n) => n + 1)
  }
  // Where the New line starts. Held, not derived from the meta: the server's read lands a moment after the open and
  // must not move it. The view remounts per chat, so leaving the chat drops it.
  const [since, setSince] = useState(() => sinceOnOpen(chat))
  const prevChat = useRef(chat)
  useEffect(() => {
    const prev = prevChat.current
    prevChat.current = chat
    if (prev !== chat) setSince((s) => sinceOnChange(s, prev, chat))
  }, [chat])
  const lineItem = newLineItem(chat.group ? threadItems(state.items) : state.items, since, (state.start ?? 0) > 0)
  const hasLine = lineItem !== null
  // Catch me up: asked once per line position, only once the line shows; the server decides whether the part is long.
  const [caughtUp, setCaughtUp] = useState<{ since: number; line: string } | null>(null)
  useEffect(() => {
    // Catch me up is an agent call over the chat's text: never over a visitor's words (the server refuses it).
    if (since === null || !hasLine || website) return
    let current = true
    onCatchUp(since).then(
      (line) => {
        if (current && line) setCaughtUp({ since, line })
      },
      () => {} // a nicety: the line simply stays without it
    )
    return () => {
      current = false
    }
    // onCatchUp is a new closure every render; the chat is fixed for the view's life (it remounts per chat).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since, hasLine])
  // Anything the user sends puts them past the line: Edit, Resend and Send now too, or the line would land on the reply
  // they asked for. Switching versions, forking (another chat), compacting and answering a card send nothing.
  const send = (text: string, pick?: CommandPick, workflowId?: string, how?: SendHow): void => {
    if (routeSend(text).kind === 'send') setSince(null)
    onSend(text, pick, workflowId, how)
  }
  const continueChat = (): void => {
    setSince(null)
    onContinue()
  }
  const resumeChat = (): void => {
    setSince(null)
    onResume()
  }
  const explain = (itemId: string, selected: string): void => {
    setSince(null)
    onExplain(itemId, selected)
  }
  const edit = (itemId: string, text: string, command?: CommandPick): Promise<void> => {
    setSince(null)
    return onEdit(itemId, text, command)
  }
  const resend = (itemId: string): Promise<void> => {
    setSince(null)
    return onResend(itemId)
  }
  const sendTask = (taskId: string): Promise<boolean> => {
    setSince(null)
    return onSendTask(taskId)
  }
  // The card shows while the user types, so a pick must not take their draft with it.
  const pickReply = (text: string): void => {
    setSince(null)
    onPickReply(text)
  }
  // What this chat's engine can do: what it cannot (a Codex feature a later probe turned off) is left out. A room's engine is its
  // moderator's (Claude); its controls follow its members' engines (chatCaps).
  // Once the return time has passed, the next message reseeds on Claude, so the menu and model picker follow Claude while
  // `chat.engine` still names the engine the chat moved to.
  const engine = engineReturnDue(chat, Date.now()) ? 'claude' : chatEngine(chat, agents)
  const caps = chatCaps(chat, agents)
  // A Local agent's chat becomes private with its first message, so the box already holds words for the local model only.
  const allowed = privateControls(engine === 'local' ? { ...chat, private: true } : chat)
  // The `#` list is off in the island, and in an AG-UI chat (it takes no attachments).
  const composerRefs = compact || engine === 'ag-ui' ? undefined : { ...refs, current: chat.id }
  // The chat's own CLI: codex, Antigravity, Ollama or Grok for a chat on that engine, claude for every other.
  const missingCli = cliMissing(engine, claudeFound, codexInfo, agyInfo, ollamaInfo, grokInfo)
  const cliFound = missingCli === null
  const replied = findReplied(state.items, replyTo)
  const author = replied?.agent ?? chat.agentName
  const reply = replied ? { id: replied.id, agent: findAgent(agents, author) ?? missingAgent(author), text: replied.text } : null
  // A single chat runs from the moment its message is sent, not from when the server says so: no gap to see.
  const running = chat.inFlight || (!chat.group && isSending(pending))
  // A website chat offers no suggested replies: it does not even ask for the switch.
  const repliesOn = useSuggestedRepliesOn(!website)
  // A room's send is pending until the server says it runs: counted here so a clicked option hides at once there too.
  const offered = replyOptionsOf({
    on: repliesOn,
    suggested: chat.suggested,
    lastItemId: state.items.at(-1)?.id ?? null,
    running: running || isSending(pending),
    draftEmpty: draft.trim() === '' && files.files.length === 0 && replyTo === null
  })
  const suggestion = offered && 'placeholder' in offered ? offered.placeholder : undefined
  const failed = Object.fromEntries(pending.flatMap((p) => (p.error === null ? [] : [[p.item.id, p.error]])))
  const history = sentTexts([...state.items, ...pending.map((p) => p.item)], chat.tasks)
  // Stable references: the Composer repaints its colours whenever these change, and a streaming delta re-renders this view.
  // Room order; a member that failed to load can be neither mentioned nor asked for a command.
  const roomMembers = chat.group?.members
  const loadable = useMemo(
    () => (roomMembers ? memberAgents(roomMembers, agents).filter((a) => a.error === null) : []),
    [roomMembers, agents]
  )
  const singleAgents = useMemo(() => (agent ? [agent] : undefined), [agent])
  // Engine rows only for a single chat's own composer (a room and the island's popup have none).
  const engineCommands = useEngineCommands(
    chat.group || compact || website ? null : chat.agentName,
    chat.cwd,
    isSwitchEngine(engine) ? engine : undefined
  )
  // A single chat's `@` asks another agent: the same list a room uses, without the chat's own agent.
  const selfName = chat.agentName
  const askable = useMemo(() => askableAgents(agents, selfName, asks.peers), [agents, selfName, asks.peers])
  const listItems = pending.length === 0 ? state.items : [...state.items, ...pending.map((p) => p.item)]
  // Under the reply that asked, in the thread's scroll: pinned over the box it hid the reply on a phone's short screen.
  const replyButtons = offered && 'buttons' in offered && (
    <ReplyOptions
      options={offered.buttons}
      question={offered.question}
      summary={offered.summary}
      disabled={offline || !cliFound}
      room={!!chat.group}
      onPick={pickReply}
    />
  )
  const list = (
    <MessageList
      turnEtas={turnEtas}
      chat={running === chat.inFlight ? chat : { ...chat, inFlight: running }}
      agents={agents}
      items={listItems}
      sides={compact ? NO_SIDES : sides}
      onOpenSide={onOpenSide}
      onStarter={
        draft.trim() === ''
          ? (text) => {
              onDraftChange(text)
              setOwnFocus((n) => n + 1)
            }
          : undefined
      }
      loading={state.start === null && pending.length === 0}
      quoted={state.quoted}
      hasOlder={(state.start ?? 0) > 0}
      loadingOlder={loadingOlder}
      onLoadOlder={onLoadOlder}
      failed={failed}
      streaming={state.streaming}
      streamingBy={state.streamingBy}
      thought={state.thought}
      thoughtBy={state.thoughtBy}
      localError={sendError}
      localNotice={sendNotice}
      onOpenNotice={onOpenSendNotice}
      onDismissNotice={onDismissSendNotice}
      toolsOpen={toolsOpen}
      onToolsOpenChange={onToolsOpenChange}
      // Memory is an Agent Studio view, so the popup offers no link to it.
      {...(compact ? {} : { onViewMemory })}
      // The page lists the chat's to-dos above the box, so a reply's chip there opens nothing.
      {...(compact ? {} : { onOpenTodos })}
      {...(compact || !onOpenWhiteboard ? {} : { onOpenWhiteboard })}
      {...(compact || !onOpenCard ? {} : { onOpenCard })}
      onDismissError={onDismissError}
      onAnswerApproval={onAnswerApproval}
      {...(onAnswerPeerReply ? { onAnswerPeerReply } : {})}
      onReply={onReplyChange}
      onReact={onReact}
      onQuote={quote}
      // Nothing can be sent in an asked chat or a website chat, so there is nothing to explain or continue.
      onExplain={offline || !cliFound || chat.asked || website ? null : explain}
      onContinue={offline || !cliFound || chat.asked || website ? null : continueChat}
      onResume={offline || !cliFound || chat.asked || website ? null : resumeChat}
      onCancelResume={offline ? null : onCancelResume}
      onContinueNow={offline || !cliFound || chat.asked || website ? null : onContinueNow}
      // Needs the target's CLI, not this chat's own: the limit notice offers only the engines found (continueTargets).
      continueOn={
        offline || website || !onContinueOn || !allowed.continueOn
          ? null
          : { found: foundTargets({ codex: codexInfo, agy: agyInfo, grok: grokInfo }), go: onContinueOn }
      }
      pendingIds={new Set(pending.map((p) => p.item.id))}
      caps={caps}
      commandAgents={chat.group ? loadable : singleAgents}
      mentionMembers={chat.group ? loadable : askable}
      onEdit={edit}
      onResend={resend}
      onSwitchVersion={onSwitchVersion}
      onFork={onFork}
      onMarkUnread={onMarkUnread}
      {...(compact || website
        ? {}
        : {
            onExport: onExportReply,
            onXray: onXrayReply,
            chatFiles,
            ...(onRevertReply ? { onRevert: onRevertReply } : {})
          })}
      // The island popup sets no reminders: it has no Inbox for a chip to open, nor room for the menu.
      {...(compact || website || !reminders ? {} : { reminders, ...(onOpenReminders ? { onOpenReminders } : {}) })}
      {...(compact || website || !ratings ? {} : { ratings })}
      // A room's running turns are drawn after its finished ones and move when they end, so the line is looked for among those.
      newLineBefore={lineItem}
      newLineNote={caughtUp !== null && caughtUp.since === since ? caughtUp.line : null}
      showRequest={showRequest}
      {...(onReading ? { onReading } : {})}
      {...(onShowMissing ? { onShowMissing } : {})}
      handoffSourceExists={handoffSourceExists}
      onOpenHandoffSource={onOpenHandoffSource}
      asks={asks}
      workflowStepName={workflowStepName}
      {...(offline || !cliFound || chat.asked || website || !onAllowed ? {} : { onAllowed })}
      {...(chat.asked || website ? { readOnly: true } : {})}
      afterItems={website ? undefined : replyButtons}
    />
  )
  // The page's box has no top bar, nor pickers under its composer (below): the page's own head names the chat.
  const shownTop = compact ? null : top
  // Send now only where the queue holds its tasks (a paused group, or a chat an edit or resend held); everywhere else it sends them itself.
  // A Run's result waiting to go is the agent's, never a row of the user's. Memoized: the tray re-checks focus on a new list.
  const shownTasks = useMemo(() => visibleTasks(chat.tasks), [chat.tasks])
  // Messages written into the running reply that it has not read yet: drawn above the tasks, which go after the reply.
  const steering = chat.steering ?? []
  // Shows itself only while this tab holds a capture for the chat; in the island's popup too.
  const shareBar = <ScreenShareBar chatId={chat.id} pendingIds={screenPending(state.items).map((i) => i.id)} />
  const tasksTray = (shownTasks.length > 0 || steering.length > 0) && (
    <TasksTray
      tasks={shownTasks}
      steering={steering}
      open={!collapsed.has('tasks')}
      onToggle={() => toggleTray('tasks')}
      onDrop={onDropTask}
      onSend={tasksHeld(chat, state.items) && !offline && cliFound ? sendTask : null}
    />
  )

  // Right over the box it came from: the message just sent, still takeable back.
  const undoPill = heldUntil !== null && <UndoSendPill key={heldUntil} until={heldUntil} onUndo={onUndoSend} />

  // Over the tasks: those go next, these at their own times.
  const laterTray = (chat.later?.length ?? 0) > 0 && (
    <LaterTray
      later={chat.later ?? []}
      open={!collapsed.has('later')}
      onToggle={() => toggleTray('later')}
      onCancel={onLaterCancel}
      onSendNow={!offline && cliFound ? onLaterNow : null}
    />
  )

  // Compacting is its own run: it waits for the reply, like an edit would not.
  const meter = (
    <ContextMeter
      chat={chat}
      agents={agents}
      blockedReason={running ? 'Wait for the reply to finish' : offline ? OFFLINE_REASON : missingCli}
      onCompact={onCompact}
      engine={engine}
      {...(chat.group ? { onCloneRoom } : {})}
    />
  )

  const cost = <CostChip chatId={chat.id} room={chat.group !== undefined} onOpenUsage={onOpenUsage} />
  const listedModels = { codex: codexInfo?.models, agy: agyInfo?.models, ollama: ollamaInfo?.models, grok: grokInfo?.models, acp: chat.acpOffer?.models }
  const modelView = modelPicker(chatModelSource(chat), agent ?? undefined, draft, listedModels, engineCaps, engine)
  // A single chat's own; a room's members run on their agents' defaults.
  const modeView = agent && !chat.group ? modePicker(engine, chat) : null
  const effortView = agent && !chat.group ? effortPicker(engine, chat, engine === 'acp' ? chat.acpOffer?.efforts : undefined) : null
  // Like the new-chat screen, a chat keeps model, mode and effort as one Options chip while all three are its agent's
  // defaults, before and after the first reply: three chips naming defaults told a newcomer nothing. Setting one (by hand
  // or a command) shows them all, and a typed command that moves the model names it on the chip.
  const foldRun =
    !runSettingsChanged(chat) &&
    modelView?.label === modelPicker(chatModelSource(chat), agent ?? undefined, '', listedModels, engineCaps, engine)?.label
  const cold = compact ? null : (
    <ColdNotice
      chat={chat}
      agents={agents}
      cacheCools={coldNoticeShown(engine)}
      blockedReason={offline ? OFFLINE_REASON : missingCli}
      onCompact={onCompact}
    />
  )

  // A website visitor's chat: the support bar where the composer would be.
  if (website) {
    return (
      <div className="chat">
        {shownTop}
        {list}
        <WebsiteBar chat={chat} disabled={offline} />
      </div>
    )
  }

  // Another agent started this chat: the user reads it, with no composer, drafts or tray.
  if (chat.asked) {
    return (
      <div className="chat">
        {shownTop}
        {list}
        <AskedBar
          asked={chat.asked}
          agentName={chat.agentName}
          agents={agents}
          sourceExists={askedSourceExists}
          onOpenSource={onOpenAskedSource}
          peers={asks.peers}
        />
      </div>
    )
  }

  // It is on its way to another server, or lives there: readable, with the way to it or back.
  if (isLocked(chat)) {
    return (
      <div className="chat">
        {shownTop}
        {list}
        <TeleportBar chat={chat} step={teleportStep} disabled={offline} onBringBack={() => onTeleport('back')} />
      </div>
    )
  }

  const group = chat.group
  if (group) {
    // Every member taking a turn bobs; its turn in the thread shows whether it waits on the user.
    const working = workingMembers(chat)
    return (
      <DropZone className="chat" onFiles={(f) => onAddFiles(f, 'drop')}>
        {shownTop}
        {chat.workflow && !compact && <WorkflowChatBar link={chat.workflow} stepName={workflowStepName} onOpen={onOpenWorkflowRun} />}
        {list}
        {cold}
        {chat.pause === 'pausing' && chat.inFlight && <PausingLine running={runningAgents} />}
        {/* Right over the box: the queued messages read as what goes next from it. */}
        {shareBar}
        {laterTray}
        {tasksTray}
        {undoPill}
        <Composer
          label={GROUP_LABEL}
          placeholder={GROUP_PLACEHOLDER}
          suggestion={suggestion}
          draft={draft}
          inFlight={chat.inFlight}
          cliFound={cliFound}
          blockedReason={offline ? OFFLINE_REASON : missingCli}
          allowSendWhileRunning
          mentionMembers={loadable}
          commandAgents={loadable}
          btw={caps.btw && !compact}
          noBtw={compact ? ISLAND_BTW_NOTICE : undefined}
          runWorkflow={offersRunWorkflow({ compact })}
          workflows={workflows}
          noRunWorkflow={compact ? ISLAND_RUN_WORKFLOW_NOTICE : undefined}
          noLearn={compact ? NO_CHAT_LEARN : (learnIssue(chat, undefined) ?? undefined)}
          noRemember={compact ? NO_CHAT_REMEMBER : (rememberIssue(chat, undefined) ?? undefined)}
          noGoal={GOAL_ROOM}
          refs={composerRefs}
          refAgents={agents}
          onAddRef={onAddRef}
          onDraftChange={onDraftChange}
          onSend={send}
          onRewrite={compact || !allowed.hostedVoice ? undefined : onRewrite}
          noVoice={!allowed.hostedVoice}
          files={files}
          onAddFiles={onAddFiles}
          onPickFiles={onPickFiles}
          onRemoveFile={onRemoveFile}
          picks={picks}
          chatId={chat.id}
          onPickRole={onPickRole}
          onRemovePick={onRemovePick}
          onLocalPick={onLocalPick}
          onStop={onStop}
          pause={pauseControl(chat, caps)}
          onPause={onPause}
          reply={reply}
          onCancelReply={() => onReplyChange(null)}
          focusRequest={focusRequest}
          history={history}
        >
          {!compact && (
            <GroupPickers
              chat={chat}
              group={group}
              agents={agents}
              working={working}
              onSetRole={onSetRole}
              meter={meter}
              cost={cost}
              gitChip={gitChip}
            />
          )}
        </Composer>
      </DropZone>
    )
  }

  if (!agent) return null
  return (
    <DropZone className="chat" onFiles={(f) => onAddFiles(f, 'drop')}>
      {shownTop}
      {chat.workflow && !compact && <WorkflowChatBar link={chat.workflow} stepName={workflowStepName} onOpen={onOpenWorkflowRun} />}
      {list}
      {cold}
      {autopilotRun &&
        !compact &&
        (showsRun(autopilotRun) ? (
          <AutopilotRunCard run={autopilotRun} disabled={offline} onChanged={autopilotRuns.reload} onOpenChat={onOpenChat} />
        ) : showsPlan(autopilotRun) ? (
          <AutopilotPlanCard run={autopilotRun} disabled={offline} onChanged={autopilotRuns.reload} />
        ) : (
          <AutopilotCard run={autopilotRun} disabled={offline} onChanged={autopilotRuns.reload} />
        ))}
      {chat.pause === 'pausing' && chat.inFlight && <PausingLine running={runningAgents} />}
      {shareBar}
      {laterTray}
      {tasksTray}
      {undoPill}
      <TeleportOffer chat={chat} disabled={offline} />
      <Composer
        label={`Message ${displayName(agent.name)}`}
        suggestion={suggestion}
        draft={draft}
        inFlight={running}
        cliFound={cliFound}
        blockedReason={offline ? OFFLINE_REASON : missingCli}
        allowSendWhileRunning
        steers={takesSteers(chat, engine)}
        mentionMembers={askable}
        everyone={false}
        commandAgents={singleAgents}
        engineCommands={engineCommands}
        btw={caps.btw && !compact}
        noBtw={compact ? ISLAND_BTW_NOTICE : undefined}
        runWorkflow={offersRunWorkflow({ compact })}
        workflows={workflows}
        noRunWorkflow={compact ? ISLAND_RUN_WORKFLOW_NOTICE : undefined}
        noLearn={compact ? ISLAND_LEARN : (learnIssue(chat, agent) ?? undefined)}
        noRemember={rememberIssue(chat, agent) ?? undefined}
        refs={composerRefs}
        refAgents={agents}
        onAddRef={onAddRef}
        onDraftChange={onDraftChange}
        onSend={send}
        onRewrite={compact || !allowed.hostedVoice ? undefined : onRewrite}
        noVoice={!allowed.hostedVoice}
        files={files}
        onAddFiles={onAddFiles}
        onPickFiles={onPickFiles}
        onRemoveFile={onRemoveFile}
        picks={picks}
        chatId={chat.id}
        onPickRole={onPickRole}
        onRemovePick={onRemovePick}
        onLocalPick={onLocalPick}
        onStop={onStop}
        pause={pauseControl(chat, caps)}
        onPause={onPause}
        reply={reply}
        onCancelReply={() => onReplyChange(null)}
        focusRequest={focusRequest}
        history={history}
      >
        {/* The new-chat pickers, locked: a chat keeps the agent and folder it started with.
            The built-in agent always runs in its own folder, so it shows no folder. */}
        {/* On a phone the row keeps to one line: the agent and folder move to the side panel (the bar shows the agent's
            icon), and the model, mode and effort share one chip. A compact row on a wide window (sidebar or side panel
            open, a small window) shares that chip too, drops the agent (the title row and the placeholder name it) and
            keeps the folder's icon. */}
        {!compact && (
          <div ref={fit.ref} className={fit.compact ? 'pickers one-line compact' : 'pickers one-line'}>
            {!short && (
              <button type="button" className="picker set" data-testid="chat-agent" disabled>
                <BotIcon icon={agent.icon} color={agent.color} builtIn={agent.builtIn} working={false} size={16} />
                <span className="picker-text">{displayName(agent.name)}</span>
              </button>
            )}
            {/* After the (wide-only) agent label, so a narrow row has it too. */}
            <EngineInfo text={missingFeaturesTitle(engine, caps)} />
            <RemoteChip agent={agent} />
            {short || foldRun ? (
              <RunPicker
                model={modelView}
                mode={modeView}
                effort={effortView}
                disabled={offline}
                testId="chat-run"
                label={foldRun ? RUN_SETTINGS_LABEL : undefined}
                onModel={onSetModel}
                onMode={(v) => onSetPermissionMode(isChatMode(v) ? v : null)}
                onEffort={(v) => onSetEffort(isEffort(v) ? v : null)}
              />
            ) : (
              <>
                {modelView && <ModelPicker view={modelView} disabled={offline} testId="chat-model" onPick={onSetModel} />}
                {modeView && (
                  <ChoicePicker
                    view={modeView}
                    disabled={offline}
                    testId="chat-mode"
                    menuTestId="chat-mode-menu"
                    optionTestId="chat-mode-option"
                    onPick={(v) => onSetPermissionMode(isChatMode(v) ? v : null)}
                  />
                )}
                {effortView && (
                  <ChoicePicker
                    view={effortView}
                    disabled={offline}
                    testId="chat-effort"
                    menuTestId="chat-effort-menu"
                    optionTestId="chat-effort-option"
                    onPick={(v) => onSetEffort(isEffort(v) ? v : null)}
                  />
                )}
              </>
            )}
            {!agent.builtIn && !narrow && <FolderChip chat={chat} iconOnly={fit.compact} />}
            {!chat.group && !chat.asked && <GoalChip chatId={chat.id} goal={chat.goal} disabled={offline} />}
            {!chat.group && !chat.asked && <CheckChip chatId={chat.id} check={chat.check} state={chat.checkState} disabled={offline} />}
            {gitChip}
            <span className="pickers-end">
              {meter}
              {cost}
            </span>
          </div>
        )}
      </Composer>
    </DropZone>
  )
}
