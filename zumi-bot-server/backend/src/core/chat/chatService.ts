import { LOCAL_TEXT, type LocalTools } from '@zumibot/shared/localModels'
import { chatSource, isPrivateChat, privateRefusal, privateTitle } from '@zumibot/shared/privateChat'
import { movedNoteText } from '@zumibot/shared/teleport'
import type {
  AgentRule,
  ApprovalDecision,
  ApprovalStatus,
  AskedFrom,
  Attachment,
  ChatItem,
  ChatMeta,
  ChatPush,
  CompactSummary,
  ContextUse,
  GuestMark,
  LimitHit,
  NextStart,
  NoticeKind,
  QuestionAnswers,
  SessionCut,
  WorkflowSent
} from '@zumibot/shared/types'
import { isGroup, NOTICE_TEXT, type QueuedTask, type RoomHandoff } from '@zumibot/shared/types'
import { chatHandoffSection } from './groupPrompts'
import type { SentCommand } from '@zumibot/shared/commands'
import { RUN_ITEM_FIXED, type RunMark } from '@zumibot/shared/runBlocks'
import type { PickMark } from '@zumibot/shared/picks'
import type { PickService } from '../picks/pickService'
import { withoutComment, type CardAsk } from '@zumibot/shared/todos'
import type { ApprovalRisk } from '@zumibot/shared/jev'
import type { TurnEnd } from '@zumibot/shared/notify'
import type { TurnCosts } from '../usage/turnCosts'
import { isVoiceAssistant } from '@zumibot/shared/liveVoice'
import { MEM0_TOOL_PREFIX, type Mem0Turn } from '../memory/mem0Turn'
import { MEM0_CAPABILITY_ENV } from '../memory/mem0Http'
import type { TurnTimes } from '../usage/turnTimes'
import { checkFeedback, PLAN_TOOL } from '@zumibot/shared/plans'
import { checkAnswers, QUESTION_TOOL } from '@zumibot/shared/questions'
import { TWIN_WHY, type TwinMark } from '@zumibot/shared/twin'
import type { ChatFiles } from '../attachments/attachmentStore'
import { saveToolImages, type ToolImage } from './toolImages'
import { addDirArgs, imageBlocks, refsOf, withImages, withNote, withNotes } from '../attachments/content'
import type { ChatStore } from '../store/chatStore'
import type { PermissionMode, RunHandle, RunOptions, RunOutcome } from './claudeRunner'
import {
  agentAllowKey,
  allowKey,
  allowResponse,
  denyResponse,
  errorResponse,
  planSentBack,
  ruleOf,
  DENIED_BY_USER,
  SKIPPED_BY_USER,
  UNKNOWN_REQUEST_ERROR,
  type UserContent
} from './controlProtocol'
import { HOUSE_STYLE } from './houseStyle'
import { lastReplyOf } from './acknowledge'
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { dirname, resolve, sep, basename } from 'node:path'
import { homedir } from 'node:os'
import { MEMORY_INDEX, MEMORY_TOOL_PREFIX, type MemoryTouch } from '@zumibot/shared/memory'
import type { BrowserHandoff, BrowserOwner } from '../browser/types'
import type { BrowserTurn } from '../browser/browserIpc'
import { NO_MCP, stdioBridgeArgs, type McpServerSpec } from '../ipc/mcpSpec'
import {
  AGY_REFUSALS,
  GROK_REFUSALS,
  assertNever,
  capRefusal,
  CODEX_REFUSALS,
  engineCaps,
  ENGINE_LABEL,
  isolationRefusal,
  sessionMark,
  todoRefusal,
  unguardedNoticeText,
  type Engine,
  type EngineCaps,
  type Provider,
  withChatEngine
} from '@zumibot/shared/engine'
import { displayName } from '@zumibot/shared/frontmatter'
import type { CodexRunOptions } from '../codex/codexRunner'
import type { CodexSandbox } from '../codex/codexSandbox'
import { isGrokOwnEnv } from '../grok/grokGuard'
import { codexCompactLimit, codexModel, isCodexOwnEnv, type CodexHook, type CodexSkillRef } from '../codex/codexParams'
import { turnStart, type EngineAdapter, type EngineTurn, type TurnAction } from '../engines/engine'
import { claudeEngine, type ClaudeTurnConfig } from '../engines/claudeEngine'
import { codexEngine, type CodexEngine } from '../engines/codexEngine'
import { agyEngine, agyFileModel, agyModel, type AgyEngine } from '../engines/agyEngine'
import { grokEngine, grokFileModel, grokModel, type GrokEngine } from '../engines/grokEngine'
import { acpEngine, type AcpEngine } from '../engines/acpEngine'
import type { AcpHookGuard, AcpRunOptions } from '../acp/acpRunner'
import { acpRememberable } from '../acp/acpTools'
import type { LaunchCheck } from '../acp/launchTrust'
import { ACP_TEXT, refusedArg, type AcpLaunch, type AcpSessionOffer } from '@zumibot/shared/acp'
import { aguiEngine, type AguiEngine } from '../engines/aguiEngine'
import { localEngine, type LocalEngineDeps, type LocalTurnConfig } from '../engines/localEngine'
import type { AguiRunOptions } from '../agui/aguiRunner'
import { checkUrl } from '../agui/aguiEndpoint'
import { aguiMessages, foreignHistory, type AguiMessage } from '../agui/aguiMessages'
import { aguiHeaders, keyUnusable } from '../agui/aguiTurn'
import { AGUI_TEXT, type AguiLaunch, type AguiThread } from '@zumibot/shared/agui'
import { hideTypedText, isHostDesktopTool, type DesktopHandoff, type DesktopOwner } from '@zumibot/shared/desktop'
import { DESKTOP_ASK_RULES, type DesktopTurn, type DesktopTurnOptions } from '../desktop/desktopIpc'
import { canonicalBridgeKey, rowOfCall, type BridgeApprovalRequest, type BridgeApprovalVerdict } from '../ipc/bridgeApproval'
import type { DesktopPlan } from '../desktop/desktopApplication'
import { desktopUnavailablePrompt } from '../desktop/desktopPrompt'
import { asksTodos, readAs, withCommands } from './commandText'
import { revertNote } from '@zumibot/shared/fileRevert'
import { repliedItem, withReplies, withReply } from './reply'
import { titleFallback, withPicksAll } from './picksText'
import { messagePrompt, needsAttachmentDir, steeredItem } from './steer'
import {
  buildSeedPrompt,
  COMPACT_SUMMARY_MAX_CHARS,
  compactSummaryPrompt,
  makeTitle,
  SEED_MAX_CHARS,
  sliceAfterCompact
} from './seedPrompt'
import { engineReturnPatch, holdPatch } from './engineSwitch'
import { droppedTurn, engineField, enginesAfter, memberStartsBefore, startBefore, withSessionEngines } from './sessionPoints'
import { branch, switchTo, type UserItem, type Versions } from './versions'
import { APPROVAL_REQUIRED, isCutRefused, isMissingSession, type RunEvent } from './streamParser'
import { allowSettingsArgs } from './allowRules'
import {
  checkFolder,
  checkPrefix,
  continueText,
  gitCFolder,
  prefixRulesAllow,
  programsIn,
  ruleOfFolder,
  ruleOfPrefix
} from '@zumibot/shared/allowRules'
import type { ModelSpends } from '@zumibot/shared/usageReport'
import { engineChatModel, isCommandModel, modelFits, turnModel } from '@zumibot/shared/chatModel'
import {
  DEFAULT_EFFORT,
  effortFits,
  engineChatEffort,
  engineChatMode,
  modeFits,
  runMode,
  type ChatMode,
  type Effort
} from '@zumibot/shared/chatRun'
import { turnOutcome } from '@zumibot/shared/turnReply'
import type { RunCost } from '../usage/runCost'
import type { FileChange } from '@zumibot/shared/files'
import { FileTracker } from '../files/fileChanges'
import type { SnapshotStore } from '../files/snapshotStore'
import { CleanPoint } from '../btw/cleanPoint'
import type { TodoService } from '../todos/todoService'
import type { TodoOwner, TodoTurn } from '../todos/todoIpc'
import type { DispatchService } from '../dispatch/dispatchService'
import type { DispatchRecorder } from '../dispatch/dispatchRecorder'
import { TODO_SYSTEM, todoLabel, withTrailingText } from '../todos/todoPrompt'
import { TASK_QUESTIONS_DENIED } from '../todos/taskPrompt'
import type { VaultOwner, VaultTurn } from '../vault/vaultIpc'
import type { VaultApprovals } from '../vault/vaultApprovals'
import { FILL_TOOL, isFillField, type VaultApprovalRequest } from '@zumibot/shared/vault'
import { VAULT_SYSTEM } from '../vault/vaultPrompt'
import { vaultRowResult } from '../vault/vaultTools'
import { DeltaScrubber, scrubEvent, scrubText, scrubValue } from '../vault/scrub'
import { isAskTool } from '@zumibot/shared/agentAsk'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AskOwner, AskTurn } from '../asks/askIpc'
import { SCREEN_TOOL_NAME, type ScreenRequest } from '@zumibot/shared/screen'
import type { ScreenOwner } from '../screen/screenRequests'
import type { ScreenTurn } from '../screen/screenIpc'
import type { ScreenTurns } from '../screen/screenApplication'
import { SCREEN_SYSTEM } from '../screen/screenPrompt'
import type { InputRequest } from '@zumibot/shared/terminalInput'
import type { InputTurns } from '../terminalInput/inputApplication'
import type { InputTurn } from '../terminalInput/inputIpc'
import { INPUT_SYSTEM } from '../terminalInput/inputPrompt'
import { screenRowResult } from '../screen/screenRow'
import { TAB_SERVER, type TabRequest } from '@zumibot/shared/webTab'
import type { TabTurn, TabTurns } from '../webtab/tabApplication'
import { tabRowResult } from '../webtab/tabTools'
import { automationTool, confirmOnly, WRITE_REFUSED } from '@zumibot/shared/automations'
import type { StepRule } from '@zumibot/shared/workflows'
import { stepRuleFits, stepRuleRefused, withStepRule } from '@zumibot/shared/stepRules'
import { stepRuleOf, stepRulesAllow } from '../workflows/stepRules'
import type { AutomationTurn } from '../automations/automationIpc'
import type { AutomationOwner } from '../automations/automationService'
import type { ProcessOwner, ProcessTurn } from '../processes/processIpc'
import { PROCESS_SYSTEM, RUN_SYSTEM } from '../processes/processPrompt'
import { MINIAPP_SYSTEM } from '../miniapps/miniAppPrompt'
import { WHITEBOARD_SYSTEM } from '@zumibot/shared/whiteboard'
import type { MemoryBridgeTurn } from '../memory/memoryIpc'
import { memorySystem } from '../memory/memoryPrompt'
import type { MemoryToolOwner } from '../memory/memoryToolService'
import type { RecallOwner, RecallTurn } from '../recall/recallIpc'
import { recallSystem } from '../recall/recallPrompt'
import { RECALL_TOOL_PREFIX, type RecallScope } from '@zumibot/shared/recall'
import { PROCESS_START_TOOL, PROCESS_TOOL_PREFIX } from '../processes/processTools'
import {
  MINIAPP_GET_TOOL,
  MINIAPP_LIST_TOOL,
  MINIAPP_PROBE_REFUSAL,
  MINIAPP_CREATE_TOOL,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_SET_REFRESH_TOOL,
  MINIAPP_UPDATE_TOOL,
  createdMiniAppId,
  isMiniAppConfirmOnly,
  type MiniAppTouch
} from '@zumibot/shared/miniApps'
import type { MiniAppOwner, MiniAppTurn } from '../miniapps/miniAppIpc'
import { PROCESS_REFUSALS } from '@zumibot/shared/processes'
import { askedSystem, askSystem, PEER_QUESTIONS_DENIED, QUESTIONS_DENIED } from '../asks/askPrompt'
import { workflowSystem } from '../workflows/workflowPrompt'
import type { AskedOutcome } from '../asks/askService'
import { costSince, minusBaseline, type CostBaseline } from '../usage/costBaseline'
import type { ChatTmp } from './chatTmp'
import { PAUSE_BLOCK_CAP, PAUSE_MARKER, lostNote } from '@zumibot/shared/pause'
import { CONNECTORS_ALL_OFF, NO_OWN_MCP, NO_RUN_CONFIG, type AgentRunConfig, type OwnMcpSpecs } from '../extensions/agentRunConfig'
import {
  CONNECTOR_IDS,
  GUEST_CONNECTORS_OFF,
  connectorCallOf,
  isReadTool,
  offRefusal,
  unattendedRefusal,
  type ConnectorId
} from '@zumibot/shared/connectors'
import { EMBED_COPY } from '@zumibot/shared/embeds'
import type { EmbedRunSpec } from '../embeds/embedRun'
import { CAP_FLAG, capPausedText } from '@zumibot/shared/spendCaps'
import type { AuditSource } from '../audit/auditService'
import type { AuditTap } from '../audit/auditTap'
import type { AuditDecision, AuditRunKind } from '@zumibot/shared/audit'
import { hostAllowed, WEBFETCH_BLOCKED, type IsolationLevel } from '@zumibot/shared/isolation'
import { addDirsOf, type ContainerPlan, type RunIsolation, type RunPlace } from '../isolation/isolationService'
import { withNetBlocks, type ContainerRun } from '../isolation/containerRunner'
import { CHECK_FAILED_REASON, type AgyJudge } from '../agy/autoJudge'

/** The notice a landed pause adds: the cap's words when a spend cap asked it, else the user's own Paused. */
export const pausedText = (meta: Pick<ChatMeta, 'pauseCap'>): string =>
  meta.pauseCap ? capPausedText(meta.pauseCap) : NOTICE_TEXT.userPaused

export interface RunCostEvent {
  id: string
  chatId: string
  agent: string
  sessionId: string | null
  window: [number, number]
  cost: RunCost
}

/**
 * One request's price growth while a turn runs (spend caps): `attempt` keys the CLI attempt, so its exact cost replaces it.
 * message: the user message the turn answers (the newest at its start), so a routine run or a workflow step counts only its
 * own turns, never the user's in the same chat.
 */
export interface LiveSpend {
  chatId: string
  agent: string
  attempt: string
  usd: number
  message: string | null
  // A website visitor's turn: its spend goes to the embed's own caps, never to the agent's day (website-embed.md).
  embed?: true
}

export interface SideBase {
  bin: string
  cwd: string
  // The chat's effort rides along (another may write the cache again); the mode stays the server's, under the side run's own guard.
  args: {
    agentName: string
    model?: string
    effort?: Effort
    permissionMode: PermissionMode
    disallowedTools: string[]
    extraArgs: string[]
    appendSystemPrompt: string
    thinking?: boolean
    replayUser?: boolean // the main run's echo of steers: kept so the base mirrors it, dropped by every side run (sideArgs)
  }
  browser: boolean
  desktop?: boolean // absent: the agent's runs had no desktop part (not even the unavailable prompt)
  asks: boolean // the run had the ask bridge, so a side run joins one too (sideBrowser)
  processes?: true // the run had the process bridge, so a side run joins one too, for the same tool definitions
  recall?: true // the run had the recall bridge, likewise
  screen?: true // the run had the screen bridge, so a side run joins one too (its guard refuses the call), for the same tool definitions
  tmpDir: string | null // the main run's CLAUDE_CODE_TMPDIR: a side run must share it, or its tools would see other files
  active: boolean // retained spawn settings outlive the turn
  scrub?: ReadonlyMap<string, string> // the base agent's API key values and their labels: a side run's events and error pass through it
  // The agent's own servers' Vault values (`ZUMIBOT_MCP_VAULT_<n>`), which its --mcp-config in `args` names: the side run starts
  // the same servers. Granted API keys' values, so `scrub` already covers them. A Codex base has none.
  env?: Record<string, string>
  // With `env`: how many entries at the end of `args.disallowedTools` and `args.extraArgs` are the agent's own parts, which
  // refreshSideBase replaces when a value in `env` went stale.
  ownParts?: { disallowedTools: number; extraArgs: number }
  live: { session: string; at: string } | null
  start: { session: string; at: string } | null
  /**
   * A Codex agent's base: its side run forks this thread on Codex. Its point lives here alone (`live` and `start` stay null), so no
   * Claude fork ever reads a Codex thread id. `at` is the last completed turn (null: none yet, so the side run seeds a new thread).
   * `baseInstructions` leaves out the browser prompt, which the side turn brings, as `args.appendSystemPrompt` does.
   */
  codex?: { threadId: string; at: string | null; baseInstructions: string; model?: string }
  /**
   * An ACP-based agent's base (`agy`, `grok`, or `acp`): its side run always starts a new read-only ACP session seeded with
   * the visible chat (`start: { kind: 'new' }`, `readOnly: true`, no MCP bridges, never saved as the chat's session).
   */
  acp?: {
    engine: 'agy' | 'grok' | 'acp'
    args: string[]
    systemPrompt: string
    model?: string
    effort?: Effort
    /** Blocks every tool in the side run (Grok). A quiet watch goes without it: what it may read it reads, and a request ends it. */
    hookGuard?: AcpHookGuard
    /** Confirmed `acp.authEnv` key values (`acp` only; already checked against Vault grants and in `scrub`). */
    env?: Record<string, string>
    /** Non-empty when the chat's mode auto-approves writes: sideRun refuses with this fixed sentence. */
    autoWriteRefusal?: string
    signedOutText?: string
    modelFailedText?: (model: string) => string
  }
}

/** A watch cannot run for an agent whose isolation is on: side runs skip the sandbox and the container. */
export const PROBE_SANDBOXED = "Watches can't run for a sandboxed agent yet"

/** An agent's claude.ai connector view (tool prefix to connector, and the connectors that are off), for `probePermission`. */
export interface ProbeConnectors {
  prefixes: Readonly<Record<string, ConnectorId>>
  off: readonly ConnectorId[]
}

/** A side run's bridges as one turn. `servers` keeps each bridge turn's own spec, which a Codex side run configures. */
export type SideTurn = BrowserTurn & { servers?: McpServerSpec[] }

/** What ChatService needs of the twin: whether it weighs a chat's cards now, its decision, and the user's answers to learn from. */
export interface ChatTwin {
  holds(chatId: string): boolean
  /** Answers with the twin's mark, or only a mark (passed on), or null (off now: the card simply waits for the user). */
  decide(
    o: { chatId: string; agent: string; input: unknown; context: string },
    signal: AbortSignal
  ): Promise<{ answers: QuestionAnswers; mark: TwinMark } | { mark: TwinMark } | null>
  learn(agent: string, input: unknown, answers: QuestionAnswers): void
  /** An answer the twin gave that was never sent (the card closed, or it did not fit): not counted as answered. */
  dropped(entry: string, why: string): void
}

/** A card the twin was still weighing, closed some other way: its "thinking" line goes, or it would show for ever. */
const unthink = (i: ChatItem): ChatItem => {
  if (i.type !== 'approval' || i.twin?.state !== 'thinking') return i
  const { twin: _gone, ...rest } = i
  return rest
}

export interface ChatServiceDeps {
  store: ChatStore
  files: ChatFiles
  locate(): Promise<string | null>
  run(o: RunOptions): RunHandle
  push(p: ChatPush): void
  now(): number
  newId(): string
  permissionMode: PermissionMode
  disallowedToolsFor(agentName: string): string[]
  /** A refusal line for an AskUserQuestion call in this chat, or null to let it reach its card (autopilot.md). */
  questionGate?(chatId: string, input: unknown): string | null
  /** The user's twin (twin.md): weighs a question card before the user is told of it, and learns from the user's own answers. */
  twin?: ChatTwin
  /** A run's allow list for this chat: allow, deny with a line, or null for the usual approvals (autopilot.md). */
  toolGate?(chatId: string, toolName: string, input: unknown): { allow: true } | { allow: false; deny: string } | null
  /**
   * A website visitor's chat (`meta.embed`) runs on this spec instead of the agent's loadout: its folder, tools, guard and time
   * limit (core/embeds/embedRun.ts). Null, or absent: that chat's turns are refused, never run as a plain chat's.
   */
  embedRun?(chatId: string): Promise<EmbedRunSpec | null>
  // Read on every turn, so turning it on or off applies from each chat's next message.
  houseStyle?(): Promise<boolean>
  // Awaited before any spawn in the chat's folder: an archived chat's worktree may have been removed. A string is a notice for the
  // turn (the branch was made again); a throw is the turn's error text.
  ensureFolder?(chatId: string): Promise<string | null>
  // Whether this claude takes --thinking-display, asked per attempt (cached per binary); absent: never passed.
  thinkingDisplay?(bin: string): Promise<boolean>
  // Whether a cut may declare the turn it discards on this binary (--resume-drops-turn, `dropsTurnProbe.ts`), asked per attempt
  // like thinkingDisplay. Absent, or false: the cut goes unvalidated, exactly as it did before the flag existed.
  dropsTurn?(bin: string): Promise<boolean>
  // A Codex agent's skill by name in a folder (with its SKILL.md path), for the turn that runs a skill command; null = it is gone.
  codexSkill?(folder: string, agent: string, name: string): Promise<CodexSkillRef | null>
  browserTurns?: {
    profileId(agent: string, chatId: string): Promise<string | null>
    create(owner: BrowserOwner, onHandoff: (handoff: BrowserHandoff) => Promise<void>, o?: { proof?: string }): Promise<BrowserTurn>
  }
  // Computer use, opt-in per agent: planned once per logical turn, a fresh desktop turn (capability) per CLI attempt.
  desktopTurns?: {
    plan(agent: string, chatId: string): Promise<DesktopPlan>
    create(owner: DesktopOwner, onHandoff: (handoff: DesktopHandoff) => Promise<void>, o?: DesktopTurnOptions): Promise<DesktopTurn>
  }
  // "Allow always for this agent": read on every permission request, so a rule added in one chat applies in all.
  // addCli is awaited: the user's Allow must be stored before the continue message goes out; add is fire-and-forget for cards.
  agentRules?: {
    has(agent: string, key: string): boolean
    add(agent: string, rule: AgentRule): void
    cli(agent: string): string[]
    addCli(agent: string, rule: string): Promise<void>
  }
  // "Allow for this workflow step" on a Room step's room: the rule to keep on the room's meta. A throw never reaches the turn.
  onStepRule?(chatId: string, rule: StepRule): void
  // The one "run ended" signal for single turns and group rooms: both release their claim here.
  onIdle?(chatId: string): void
  // Picked elements follow an edit or a resend to the new version of their message (see PickService.rebind). A throw never reaches the turn.
  picks?: Pick<PickService, 'rebind'>
  // Usage hooks: a failure in them never reaches the turn.
  onRunCost?(e: RunCostEvent): void
  acpCostBaseline?(chatId: string, agent: string, sessionId: string): Promise<number | null>
  // A resumed run's result totals include the session's earlier runs; this reads them, so only the run's own cost is reported.
  costBaseline?: CostBaseline
  // The agent's `autoCompactWindow`: the CLI applies the frontmatter key to subagents only, so the run gets it as env.
  compactWindow?(agent: string): Promise<number | null>
  // The line every agent's turn opens with (acknowledge.ts), else null: failed or too slow. A steer gets one too, with
  // `earlier` the turn's own message. Not awaited by the turn, and dropped once the turn ends: after the reply it would say nothing.
  // lastReply: the agent's last reply before the message (lastReplyOf), so a short answer reads as the pick it is.
  acknowledge?(o: {
    chatId: string
    agent: string
    user: UserItem
    lastReply: string
    todos: boolean
    signal: AbortSignal
    earlier?: UserItem
  }): Promise<string | null>
  // The agent's own servers, plugins, skills and hooks (its file's extension keys), read per attempt like compactWindow, for every
  // Claude run of it: main, room member, Compact, and through the side base its side runs. Never a Codex agent's.
  agentRunConfig?(agent: string): Promise<AgentRunConfig>
  // The agent's own inline `mcpServers` for non-Claude engines (Codex, Antigravity, Grok, ACP). Absent: none added.
  agentOwnMcp?(agent: string): Promise<OwnMcpSpecs>
  // Whether a connector's Remember switch is on, read per request and per answer: remembered approvals reach its writes only while it is. Absent: off.
  connectorRemembers?(id: ConnectorId): boolean
  // Every saved context of a request (a real one, never a side run's): keep warm times its pings from it.
  onContext?(chatId: string, agent: string, c: ContextUse): void
  // The chat's own CLI temp folder (CLAUDE_CODE_TMPDIR), so an agent's working files outlive a reboot. Env only: no prompt changes.
  tmp?: Pick<ChatTmp, 'ensure' | 'pauseFlagOf'>
  // The pause hook's --settings (pauseSettings.ts), added to every main run with the chat's flag path in env. Needs `tmp`, which
  // holds the flag. Absent: runs are as before, and a Pause is refused (canPause), since nothing would stop new tool calls.
  pauseHook?: { settings: string }
  // The vault guard's --settings (vaultGuard.ts): deny rules and a Bash hook keeping agents off the vault's files. Added to every
  // main run next to the pause hook; side runs and Compact keep their settings. Settings never enter the prompt, so the cache prefix holds.
  vaultGuard?: string
  // The audit log (core/audit/): every tool call of every run but a Compact gets a record, with the branch that decided it.
  audit?: AuditSource
  // Agent isolation (core/isolation/): a sandboxed agent's runs get the sandbox's --settings, or are refused where it cannot run.
  // Absent, or an agent set Off: the run is exactly as before.
  isolation?: { levelOf(agent: string): IsolationLevel; runFor(agent: string, place: RunPlace): Promise<RunIsolation> }
  // The same guard for Codex (codexHooks.ts): hooks on every Codex main run, never a Compact, while the vaultKeys cap is on. The
  // agent's API keys reach a Codex run only beside them; absent or empty, Codex runs get no keys (fail closed).
  codexVaultHooks?: CodexHook[]
  // The pause hook for Codex, from the same entry as `pauseHook` (app.ts builds both or neither): on every Codex main run while
  // the pause cap is on, trusted and checked with the vault's hooks. Absent, a Codex chat's Pause is refused (canPause).
  codexPauseHook?: CodexHook
  // The agent file's `model:` as written (null = inherit): a command's model is weighed against it (chatModel.ts).
  agentModel?(agent: string): Promise<string | null>
  /** The agent command an ask from another agent runs ("/card make one", written anywhere in it); absent: the ask is plain text. */
  askCommand?(chatId: string, text: string): Promise<SentCommand | undefined>
  onRunWithoutCost?(chatId: string, sessionId: string | null, agent: string): void // the attempt ended with no cost-bearing result
  // Spend caps: each request's price growth as it streams, and the attempt's end, which drops its estimate (its exact cost, if any,
  // went to onRunCost before). A throw in either never reaches the turn.
  spend?: { live(e: LiveSpend): void; ended(attempt: string): void }
  // Mission Control's cost of the turn running now: start and end once per agent turn (never Compact), live and exact beside the
  // spend calls. A throw in any never reaches the turn.
  turnCost?: Pick<TurnCosts, 'start' | 'live' | 'exact' | 'end'>
  // The time-left hint: start and end once per agent turn (never Compact), tool per tool item. A throw never reaches the turn.
  turnTimes?: Pick<TurnTimes, 'start' | 'tool' | 'end'>
  // Jev's guess of a pending call's risk, shown on its card. Only a hint: nothing answers a request on it.
  approvalRisk?(
    chatId: string,
    r: { toolName: string; input: unknown; description: string | null; reason: string | null }
  ): Promise<ApprovalRisk | null>
  /** Antigravity's Auto (autoJudge.ts): answers an agy request in Auto, safe ones at once. Absent: every request is a card. */
  agyJudge?: AgyJudge
  // Once per agent turn, after its items are saved. Never for Compact. A throw in it never reaches the turn.
  onTurnEnd?(e: TurnEnd): void
  // Agent memory. begin runs once per turn (never for Compact) with the name the CLI is spawned with; end runs once after
  // the items are saved, even when the turn throws. A throw in either never reaches the turn.
  memory?: {
    begin(agent: string): Promise<{ dir: string; note: string; index: string } | null>
    /** The memory tools of one attempt, for an engine with no memory of its own. */
    tools(owner: MemoryToolOwner): MemoryBridgeTurn
    end(agent: string, touched: boolean): void
  }
  // Whole-file copies of what Edit/Write changed, with the fstat-checked read that finds a subagent's edited file. Both, or nothing is tracked.
  snapshots?: Pick<SnapshotStore, 'put' | 'read'>
  readFile?(path: string): Promise<Buffer>
  // The chat's to-do list (state note, the reply's touch, seen marks) and the per-attempt MCP bridge the agent changes it through.
  // Bookkeeping only, like memory: a throw in any of them never reaches the turn.
  todos?: Pick<TodoService, 'note' | 'markSeen' | 'touch' | 'settle' | 'endTurn'>
  /** Records what the subagents a turn dispatches do, for the Dispatched agents panel. */
  dispatch?: Pick<DispatchService, 'begin' | 'finish'>
  todoTurns?: { create(owner: TodoOwner): TodoTurn }
  // On every run of every agent, whatever it is granted, so the tool definitions and the prompt prefix never depend on the vault.
  vaultTurns?: { create(owner: VaultOwner): VaultTurn }
  // A card's first-use approval: each attempt registers the callback that turns its requests into chat cards (same id as the browser turn's).
  vaultApprovals?: Pick<VaultApprovals, 'registerTurn'>
  // The agent's API keys as env vars (main runs only, read per attempt) and what each value is scrubbed to in everything a run stores or shows.
  vaultEnv?(agent: string): { env: Record<string, string>; scrub: Map<string, string> }
  // A browser_fill_from_vault row names its item: the name of the item with that id, only when it is granted to the agent.
  vaultItemName?(id: string, agent: string): string | null
  // Agent asks, for single chats only (never a room member or Zumi Bot): the per-attempt `ask` bridge and the agents
  // the system prompt lists. askEnd forgets a turn's ask counts once it is over; a throw in it never reaches the turn.
  askTurns?: { create(owner: AskOwner): AskTurn }
  askRoster?(agent: string): Promise<{ name: string; description: string }[]>
  askEnd?(turn: string): void
  // The screen bridge (docs/architecture/screen-share.md): on every attempt of a run the user drives (single chat or room member,
  // an engine with `bridges`, never Zumi Bot, a routine or workflow, an asked run or a Compact). Each attempt registers the callback
  // that turns its looks into chat cards. screenStopChat ends the chat's pending looks as stopped, where its running state ends.
  screenTurns?: ScreenTurns
  screenStopChat?(chatId: string): void
  // The tab beside Chrome's side panel (docs/architecture/chrome-extension.md): only for a run the user drives whose message came with one.
  tabTurns?: TabTurns
  // Terminal input (docs/architecture/terminal-input.md): askpass and BROWSER helper env on every attempt of a Claude run the
  // user drives, never a sandboxed or contained one. Each attempt registers the callback that turns its prompts into chat cards.
  inputTurns?: InputTurns
  inputStopChat?(chatId: string): void
  // Zumi Bot's routine and workflow tools: on every main run of Zumi Bot's (never another agent's or a Compact) and
  // its side runs. `side` leaves out the delete ask rules, since a side run keeps its settings byte for byte.
  automationTurns?: { create(owner: AutomationOwner, o?: { side?: true }): AutomationTurn }
  // Background processes: on every main run of an agent whose engine has the `processes` cap (never Compact), and its side runs,
  // whose bridge refuses every call. `start` gets the card through the bridge's ask rule; the rest are this chat's own.
  processTurns?: { create(owner: ProcessOwner): ProcessTurn }
  // Hive recall: only on runs of an agent whose `recall:` is on (read once per turn, by the spawned agent's name), and their side
  // runs, whose bridge refuses every call. The scope is the bridge's to check per call; here it only decides the tools and the paragraph.
  recallTurns?: { create(owner: RecallOwner): RecallTurn; scopeOf(agent: string): Promise<RecallScope | null> }
  // Pinned Mini-Apps MCP bridge (`zumibot_miniapps`): list, get, set_data (auto-allowed for creator chat/agent), update (always asks).
  miniAppTurns?: {
    create(owner: MiniAppOwner): MiniAppTurn
    ownedAppIds(chatId: string, agent: string): Promise<Set<string>>
    /** What the turn did to the pinned apps, dropped once read; absent where nothing records it. */
    takeTouch?(turn: string): MiniAppTouch | null
  }
  // Opt-in per-agent + shared semantic memory RAG (Mem0 / CortexDB) injected before regular chat turns (off by default).
  semanticRecall?: { recallNote(chatId: string, agentName: string, userText: string): Promise<string | null> }
  /** Settings > Voice's effort for the voice chat when it has none of its own. Absent: Medium, as any chat. */
  voiceEffort?: () => Effort
  // Opt-in per-agent Mem0 MCP bridge attached to Claude/Codex runs when enabled in Settings (off by default).
  mem0Turns?: { create(agentName: string): Mem0Turn | null }
  // The agent's engine, read per turn, so a provider change applies from each chat's next message. Absent: every agent is Claude's.
  engineOf?(agent: string): Promise<Engine>
  // What each engine can do (default engineCaps). Rewinds, Compact, side questions, the Files panel and question cards read it, so
  // a flag a later probe turns off brings back that feature's Phase 1 behaviour; a test forces one off through it.
  caps?(engine: Engine): EngineCaps
  /**
   * A second Claude adapter in place of the CLI runner (the `ZUMIBOT_CLAUDE_SDK` dev hook: the Claude Agent SDK, see
   * docs/architecture/engines.md). Built with this service's own `caps` and `locate`, so only how a turn is spawned differs.
   * Absent: every Claude turn goes through `run` above, as it always has.
   */
  claudeEngine?(d: { caps(): EngineCaps; locate(): Promise<string | null> }): EngineAdapter<ClaudeTurnConfig>
  // Codex agents' runs (one `codex app-server` per attempt). definitionOf is the agent file's body and model, read per attempt.
  codex?: {
    locate(): Promise<string | null>
    run(o: CodexRunOptions): RunHandle
    definitionOf(agent: string): Promise<{ body: string; model: string | null } | null>
  }
  // Native Antigravity CLI (`agy acp`) runs. definitionOf is the agent file's body and model, read per attempt.
  agy?: {
    locate(): Promise<string | null>
    run(o: AcpRunOptions): RunHandle
    definitionOf(agent: string): Promise<{ body: string; model: string | null } | null>
  }
  // Native Grok Build CLI (`grok agent stdio`) runs. definitionOf is the agent file's body and model, read per attempt.
  grok?: {
    locate(): Promise<string | null>
    run(o: AcpRunOptions): RunHandle
    definitionOf(agent: string): Promise<{ body: string; model: string | null } | null>
    /** Its guard hooks (grokGuard.ts). Absent or null (Windows), its runs have none and get no API keys. */
    guards?: { vault: AcpHookGuard | null; side: AcpHookGuard } | null
  }
  // ACP agents' runs (one agent process per attempt, see docs/architecture/protocol-engines.md). Each attempt reads the agent
  // file's provider, body and launch (`acp:`, null when absent or unreadable), runs it only when the file is still an ACP agent
  // and `trust` says it is the launch confirmed in Agent Studio on this machine, and spawns the command `locate` finds on the run
  // env's PATH. Absent: an ACP agent never runs.
  acp?: {
    definitionOf(agent: string): Promise<{ provider: Provider | null; body: string; launch: AcpLaunch | null } | null>
    trust(agent: string, launch: AcpLaunch): LaunchCheck
    locate(command: string): Promise<string | null>
    run(o: AcpRunOptions): RunHandle
  }
  // Remote (AG-UI) agents' runs (one HTTPS request per run, see docs/architecture/protocol-engines.md). Each attempt reads the
  // agent file's provider and launch (`agui:`, null when absent or unreadable) and runs it only when the file is still a remote
  // agent and `trust` says it is the launch confirmed in Agent Studio on this machine. `allowLocal` is the dev hook (devEnv),
  // never on in production. `thread` keeps `chats/<id>.agui.json`. Absent: a remote agent never runs.
  agui?: {
    definitionOf(agent: string): Promise<{ provider: Provider | null; launch: AguiLaunch | null } | null>
    trust(agent: string, launch: AguiLaunch): LaunchCheck
    allowLocal: boolean
    run(o: AguiRunOptions): RunHandle
    thread: { load(chatId: string): Promise<AguiThread | null>; save(chatId: string, t: AguiThread): Promise<void> }
  }
  // Local agents' runs (local-models.md): the Claude CLI on a model of this machine. definitionOf reads the agent file per attempt,
  // null once it is no longer a Local agent's. Absent: a Local agent never runs, and never falls back to a Claude run.
  local?: Omit<LocalEngineDeps, 'caps'> & { definitionOf(agent: string): Promise<LocalDefinition | null> }
}

/** Shown when a cut run's `init` reports the session it resumed: the CLI ignored --fork-session. A Codex run says CODEX_REFUSALS.forkIgnored. */
export const FORK_IGNORED = (version: string | undefined): string =>
  `Claude Code${version ? ` ${version}` : ''} ignored --fork-session, so this reply was stopped before it could change an earlier version's memory. Edit, Resend, Fork and switching versions need an update for this Claude Code version.`

export const NOTHING_TO_COMPACT = 'Nothing to compact yet: the agent has no session.'
/** Shown when an emulated compaction tries to resume a session the agent no longer has. */
/** Shown when an emulated compaction completes with no summary text, leaving the existing session untouched. */
export const COMPACT_EMPTY = 'The agent returned an empty summary, so the chat was not compacted.'
/** A pick by hand naming a model the chat's engine does not run (a Claude name for Codex, or the other way round). */
export const MODEL_REFUSED = "That model is not one this chat's agent can run"

const sameAcpOffer = (a: AcpSessionOffer | undefined, b: AcpSessionOffer): boolean =>
  a !== undefined &&
  a.models.length === b.models.length &&
  a.efforts.length === b.efforts.length &&
  a.models.every((m, i) => m.id === b.models[i].id && m.name === b.models[i].name) &&
  a.efforts.every((e, i) => e === b.efforts[i])
/** A mode the chat's engine has no form of (Plan or Accept edits on Codex). */
export const MODE_REFUSED = "That mode is not one this chat's agent can run"
/** Allow on a row Auto mode did not refuse (or that is not Bash, or sits in a chat no person reads). */
export const NOT_ALLOWABLE = 'This call was not refused by Auto mode, so a rule cannot help'
/** Allow while a reply runs: it would race the running turn's own item list. */
export const CHAT_BUSY = 'Wait for the reply to finish'
export const ALREADY_ALLOWED = 'This call was already allowed'
const ALLOW_COUNT = 'Pick between 1 and 10 commands or folders to allow'
const MAX_ALLOW = 10
/** An effort for a Codex chat, which has none (chatRun.ts). */
export const EFFORT_REFUSED = "This chat's agent has no effort setting"

// The browser surface also covers the to-do, vault, ask and automation bridges: a side run's `browser` env is the merged env of
// all five (sideBrowser), and the main run gives those values the same label.
const PRIVATE_ENV = {
  browser: [
    'ZUMIBOT_BROWSER_CAPABILITY',
    'ZUMIBOT_BROWSER_IPC',
    'ZUMIBOT_TODOS_CAPABILITY',
    'ZUMIBOT_TODOS_IPC',
    'ZUMIBOT_VAULT_CAPABILITY',
    'ZUMIBOT_VAULT_IPC',
    'ZUMIBOT_ASKS_CAPABILITY',
    'ZUMIBOT_ASKS_IPC',
    'ZUMIBOT_SCREEN_CAPABILITY',
    'ZUMIBOT_SCREEN_IPC',
    'ZUMIBOT_TAB_CAPABILITY',
    'ZUMIBOT_TAB_IPC',
    'ZUMIBOT_AUTOMATIONS_CAPABILITY',
    'ZUMIBOT_AUTOMATIONS_IPC',
    'ZUMIBOT_RECALL_CAPABILITY',
    'ZUMIBOT_RECALL_IPC',
    'ZUMIBOT_MEMORY_CAPABILITY',
    'ZUMIBOT_MEMORY_IPC'
  ],
  desktop: ['ZUMIBOT_DESKTOP_CAPABILITY', 'ZUMIBOT_DESKTOP_IPC', 'ZUMIBOT_COMPUTER_CAPABILITY', 'ZUMIBOT_COMPUTER_IPC']
} as const
/** Notes a turn's capability and IPC path, which no error text a run stores (a chat item, a side answer) may carry. */
/** A contained run's own --settings: fetches reach ZumiBot (the network list), WebSearch off unless allowed, Bash per the choice. */
export function containerRunSettings(iso: { autoBash: boolean; webSearch?: boolean }): Record<string, unknown> {
  return {
    permissions: { ask: ['WebFetch'], ...(iso.webSearch ? {} : { deny: ['WebSearch'] }), ...(iso.autoBash ? { allow: ['Bash'] } : {}) }
  }
}

const stringEnv = (env: NodeJS.ProcessEnv | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(env ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'))

export function notePrivateValues(values: Map<string, string>, surface: 'browser' | 'desktop', env: NodeJS.ProcessEnv): void {
  for (const key of PRIVATE_ENV[surface]) {
    const value = env[key]
    if (value) values.set(value, `[private ${surface} value]`)
  }
}
export function redactPrivate(text: string, values: ReadonlyMap<string, string>): string {
  return scrubText(text, values)
}

/** The CLI's own command; the note says what the summary must keep, on one line. */
export function compactPrompt(note: string): string {
  const keep = note.replace(/\s+/g, ' ').trim()
  return keep === '' ? '/compact' : `/compact ${keep}`
}

/** The window of the model that spoke; the only one reported when the model is unknown. */
function windowOf(windows: Record<string, number>, model: string | null): number | undefined {
  const all = Object.entries(windows)
  if (model !== null) return (all.find(([k]) => k === model) ?? all.find(([k]) => k.startsWith(model)))?.[1]
  return all.length === 1 ? all[0][1] : undefined
}

/** What a Local run takes from its agent's file. */
export interface LocalDefinition {
  description: string
  body: string
  model: string | null
  tools: LocalTools
  context: number | null
}

const CLI_NOT_FOUND = 'Claude CLI not found. Set its path in the banner at the top of the window.'
// Each engine's own fixed sentences, so a new engine must write its own rather than inherit Claude's. The ACP sentence names the
// agent's own command, since every ACP agent has one.
function notFoundText(engine: Engine, command: string): string {
  switch (engine) {
    case 'claude':
    case 'local': // the same CLI
      return CLI_NOT_FOUND
    case 'codex':
      return CODEX_REFUSALS.notFound
    case 'agy':
      return AGY_REFUSALS.notFound
    case 'grok':
      return GROK_REFUSALS.notFound
    case 'acp':
      return ACP_TEXT.notFound(command)
    // Nothing to install for a remote agent: what it lacks is an endpoint to call.
    case 'ag-ui':
      return AGUI_TEXT.noEndpoint
    default:
      return assertNever(engine)
  }
}
// ACP's and AG-UI's are never reached: without `rewind` a cut point reseeds instead (agentTurn), so neither runs a cut run.
export const FORK_IGNORED_TEXT: Record<Engine, (version: string | undefined) => string> = {
  claude: FORK_IGNORED,
  codex: CODEX_REFUSALS.forkIgnored,
  agy: () => ACP_TEXT.forkIgnored,
  grok: () => ACP_TEXT.forkIgnored,
  acp: () => ACP_TEXT.forkIgnored,
  'ag-ui': () => AGUI_TEXT.forkIgnored,
  local: FORK_IGNORED
}
/**
 * Whether a planned reseed (Edit, Resend, Fork, a version switch, a `seed` next) is news the chat tells (`expired`). A remote
 * agent's every run sends the whole visible history, so its new thread keeps every message the chat shows. What it drops is the
 * server's own: the new thread starts with state `{}` and nothing open (Rulings 3), so a server that kept state or history per
 * thread starts over, which the chat cannot show either way. A Record, so a new engine decides.
 */
const RESEED_IS_NEWS: Record<Engine, boolean> = { claude: true, codex: true, agy: true, grok: true, acp: true, 'ag-ui': false, local: true }
/**
 * How each engine compacts: Claude and Codex have native compaction (`/compact`, `thread/compact/start`); Antigravity,
 * Grok, ACP and AG-UI emulate it with a summarization turn whose summary seeds the next session.
 */
const COMPACT_MODE: Record<Engine, 'native' | 'emulated'> = {
  claude: 'native',
  codex: 'native',
  agy: 'emulated',
  grok: 'emulated',
  acp: 'emulated',
  'ag-ui': 'emulated',
  local: 'native'
}
export const isEmulatedCompact = (engine: Engine): boolean => COMPACT_MODE[engine] === 'emulated'
/**
 * The summary turn runs in a session of its own, seeded from the visible history, as `/btw` does: the chat's own session may hold
 * "always allow" grants the agent would act on without asking. AG-UI has no session to keep out of (every run sends the history).
 */
export const compactsFresh = (engine: Engine): boolean => isEmulatedCompact(engine) && engine !== 'ag-ui'
/**
 * How Pause stops a run. Claude and Codex block the next tool with a hook and wrap up. The others have no hook, so the
 * server cancels the run it owns. A Record, so a new engine decides instead of falling through as "not Codex".
 */
const PAUSE_CANCELS: Record<Engine, boolean> = {
  claude: false,
  codex: false,
  agy: true,
  grok: true,
  acp: true,
  'ag-ui': true,
  local: false
}

const keptCompact = (compact: CompactSummary | undefined, items: readonly ChatItem[]): CompactSummary | undefined =>
  compact !== undefined && (compact.after === null || items.some((i) => i.id === compact.after)) ? compact : undefined

export const keptGroupCompact = (
  compact: Record<string, CompactSummary> | undefined,
  items: readonly ChatItem[]
): Record<string, CompactSummary> | undefined => {
  if (!compact) return undefined
  const out = Object.fromEntries(Object.entries(compact).filter(([, c]) => c.after === null || items.some((i) => i.id === c.after)))
  return Object.keys(out).length > 0 ? out : undefined
}
/** The engine a side base runs on: Codex, an ACP-based engine (`agy`, `grok`, `acp`), or Claude. */
export const sideBaseEngine = (base: Pick<SideBase, 'codex' | 'acp'>): Engine =>
  base.codex !== undefined ? 'codex' : base.acp !== undefined ? base.acp.engine : 'claude'
const tabTool = (name: string) => name.startsWith(`mcp__${TAB_SERVER}__`)
const browserTool = (name: string) => name.startsWith('mcp__zumibot_browser__')
// Unlike browser calls, a desktop call is shown as it is (a click is meaningless to approve unseen); only its result,
// which may hold a screenshot, is replaced (own desktop and host "My computer" alike).
const desktopTool = (name: string) => name.startsWith('mcp__zumibot_desktop__') || isHostDesktopTool(name)
const MINIAPP_GATED_TOOLS = new Set<string>([MINIAPP_CREATE_TOOL, MINIAPP_SET_DATA_TOOL, MINIAPP_UPDATE_TOOL, MINIAPP_SET_REFRESH_TOOL])
const DESKTOP_ACTION_SET = new Set<string>(DESKTOP_ASK_RULES)
/** How a dispatched subagent's tool is stored: browser, desktop and vault_items calls the way chat items store them. */
export const privateToolOf = (name: string): 'browser' | 'desktop' | 'vault' | 'screen' | 'tab' | null =>
  browserTool(name)
    ? 'browser'
    : desktopTool(name)
      ? 'desktop'
      : name === VAULT_ITEMS_TOOL
        ? 'vault'
        : name === SCREEN_TOOL_NAME
          ? 'screen'
          : tabTool(name)
            ? 'tab'
            : null
const noDesktopTurn = (): DesktopTurn => ({ args: [], mcp: NO_MCP, env: {}, prompt: desktopUnavailablePrompt, dispose: async () => {} })
// The risk hint goes to an outside service: typed text (passwords slip in) leaves as its length only. The card shows it all.
function riskInput(toolName: string, input: unknown): unknown {
  return hideTypedText(toolName, input)
}
// A fill row tells the user why it failed when the reason is theirs to act on; any other failure keeps the fixed line.
const FILL_REASONS: Record<string, string> = {
  wrong_site: 'wrong site',
  denied: 'denied',
  not_allowed: 'not allowed',
  insecure_site: 'insecure site',
  wrong_field_type: 'wrong field type'
}
function fillResultLine(content: string, isError: boolean): string {
  if (!isError) return 'Browser command completed.'
  let code: unknown
  try {
    code = (JSON.parse(content) as { code?: unknown } | null)?.code
  } catch {
    /* Not the bridge's JSON: the fixed line. */
  }
  return typeof code === 'string' && Object.hasOwn(FILL_REASONS, code)
    ? `Browser command failed: ${FILL_REASONS[code]}.`
    : 'Browser command failed.'
}
const todoTool = (name: string) => name.startsWith('mcp__zumibot_todos__')
const vaultTool = (name: string) => name.startsWith('mcp__zumibot_vault__')
const VAULT_ITEMS_TOOL = 'mcp__zumibot_vault__vault_items'
const noBrowserTurn = (): BrowserTurn => ({
  args: ['--no-chrome'],
  mcp: NO_MCP,
  env: {},
  prompt:
    'The agent browser is unavailable. Continue text work; do not open a system browser or use another browser service as a fallback.',
  dispose: async () => {}
})
// A Codex thread's servers come from each bridge turn's own spec. NO_MCP (no bridge of its own) has no command, and a dot in a
// name would split Codex's dotted `mcp_servers.<name>` config key.
export const codexServers = (specs: (McpServerSpec | undefined)[]): McpServerSpec[] =>
  specs.filter((s): s is McpServerSpec => s !== undefined && s.name !== '' && s.command !== '' && !s.name.includes('.'))
// A running Codex turn's side point: the turn it started from, the last completed one, since Codex names a turn only as it ends.
const codexPoint = (p: { session: string; at: string } | null): { threadId: string; at: string | null } =>
  p ? { threadId: p.session, at: p.at } : { threadId: '', at: null }

/** One CLI turn in progress: its process and the approvals waiting on it. */
export interface TurnSlot {
  readonly agent: string | null // the turn's author, read each time so a rename mid-turn follows
  handle: RunHandle | null
  // Approval requests waiting for the user, by CLI request id; the turn installs `answer`.
  // shown: the input with vault values scrubbed, the copy a stored rule or a risk hint may hold; the raw input is what the CLI is answered with.
  // onceOnly: asked every time with Allow once and Deny only (an ACP call no rule may hold), so any allow is kept as Allow once.
  pending: Map<
    string,
    {
      toolName: string
      input: unknown
      shown?: unknown
      onceOnly?: true
      connector?: ConnectorId
      // withdraw: the call was given up, which its row tells by ending while the card still waits (`row`, only when it is surely its own).
      bridge?: { resolve: (verdict: BridgeApprovalVerdict, decision: AuditDecision) => void; row: string | null; withdraw: () => void }
    }
  >
  // Pending browser and desktop handoff cards: both count as waiting, like a pending approval.
  browserPending: Set<string>
  // Pending vault approval cards: they count as waiting too, like a pending approval.
  vaultPending: Set<string>
  // Pending screen look cards: they count as waiting too.
  screenPending: Set<string>
  // Pending cards for the use of a tab: they count as waiting too.
  tabPending: Set<string>
  // Pending terminal input cards (a sudo password): they count as waiting too.
  inputPending: Set<string>
  // Question cards the twin is still weighing: in `pending` (the user may answer them), but not counted, so nobody is told yet.
  twinHeld: Map<string, AbortController>
  disposeBrowser: (() => Promise<void>) | null
  disposeDesktop: (() => Promise<void>) | null
  answer: ((requestId: string, decision: ApprovalDecision) => void) | null
  // A question card's own reply path: null = Skip. Distinct from `answer` because a question needs answers, not a decision.
  answerQuestions: ((requestId: string, answers: QuestionAnswers | null, twin?: TwinMark) => void) | null
  // A plan card's own reply path: approve, or send it back (Keep planning) with optional feedback.
  answerPlan: ((requestId: string, approve: boolean, feedback: string | null) => void) | null
  // Called by stop() before the CLI is told to stop, so the turn can note what was running at that moment.
  onStop?: () => void
  onPause?: () => void
  // A user message into this running turn (docs/architecture/mid-turn-messages.md); absent where the turn takes none.
  steer?: (task: QueuedTask) => Promise<boolean>
}

export interface Running {
  reason: 'stopped' | 'interrupted' | null
  done: Promise<void>
  // One per CLI turn in progress; a single chat has at most one. Stop reaches all of them.
  slots: Set<TurnSlot>
  // Called by stop(), so a caller can abort work that is not a CLI run.
  onStop: (() => void) | null
  // A website embed's spend cap asked the stop (stopForEmbedCap): the visitor's turn ends with the cap copy, not a Stop notice.
  embedCap?: true
}

const pendingOf = (r: Running) =>
  [...r.slots].reduce(
    (sum, s) =>
      sum +
      s.pending.size -
      [...s.twinHeld.keys()].filter((id) => s.pending.has(id)).length +
      s.browserPending.size +
      s.vaultPending.size +
      s.screenPending.size +
      s.tabPending.size +
      s.inputPending.size,
    0
  )

/** The chat's item list, shared by every writer of the chat while it runs. */
export interface ItemsRef {
  get(): ChatItem[]
  set(items: ChatItem[]): void
}

/** One agent's turn: what to run and how to record it. */
export interface TurnSpec {
  agentName: string
  model?: string // passed as --model; absent = the agent file's own
  permissionMode?: ChatMode // the chat's own mode, one its engine runs (engineChatMode); absent = the server's
  effort?: Effort // reasoning effort for engines with effort support (engineChatEffort: Claude --effort, Antigravity thought_level); absent = Medium
  sessionId: string | null
  prompt: UserContent // stdin for the CLI
  seedPrompt(history: ChatItem[]): UserContent // stdin when the session expired; history is the item list the turn started with
  extraArgs: string[]
  systemPrompt?: string // appended to the agent's own system prompt
  handoff?: RoomHandoff // a continued single chat's note (Continue with…), right after systemPrompt on every turn
  disallowedTools: string[]
  author?: string // stamped as `agent` on assistant, tool and approval items, and on live pushes; read as each is added
  /**
   * Stamped as `turn` on every item the turn adds. Required for turns that share a claim (group members working side
   * by side): two CLIs can reuse an approval request id, and the guard that keeps a turn to its own cards (`ownCard`)
   * tells them apart by this id.
   */
  turnId?: string
  allowScope: string // key for "Allow for this chat" memory
  saveSession(id: string | null): Promise<void>
  resumeAt?: string // resume `sessionId` only up to this entry, into a new session (a cut run); never a plain resume if it fails
  // With resumeAt: the prompt uuid of the turn the cut discards, so the CLI refuses a cut that would discard anything else.
  // Passed only on a binary that takes the flag (`dropsTurn`); without it the cut runs unvalidated, as every cut did before.
  resumeDrops?: string
  reseed?: boolean // skip the resume: start a fresh session from the history, with the expired notice
  freshStart?: boolean // the reseed is a routine's fresh start, so its notice says that instead of "expired"
  compactedStart?: boolean // the reseed follows an emulated Compact, so no "expired" notice is added
  compactSummary?: CompactSummary // latest emulated compact summary; used by AG-UI history and emulated compact retries
  onAnswered?(): void // called when the user answers (not Skips) a question card of this turn, or decides a plan card
  window?: number | null // the context window an earlier turn reported, shown until this turn's result reports it
  saveContext?(c: ContextUse): Promise<unknown>
  hadCompactedContext?: boolean // stored context has used: null; cleared if a real turn completes with no context report
  clearContext?(): Promise<unknown>
  setCompacting?(on: boolean): Promise<unknown>
  proof?: string // the proof this turn films (proof-reel.md): its browser gets the proof tools
  compact?: boolean // a /compact run: a session that is gone is an error, never a reseed (there is nothing to compact)
  todoAsked?: boolean // the turn answers a /todo message (or a command that makes to-dos): its note lists the open items
  askChain?: string[] // agents waiting above this turn, outermost first; absent = none
  questionsDenied?: string // an asked turn: AskUserQuestion is denied with this, so the question goes back to the asker
  auto?: true // the turn answers a message the user did not type (a routine's or workflow's), not an edit or resend
  asked?: true // the chat is an A→B ask chat: its turn end says so
  workflow?: true // the chat is a workflow Agent step's: its turn end says so, and the run reports for itself
  council?: true // a member turn of a council round: its turn end says so, and the round notifies once, for the final answer
  movedNote?: ChatMeta['movedNote']
  clearMovedNote?(): Promise<unknown>
  lost?: string[] // what the subagents a stop killed in this agent's last turn were doing: told once, by a plain resume
  saveLost?(descriptions: string[] | null): Promise<unknown> // stores what this turn's stop killed; null clears it
  engine?: Engine // absent = Claude; 'codex' runs the turn on codex app-server, with what Codex cannot do left out
  skills?: CodexSkillRef[] // Codex only: the skills the message runs, sent as skill items beside its prompt
  steerable?: true // a single chat's turn the user started: Enter can send into it (docs/architecture/mid-turn-messages.md)
  // A scoped-invite guest's message started the turn: it runs without ZumiBot's no-card bridges (recall, asks, automations, vault,
  // screen, processes, connector reads), only the chat's own to-dos. A room's turn gets it while a guest took part in the room.
  guest?: true
}

/** text is this turn's assistant text, joined with blank lines. */
/** end: where the session stands after the turn (its last entry), null when the CLI never reported both. */
export interface TurnResult {
  text: string
  ok: boolean
  stopped: boolean
  end: SessionCut | null
  /** The prompt's own entry in the session this turn ran on, for the caller to keep on the message it answered (`sent`). */
  sent?: SessionCut
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Runs one finish step even if an earlier one failed. A chat deleted mid-turn is not an error.
async function finishStep(errors: unknown[], fn: () => Promise<unknown> | void): Promise<void> {
  try {
    await fn()
  } catch (err) {
    if (!(err instanceof Error && err.message.startsWith('Chat not found'))) errors.push(err)
  }
}

export class ChatService {
  private running = new Map<string, Running>()
  private liveTurns = new Set<{ spec: TurnSpec; ref: ItemsRef }>()
  private sideBases = new Map<string, SideBase>()
  // "Allow for this chat" memory: in memory only, per allow scope (a chat id, or `${chatId}:${agent}`).
  private allowed = new Map<string, Set<string>>()
  // A workflow room's pre-allowed tool calls (a Room step's rules), set by GroupService from the meta at each member turn
  // and grown by "Allow for this workflow step". Only a chat in this map takes that answer, so a plain room never does.
  private workflowRules = new Map<string, StepRule[]>()
  // Each running A→B chat and the chat that asked it: B's cards count, and are answered, up there; a stop there reaches B.
  private askParents = new Map<string, string>()
  // A peer's asked chat has no local asker, so its owner (AgentAsks.runForPeer) is told the count itself, on every push.
  private pendingWatch = new Map<string, (n: number) => void>()
  // Cards waiting on a peer server's agent that this chat asked (chat id, then one key per call): the user answers them over there.
  private remotePending = new Map<string, Map<string, number>>()
  // Writers waiting for a chat's run to end (claimWhenFree): woken when it leaves `running`, so nothing polls.
  private freeWaiters = new Map<string, Set<() => void>>()
  // Chats whose pause flag this server set: only there does a blocked call count toward the cap, so a tool error that
  // merely quotes the block text never ends a run.
  private pauseFlags = new Set<string>()
  private spendSeq = 0 // numbers CLI attempts for their live spend keys
  // One engine behind one interface (core/engines/): each adapter is this service's own view of the deps above, so a turn names
  // a session kind and an action and lets the adapter spell its CLI's form. `caps` goes through this.caps, so a probe that
  // turns a flag off reaches the adapter too.
  private readonly claude: EngineAdapter<ClaudeTurnConfig>
  private readonly codex: CodexEngine | null
  private readonly agy: AgyEngine | null
  private readonly grok: GrokEngine | null
  private readonly acp: AcpEngine | null
  private readonly agui: AguiEngine | null
  private readonly local: EngineAdapter<LocalTurnConfig> | null

  constructor(private d: ChatServiceDeps) {
    const claudeBase = { caps: () => this.caps('claude'), locate: () => d.locate() }
    this.claude = d.claudeEngine ? d.claudeEngine(claudeBase) : claudeEngine({ ...claudeBase, run: (o) => d.run(o) })
    const codex = d.codex
    this.codex = codex
      ? codexEngine({
          caps: () => this.caps('codex'),
          locate: () => codex.locate(),
          run: (o) => codex.run(o),
          definitionOf: (agent) => codex.definitionOf(agent)
        })
      : null
    const agy = d.agy
    this.agy = agy
      ? agyEngine({
          caps: () => this.caps('agy'),
          locate: () => agy.locate(),
          run: (o) => agy.run(o)
        })
      : null
    const grok = d.grok
    this.grok = grok
      ? grokEngine({
          caps: () => this.caps('grok'),
          locate: () => grok.locate(),
          run: (o) => grok.run(o)
        })
      : null
    const acp = d.acp
    // `locate` answers only for a launch that would run: a turn locates the very launch it checked (acpLaunch), never a
    // file read again in between.
    this.acp = acp
      ? acpEngine({
          caps: () => this.caps('acp'),
          locate: async (agent) => {
            if (agent === undefined) return null
            const l = await this.acpLaunch(agent)
            return 'error' in l ? null : l.bin
          },
          run: (o) => acp.run(o)
        })
      : null
    const agui = d.agui
    // `locate` answers only for a launch that would run, as ACP's. The dev hook is this machine's own, so the adapter never
    // carries it: it is added to each request here.
    this.agui = agui
      ? aguiEngine({
          caps: () => this.caps('ag-ui'),
          locate: async (agent) => {
            if (agent === undefined) return null
            const l = await this.aguiLaunch(agent)
            return 'error' in l ? null : l.endpoint
          },
          run: (o) => agui.run({ ...o, allowLocal: agui.allowLocal })
        })
      : null
    this.local = d.local ? localEngine({ ...d.local, caps: () => this.caps('local') }) : null
  }

  /**
   * A remote agent's launch for one attempt, read from its file: run only when it has an endpoint the URL check passes and it
   * is the launch confirmed in Agent Studio on this machine. Else the fixed sentence. The address checks run with each request.
   */
  private async aguiLaunch(agent: string): Promise<{ endpoint: string; launch: AguiLaunch } | { error: string }> {
    const agui = this.d.agui
    const def = agui ? await agui.definitionOf(agent).catch(() => null) : null
    if (!agui || !def?.launch) return { error: AGUI_TEXT.noEndpoint }
    const url = checkUrl(def.launch.endpoint, agui.allowLocal)
    if ('error' in url) return { error: url.error }
    // A file no longer a remote agent (edited outside Agent Studio after this turn read its engine) calls no confirmed endpoint.
    if (def.provider !== 'ag-ui' || agui.trust(agent, def.launch) !== 'ok') return { error: AGUI_TEXT.untrusted }
    return { endpoint: def.launch.endpoint, launch: def.launch }
  }

  /**
   * An ACP agent's launch for one attempt, read from its file: run only when it holds no refused argument and is the launch
   * confirmed in Agent Studio on this machine, and then the command found on the run env's PATH. Else the fixed sentence.
   */
  private async acpLaunch(agent: string): Promise<{ bin: string; launch: AcpLaunch; body: string } | { error: string }> {
    const acp = this.d.acp
    const def = acp ? await acp.definitionOf(agent).catch(() => null) : null
    if (!acp || !def?.launch) return { error: ACP_TEXT.noCommand }
    const flag = refusedArg(def.launch.args)
    if (flag !== null) return { error: ACP_TEXT.refusedArg(flag) }
    // A file no longer an ACP agent (edited outside Agent Studio after this turn read its engine) runs no confirmed launch.
    if (def.provider !== 'acp' || acp.trust(agent, def.launch) !== 'ok') return { error: ACP_TEXT.untrusted }
    const bin = await acp.locate(def.launch.command).catch(() => null)
    return bin ? { bin, launch: def.launch, body: def.body } : { error: notFoundText('acp', def.launch.command) }
  }

  /** Whether a Local chat gets ZumiBot's to-do tools, the only bridge it ever has: a card's chat whose agent may use tools. */
  private async localTodos(meta: Pick<ChatMeta, 'agentName' | 'task'>): Promise<boolean> {
    if (!meta.task) return false
    return (await this.d.local?.definitionOf(meta.agentName).catch(() => null))?.tools === 'core'
  }

  private engineOf(agent: string): Promise<Engine> {
    return this.d.engineOf ? this.d.engineOf(agent) : Promise.resolve('claude')
  }

  /** Puts a chat moved by Continue on… back on Claude once the limit that moved it has lifted. Null when it stays. */
  async returnToClaude(chatId: string, meta?: ChatMeta): Promise<ChatMeta | null> {
    const cur = meta ?? (await this.d.store.get(chatId))
    if (!cur) return null
    return this.applyReturn(chatId, cur)
  }

  private async applyReturn(chatId: string, meta: ChatMeta): Promise<ChatMeta | null> {
    if (!engineReturnPatch(meta, this.d.now())) return null
    const next = await this.d.store.patchInPlace(chatId, (cur) => engineReturnPatch(cur, this.d.now()))
    if (!next) return null
    this.d.push({ chatId, kind: 'meta', meta: next })
    return next
  }

  /** A single chat's engine: its agent's, or the engine Continue on… moved a Claude agent's chat to (withChatEngine). */
  private async chatEngineOf(meta: Pick<ChatMeta, 'agentName' | 'group' | 'engine'>): Promise<Engine> {
    return withChatEngine(meta, await this.engineOf(meta.agentName))
  }

  private caps(engine: Engine): EngineCaps {
    return (this.d.caps ?? engineCaps)(engine)
  }

  /**
   * Hook engines need their flag and hook. Protocol engines cancel the running turn through its owned handle.
   */
  async canPause(chatId: string): Promise<boolean> {
    const meta = await this.d.store.get(chatId)
    // Read per agent, as each turn reads it: a room member whose agent moved to Codex needs Codex's hook too.
    const agents = meta ? (meta.group ? meta.group.members : [meta.agentName]) : []
    const engines = new Set<Engine>(
      await Promise.all(agents.map((a) => (meta && !meta.group ? this.chatEngineOf(meta) : this.engineOf(a))))
    )
    if (engines.size === 0) engines.add('claude')
    return [...engines].every((e) => this.pauseReady(e))
  }

  /** Hookless engines enforce Pause by cancelling the run. */
  private pauseReady(engine: Engine): boolean {
    switch (engine) {
      case 'claude':
      case 'local':
        return !!this.d.tmp && !!this.d.pauseHook
      case 'codex':
        return !!this.d.tmp && !!this.d.codexPauseHook && this.caps('codex').pause
      case 'agy':
      case 'grok':
      case 'acp':
      case 'ag-ui':
        return this.caps(engine).pause
      default:
        return assertNever(engine)
    }
  }

  /** The flag the pause hook reads: while it exists, the agent's own new tool calls are blocked (its subagents' are not). */
  async setPauseFlag(chatId: string, on: boolean, cap = false): Promise<void> {
    if (on) {
      this.pauseFlags.add(chatId)
      // Cancel hookless members before any disk wait; hooks still let Claude/Codex wrap up.
      for (const slot of this.running.get(chatId)?.slots ?? []) slot.onPause?.()
    } else this.pauseFlags.delete(chatId)
    const tmp = this.d.tmp
    if (!tmp) return
    const flag = tmp.pauseFlagOf(chatId)
    if (on) {
      await tmp.ensure(chatId)
      // Its content is only the hook's wording: a cap's pause tells the agent so, the user's says the user paused it.
      await fs.writeFile(flag, cap ? CAP_FLAG : '', { mode: 0o600 })
    } else await fs.rm(flag, { force: true })
  }

  /**
   * Lands a pause once the chat's run is over, however it ended (the wrap-up, the cap, a Stop, an error): the tray held,
   * the paused state, the Paused notice after whatever ended the turn, and no flag. Null when the chat was not pausing.
   * A single chat's turn calls it before release, whose onIdle would start the next task. A room lands its own pause at its
   * end (landPause); TaskQueue's pump calls this, under the chat's lock, for a Pause that came too late for the run's end.
   */
  async finishPause(chatId: string): Promise<ChatMeta | null> {
    const { store, push, newId, now } = this.d
    const meta = await this.landPause(chatId)
    if (!meta) return null
    const items: ChatItem[] = [
      ...(await store.loadItems(chatId)),
      { type: 'notice', id: newId(), kind: 'userPaused', text: pausedText(meta), ts: now() }
    ]
    await store.saveItems(chatId, items)
    push({ chatId, kind: 'items', items: [...items], clearStreaming: true })
    push({ chatId, kind: 'meta', meta })
    await this.setPauseFlag(chatId, false)
    return meta
  }

  /**
   * finishPause without the items, the pushes and the flag: the tray held, then `pausing` → `paused`. Null when the chat
   * was not pausing. A room keeps its own item list and saves it at its end, so it adds the Paused notice there itself.
   */
  async landPause(chatId: string): Promise<ChatMeta | null> {
    const { store } = this.d
    if ((await store.get(chatId))?.pause !== 'pausing') return null
    // Held first: that is what keeps a queued message from starting, even if a later step fails.
    await store.holdTasks(chatId)
    // Checked again in the write, so two ends never both land it (and add two notices).
    return store.patchInPlace(chatId, (cur) => (cur.pause === 'pausing' ? { pause: 'paused' } : null))
  }

  // In place: bookkeeping must not move the chat in the list.
  private saveLost(chatId: string, lost: string[] | null): Promise<unknown> {
    return this.d.store.patchInPlace(chatId, (cur) => (lost !== null ? { lost } : cur.lost === undefined ? null : { lost: undefined }))
  }

  // A flag left by a crash would block every call of a run nobody paused. A Pause pressed meanwhile puts it back.
  private async dropStaleFlag(chatId: string): Promise<void> {
    const pausing = async () => (await this.d.store.get(chatId))?.pause === 'pausing'
    if (await pausing()) return
    await this.setPauseFlag(chatId, false)
    if (await pausing()) await this.setPauseFlag(chatId, true)
  }

  // A single chat paused mid-reply ends paused, whatever ended the reply. Before release: its onIdle would start the next task.
  private async endSingle(chatId: string, r: Running): Promise<void> {
    try {
      await this.finishPause(chatId)
    } catch (err) {
      if (!(err instanceof Error && err.message.startsWith('Chat not found'))) {
        // Only the code: an fs error names the data folder.
        const code = (err as { code?: unknown } | null)?.code
        console.error('pause not landed:', typeof code === 'string' ? code : 'error')
      }
    } finally {
      this.release(chatId, r)
    }
  }

  /** The agent's last spawn settings, with a clean point only while its turn runs. */
  sideBase(chatId: string, agent: string): SideBase | null {
    const base = this.sideBases.get(`${chatId}\n${agent}`)
    if (!base) return null
    const copy = structuredClone(base)
    // The retained map is from the agent's last main attempt: a grant added, rotated or revoked since must count now.
    const { scrub } = this.vaultKeys(agent)
    if (scrub.size > 0) copy.scrub = scrub
    else delete copy.scrub
    return copy
  }

  /**
   * A kept base fit for a side run now. Its own servers' Vault values are the agent's as of its last main attempt: one the grants
   * no longer hold (revoked, rotated, a vault that cannot be opened) would start a server with a value the agent lost, and
   * unscrubbed, so the agent's own parts are read again and replace only those parts and `env` (the point, folder, flags and scrub
   * stay). Otherwise the base is returned as kept: side runs share the main run's cache prefix until its next run, even after an
   * agent file change.
   */
  async refreshSideBase(agent: string, base: SideBase): Promise<SideBase> {
    const parts = base.ownParts
    if (!base.env || !parts || sideBaseEngine(base) !== 'claude') return base
    const held = this.vaultKeys(agent).scrub
    if (Object.values(base.env).every((value) => held.has(value))) return base
    const own = await this.runConfigOf(agent)
    const { disallowedTools, extraArgs } = base.args
    const out: SideBase = {
      ...base,
      args: {
        ...base.args,
        disallowedTools: [...disallowedTools.slice(0, disallowedTools.length - parts.disallowedTools), ...own.disallowedTools],
        extraArgs: [...extraArgs.slice(0, extraArgs.length - parts.extraArgs), ...own.extraArgs]
      }
    }
    delete out.env
    delete out.ownParts
    if (Object.keys(own.env).length > 0)
      Object.assign(out, {
        env: { ...own.env },
        ownParts: { disallowedTools: own.disallowedTools.length, extraArgs: own.extraArgs.length }
      })
    return out
  }

  /**
   * Side runs own their browser capability and never add handoff cards. The to-do bridge joins it so the side run's
   * tools match the main run's (its prompt-cache prefix); the side run's deny hook keeps it from touching the list.
   */
  async sideBrowser(
    chatId: string,
    agent: string,
    side?: { chatId: string; entryId: string },
    asks?: boolean,
    screenOn?: boolean,
    // A probe (a scheduled check): the to-do and vault bridges refuse every call themselves (`side`), and the bridges a probe must
    // not even see (asks, screen, Zumi Bot's, processes, recall) are left out.
    probe?: true
  ): Promise<SideTurn | null> {
    let browser: BrowserTurn | null = null
    if (this.d.browserTurns) {
      const profileId = await this.d.browserTurns.profileId(agent, chatId)
      browser =
        profileId === null ? noBrowserTurn() : await this.d.browserTurns.create({ profileId, chatId, turnId: randomUUID() }, async () => {})
    }
    // After the browser, so a browser that fails to start leaves no to-do capability behind.
    const todo = this.todoTurn({ chatId, agent: () => agent, turn: randomUUID(), label: '', ...(probe ? { side: true as const } : {}) })
    // Same order as a main run's (browser, to-dos, vault, asks, screen), so the tool definitions match.
    const vault = this.vaultTurn({ chatId, agent: () => agent, turn: randomUUID(), ...(probe ? { side: true as const } : {}) })
    // Only when the main run had one, so the tools match; no chain, since the deny hook keeps the call from running.
    // `side` lets the one tool the deny hook lets through (a side ask) find the entry it answers; only SideQuestions passes it.
    // That entry can live in another chat than the session: an A→B chat's asker answers from the chat it asked from.
    const askTurnId = randomUUID()
    // `asks` is the caller's base: the prompt it built already says whether the tool exists. Without it, the live base decides.
    const ask =
      !probe && (asks ?? this.sideBases.get(`${chatId}\n${agent}`)?.asks)
        ? this.askTurn({ chatId, agent: () => agent, chain: [], turn: askTurnId, ...(side === undefined ? {} : { side }) })
        : null
    // Only when the main run had one (the caller's base, else the live one, as `asks`), after the asks as there; its cards go
    // nowhere, and the side guard refuses the call.
    const screen =
      !probe && (screenOn ?? this.sideBases.get(`${chatId}\n${agent}`)?.screen)
        ? this.screenTurn({ chatId, turnId: randomUUID(), agent: () => agent }, async () => {})
        : null
    // Zumi Bot's routine and workflow tools, last as in its main run, so its side run's tools match. Never a writer, and
    // no delete ask rules: the side guard blocks every call anyway.
    const automation = !probe && (agent === ZUMI_BOT_NAME || isVoiceAssistant(agent)) ? this.automationTurn({ chatId, writable: false }, { side: true }) : null
    // Only when the main run had one (never Codex), after the automations as there; it refuses every call, as the guard does.
    const proc =
      !probe && this.sideBases.get(`${chatId}\n${agent}`)?.processes
        ? this.processTurn({ chatId, agent: () => agent, turn: randomUUID(), side: true })
        : null
    // Likewise only when the main run had one, last as there; it refuses every call.
    const recall =
      !probe && this.sideBases.get(`${chatId}\n${agent}`)?.recall
        ? this.recallTurn({ chatId, agent: () => agent, turn: randomUUID(), side: true })
        : null
    // Mini-Apps bridge: in side runs refuses all calls; in probes allows list/get/set_data and refuses update.
    // None for the Voice Assistant, as in its main run.
    const miniApp = isVoiceAssistant(agent)
      ? null
      : this.miniAppTurn({
          chatId,
          agent: () => agent,
          turn: randomUUID(),
          ...(probe ? { probe: true as const } : { side: true as const })
        })
    if (!todo && !vault && !ask && !screen && !automation && !proc && !recall && !miniApp) return browser
    return {
      args: [
        ...(browser?.args ?? []),
        ...(todo?.args ?? []),
        ...(vault?.args ?? []),
        ...(ask?.args ?? []),
        ...(screen?.args ?? []),
        ...(automation?.args ?? []),
        ...(proc?.args ?? []),
        ...(recall?.args ?? []),
        ...(miniApp?.args ?? [])
      ],
      mcp: NO_MCP,
      env: {
        ...browser?.env,
        ...todo?.env,
        ...vault?.env,
        ...ask?.env,
        ...screen?.env,
        ...automation?.env,
        ...proc?.env,
        ...recall?.env,
        ...miniApp?.env
      },
      prompt: browser?.prompt ?? '',
      // The merged turn's `mcp` is no bridge; a Codex side run takes these, in the main run's order, with the env above.
      servers: [browser, todo, vault, ask, screen, automation, proc, recall, miniApp].flatMap((t) => (t ? [t.mcp] : [])),
      dispose: async () => {
        miniApp?.dispose()
        recall?.dispose()
        proc?.dispose()
        automation?.dispose()
        screen?.dispose()
        if (ask) {
          ask.dispose()
          // Forget the ask counts of this side run; a throw never reaches the answer.
          try {
            this.d.askEnd?.(askTurnId)
          } catch {
            console.error('ask turn end failed')
          }
        }
        todo?.dispose()
        vault?.dispose()
        await browser?.dispose()
      }
    }
  }

  /**
   * The agent's claude.ai connector view for a probe's permission step (what a turn keeps as runPrefixes and runOff). Read before
   * the probe starts, so `probePermission` stays synchronous. A failing read turns every connector off, as for a turn.
   */
  async probeConnectors(agent: string): Promise<ProbeConnectors> {
    const own = await this.runConfigOf(agent)
    return { prefixes: own.connectorPrefixes, off: own.connectorsOff }
  }

  /**
   * What a probe's CLI gets besides its permission step, as a main run does: the vault guard (deny rules and a Bash hook keeping
   * the agent off the vault, its key and the audit log; a side run had the deny-all hook instead, a probe has none) and the
   * user's granted allow rules, read now. Refused (`refusal`) for an agent whose isolation is on: side runs never go through the
   * sandbox or container, so a probe would run its tools outside it. A guard that cannot be merged into the agent's own
   * --settings (a file path) makes buildArgs throw, which ends the probe as an error: it never runs unguarded.
   */
  async probeSetup(chatId: string, agent: string): Promise<{ refusal: string } | { args: string[] }> {
    if ((this.d.isolation?.levelOf(agent) ?? 'off') !== 'off') return { refusal: PROBE_SANDBOXED }
    const allow = allowSettingsArgs(
      (await this.d.store.get(chatId).catch(() => null))?.allowRules,
      this.d.agentRules?.cli(agent) ?? [],
      runMode(this.d.permissionMode, undefined)
    )
    return { args: [...allow, ...(this.d.vaultGuard ? ['--settings', this.d.vaultGuard] : [])] }
  }

  /**
   * Whether a probe (a scheduled check, nobody there to answer) may run this call: only what the user already allowed. The turn's
   * own permission step is not shared, but this takes the same rules: never a question, a plan or a delete; a connector read while
   * the connector is on and never a write; "Allow for this chat" and the agent's "Allow always" rules. Workflow step rules do not
   * apply. The to-do and vault tools pass because a probe's bridges for them refuse every call themselves (a side owner).
   * A connector write is refused with the unattended text (`{refuse}`) and the probe goes on: no card could ever allow it, so
   * ending needing approval would only repeat every day. Everything else is refused, and the probe ends needing approval, so a
   * visible turn can ask the user.
   */
  /** The agent's owned Mini-App ids in `chatId` for a probe's permission step, read before the probe starts. */
  async probeMiniApps(chatId: string, agent: string): Promise<Set<string>> {
    if (!this.d.miniAppTurns) return new Set()
    return this.d.miniAppTurns.ownedAppIds(chatId, agent).catch(() => new Set<string>())
  }

  probePermission(
    chatId: string,
    agent: string,
    toolName: string,
    input: Record<string, unknown>,
    connectors: ProbeConnectors = { prefixes: {}, off: [] },
    ownedMiniApps: ReadonlySet<string> = new Set()
  ): boolean | { refuse: string } {
    // A scheduled check refreshes data only: no new app, code or schedule (the bridge refuses them too).
    if (toolName === MINIAPP_UPDATE_TOOL || toolName === MINIAPP_CREATE_TOOL || toolName === MINIAPP_SET_REFRESH_TOOL) {
      return { refuse: MINIAPP_PROBE_REFUSAL }
    }
    if (toolName === QUESTION_TOOL || toolName === PLAN_TOOL || confirmOnly(toolName)) return false
    if (todoTool(toolName) || vaultTool(toolName)) return true
    if (toolName === MINIAPP_LIST_TOOL || toolName === MINIAPP_GET_TOOL) return true
    if (toolName === MINIAPP_SET_DATA_TOOL && typeof input.id === 'string' && ownedMiniApps.has(input.id)) return true
    const call = connectorCallOf(toolName, connectors.prefixes)
    if (call) {
      if (connectors.off.includes(call.id)) return false
      return isReadTool(call.id, call.tool) ? true : { refuse: unattendedRefusal(call.id, call.tool) }
    }
    // The agent's rule is kept by the scrubbed input, as a turn does; the chat's by the raw one.
    const shown = scrubValue(input, this.vaultKeys(agent).scrub)
    return (
      this.allowed.get(chatId)?.has(allowKey(toolName, input)) === true ||
      this.d.agentRules?.has(agent, agentAllowKey(toolName, shown)) === true
    )
  }

  /** One attempt's to-do bridge, or null: an IPC that is gone (the server is stopping) only costs the run its list. */
  private todoTurn(owner: TodoOwner): TodoTurn | null {
    if (!this.d.todoTurns) return null
    try {
      return this.d.todoTurns.create(owner)
    } catch {
      console.error('to-do tools unavailable for this run')
      return null
    }
  }

  /** One attempt's recall bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tools. */
  private recallTurn(owner: RecallOwner): RecallTurn | null {
    if (!this.d.recallTurns) return null
    try {
      return this.d.recallTurns.create(owner)
    } catch {
      console.error('recall tools unavailable for this run')
      return null
    }
  }

  /** One attempt's memory bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tools. */
  private memoryTurn(owner: MemoryToolOwner): MemoryBridgeTurn | null {
    if (!this.d.memory) return null
    try {
      return this.d.memory.tools(owner)
    } catch {
      console.error('memory tools unavailable for this run')
      return null
    }
  }

  /** One attempt's process bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tools. */
  private processTurn(owner: ProcessOwner): ProcessTurn | null {
    if (!this.d.processTurns) return null
    try {
      return this.d.processTurns.create(owner)
    } catch {
      console.error('process tools unavailable for this run')
      return null
    }
  }

  /** One attempt's Mini-App bridge, or null: an IPC that is gone only costs the run the tools. */
  private miniAppTurn(owner: MiniAppOwner): MiniAppTurn | null {
    if (!this.d.miniAppTurns) return null
    try {
      return this.d.miniAppTurns.create(owner)
    } catch {
      console.error('mini-app tools unavailable for this run')
      return null
    }
  }

  /** One attempt's vault bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tool. */
  private vaultTurn(owner: VaultOwner): VaultTurn | null {
    if (!this.d.vaultTurns) return null
    try {
      return this.d.vaultTurns.create(owner)
    } catch {
      console.error('vault tool unavailable for this run')
      return null
    }
  }

  /** The agent's API keys and scrub map, read per attempt. A failing read costs the run its keys, never the run. */
  private vaultKeys(agent: string): { env: Record<string, string>; scrub: Map<string, string> } {
    if (!this.d.vaultEnv) return { env: {}, scrub: new Map() }
    try {
      return this.d.vaultEnv(agent)
    } catch {
      console.error('vault API keys unavailable for this run')
      return { env: {}, scrub: new Map() }
    }
  }

  /** The agent's own inline MCP servers for Codex / ACP-family runs. A failing read costs only those servers, never the run. */
  private async ownMcpOf(agent: string): Promise<OwnMcpSpecs> {
    if (!this.d.agentOwnMcp) return NO_OWN_MCP
    let own: OwnMcpSpecs
    try {
      own = await this.d.agentOwnMcp(agent)
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error('agent own mcp servers not read:', typeof code === 'string' ? code : 'error')
      return NO_OWN_MCP
    }
    if (own.dropped.length > 0) {
      console.error('agent servers left out of this run:', own.dropped.map((d) => `${d.server} (${d.reason})`).join(', '))
    }
    return own
  }

  /** The agent's extension parts for one attempt. A failing read costs the run those parts (and turns every connector off), never the run; logged by code only. */
  private async runConfigOf(agent: string): Promise<AgentRunConfig> {
    if (!this.d.agentRunConfig) return NO_RUN_CONFIG
    let own: AgentRunConfig
    try {
      own = await this.d.agentRunConfig(agent)
    } catch (err) {
      // Only the code: an fs error names the agents folder.
      const code = (err as { code?: unknown } | null)?.code
      console.error('agent run config not read:', typeof code === 'string' ? code : 'error')
      // Not open: without the read no connector may come alive, so every one is denied (Claude runs only: Codex never calls this).
      return CONNECTORS_ALL_OFF
    }
    // The agent file is never changed for it, so say which own server this run goes without: its name and why, never a value.
    if (own.dropped.length > 0)
      console.error('agent servers left out of this run:', own.dropped.map((d) => `${d.server} (${d.reason})`).join(', '))
    return own
  }

  /**
   * A website visitor's chat: the spec its run uses, or why the turn is refused (always EMBED_COPY.error: the visitor reads it, the
   * log has the cause). A plain chat gets neither. An embed chat is never run as a plain one: no dep, no spec, a folder that is
   * gone or an engine but Claude all refuse. A store read that fails rejects the turn, never lets it through.
   */
  private async embedRunOf(chatId: string, engine: Engine): Promise<{ spec: EmbedRunSpec | null; refusal: string | null }> {
    const meta = await this.d.store.get(chatId)
    if (!meta?.embed) return { spec: null, refusal: null }
    const refused = { spec: null, refusal: EMBED_COPY.error }
    if (engine !== 'claude' || !this.d.embedRun) return refused
    let spec: EmbedRunSpec | null
    try {
      spec = await this.d.embedRun(chatId)
      // Checked again here: the spec may be older than a folder that was moved or removed.
      if (spec !== null && !(await fs.stat(spec.folder)).isDirectory()) spec = null
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error('embed run not built:', chatId, typeof code === 'string' ? code : 'error')
      spec = null
    }
    return spec === null ? refused : { spec, refusal: null }
  }

  /** One attempt's ask bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tool. */
  private askTurn(owner: AskOwner): AskTurn | null {
    if (!this.d.askTurns) return null
    try {
      return this.d.askTurns.create(owner)
    } catch {
      console.error('ask tool unavailable for this run')
      return null
    }
  }

  /** One attempt's terminal input env, or null: an IPC that is gone (the server is stopping) only costs the run the cards. */
  private inputTurn(
    owner: { chatId: string; turnId: string; agent: () => string },
    onCard: (request: InputRequest) => Promise<void>
  ): InputTurn | null {
    if (!this.d.inputTurns) return null
    try {
      return this.d.inputTurns.create(owner, onCard)
    } catch {
      console.error('terminal input unavailable for this run')
      return null
    }
  }

  /** The bridge of a turn whose message came with a tab, or null; a failure only costs the run the tab. */
  private tabTurn(...args: Parameters<TabTurns['create']>): TabTurn | null {
    try {
      return this.d.tabTurns?.create(...args) ?? null
    } catch {
      console.error('tab tools unavailable for this run')
      return null
    }
  }

  /** One attempt's screen bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tool. */
  private screenTurn(owner: ScreenOwner, onCard: (request: ScreenRequest) => Promise<void>): ScreenTurn | null {
    if (!this.d.screenTurns) return null
    try {
      return this.d.screenTurns.create(owner, onCard)
    } catch {
      console.error('screen tool unavailable for this run')
      return null
    }
  }

  /** One attempt's automation bridge, or null: an IPC that is gone (the server is stopping) only costs the run the tools. */
  private automationTurn(owner: AutomationOwner, o?: { side?: true }): AutomationTurn | null {
    if (!this.d.automationTurns) return null
    try {
      return this.d.automationTurns.create(owner, o)
    } catch {
      console.error('automation tools unavailable for this run')
      return null
    }
  }

  /** The ask paragraph and roster for the agent; '' when there is none, or when the agents cannot be read. */
  private async askRoster(agent: string): Promise<string> {
    try {
      return askSystem((await this.d.askRoster?.(agent)) ?? [])
    } catch (err) {
      // Only the code: an fs error names the agents folder.
      const code = (err as { code?: unknown } | null)?.code
      console.error('ask roster not added:', typeof code === 'string' ? code : 'error')
      return ''
    }
  }

  /** Like sideBrowser: its own capability, no handoff cards, and the same args a main run of this agent gets. */
  async sideDesktop(chatId: string, agent: string): Promise<DesktopTurn | null> {
    if (!this.d.desktopTurns) return null
    const plan = await this.d.desktopTurns.plan(agent, chatId)
    if (plan === 'off') return null
    if (plan === 'unavailable') return noDesktopTurn()
    return this.d.desktopTurns.create({ profileId: plan.profileId, chatId, turnId: randomUUID() }, async () => {}, { side: true })
  }

  renameAgent(from: string, to: string): void {
    for (const [key, base] of [...this.sideBases]) {
      if (!key.endsWith(`\n${from}`)) continue
      this.sideBases.delete(key)
      base.args.agentName = to
      this.sideBases.set(`${key.slice(0, key.lastIndexOf('\n'))}\n${to}`, base)
    }
    for (const { spec, ref } of this.liveTurns) {
      if (spec.agentName === from) spec.agentName = to
      ref.set(
        ref
          .get()
          .map((i) =>
            i.type === 'browser-action' && i.agent === from
              ? { ...i, agent: to, handoff: { ...i.handoff, agent: to } }
              : (i.type === 'vault-approval' || i.type === 'screen-request' || i.type === 'tab-request' || i.type === 'input-request') &&
                  i.agent === from
                ? { ...i, agent: to }
                : i
          )
      )
    }
  }

  isRunning(chatId: string): boolean {
    return this.running.has(chatId)
  }

  /**
   * A user message into the chat's running reply, read at the agent's next step (docs/architecture/mid-turn-messages.md).
   * False, with nothing stored, when no single turn that takes one is running: the caller queues it instead.
   */
  async steer(chatId: string, task: QueuedTask): Promise<boolean> {
    const r = this.running.get(chatId)
    if (!r || r.reason !== null || r.slots.size !== 1) return false
    const [slot] = r.slots
    if (!slot.steer) return false
    const meta = await this.d.store.get(chatId)
    if (!meta || isGroup(meta) || meta.pause !== undefined || meta.compacting || meta.proofTurn) return false
    return slot.steer(task)
  }

  runningCount(): number {
    return this.running.size
  }

  stop(chatId: string, reason: 'stopped' | 'interrupted' = 'stopped'): void {
    // An agent this chat asked works for it: stopping the chat stops it too, down the chain.
    for (const [child, parent] of [...this.askParents]) if (parent === chatId) this.stop(child, reason)
    const r = this.running.get(chatId)
    if (!r) return
    if (r.reason !== 'interrupted') r.reason = reason
    for (const slot of r.slots) {
      slot.onStop?.()
      slot.handle?.stop()
      void slot.disposeBrowser?.().catch(() => {})
      void slot.disposeDesktop?.().catch(() => {})
    }
    r.onStop?.()
  }

  /** An embed's spend cap stops a visitor's turn: it ends with an error item reading EMBED_COPY.cap, which the visitor may see. */
  stopForEmbedCap(chatId: string): void {
    const r = this.running.get(chatId)
    if (r) r.embedCap = true
    this.stop(chatId)
  }

  /**
   * Stores user items in the chat with no turn, in order, once no turn is running on it (a website chat in human mode: the owner's
   * replies and the visitors' messages; docs/architecture/website-embed.md). An id already stored is skipped. The chat moves to the top
   * of the list and its items and meta are pushed. Rejects for a chat that is gone.
   */
  async addUserItems(chatId: string, items: Extract<ChatItem, { type: 'user' }>[]): Promise<void> {
    const { store, push } = this.d
    // Never aborted: a turn that was stopped ends by itself.
    const r = await this.claimWhenFree(chatId, new AbortController().signal)
    if (!r) return
    try {
      if (!(await store.get(chatId))) throw new Error(`Chat not found: ${chatId}`)
      const history = await store.loadItems(chatId)
      const have = new Set(history.map((i) => i.id))
      const fresh = items.filter((i) => !have.has(i.id))
      if (fresh.length === 0) return
      const out = [...history, ...fresh]
      await store.saveItems(chatId, out)
      push({ chatId, kind: 'items', items: [...out], clearStreaming: false })
      push({ chatId, kind: 'meta', meta: await store.update(chatId, {}) })
    } finally {
      this.release(chatId, r)
    }
  }

  async stopAll(): Promise<void> {
    const runs = [...this.running.entries()]
    for (const [id] of runs) this.stop(id, 'interrupted')
    await Promise.all(runs.map(([, r]) => r.done.catch(() => {})))
  }

  /** `agent` picks the asking turn when two CLI processes reuse a request id. */
  answer(chatId: string, requestId: string, decision: ApprovalDecision, agent?: string): void {
    const r = this.running.get(chatId)
    if (!r) return
    const slot = [...r.slots].find((s) => s.pending.has(requestId) && (agent === undefined || s.agent === agent))
    slot?.answer?.(requestId, decision)
  }

  /**
   * Answers a question card. `answers` null = Skip. Throws TypeError (from checkAnswers) before anything is sent
   * when answers are invalid; does nothing when no matching pending card exists.
   */
  answerQuestions(chatId: string, requestId: string, answers: QuestionAnswers | null, agent?: string): void {
    const r = this.running.get(chatId)
    if (!r) return
    const slot = [...r.slots].find((s) => s.pending.has(requestId) && (agent === undefined || s.agent === agent))
    if (!slot) return
    // Mirrors slot.answer's own routing: a non-question pending request is this method's no-op, not its target.
    if (slot.pending.get(requestId)!.toolName !== QUESTION_TOOL) return
    if (answers !== null) checkAnswers(slot.pending.get(requestId)!.input, answers)
    slot.answerQuestions?.(requestId, answers)
  }

  /**
   * Decides a plan card: approve, or send it back with optional feedback. Throws TypeError (from checkFeedback) before
   * anything is sent when the feedback is invalid; does nothing when no matching pending plan card exists.
   */
  answerPlan(chatId: string, requestId: string, approve: boolean, feedback?: unknown, agent?: string): void {
    const r = this.running.get(chatId)
    if (!r) return
    const slot = [...r.slots].find((s) => s.pending.has(requestId) && (agent === undefined || s.agent === agent))
    if (!slot) return
    if (slot.pending.get(requestId)!.toolName !== PLAN_TOOL) return
    slot.answerPlan?.(requestId, approve, approve ? null : checkFeedback(feedback))
  }

  /** The card still waits: a live request of a running turn (a channel's press is checked against this, not its message). */
  isPending(chatId: string, requestId: string, agent?: string): boolean {
    const r = this.running.get(chatId)
    return r !== undefined && [...r.slots].some((s) => s.pending.has(requestId) && (agent === undefined || s.agent === agent))
  }

  /** The chat's own waiting cards plus those of every agent it asked that still runs: they are answered from here. */
  pendingCount(chatId: string): number {
    const r = this.running.get(chatId)
    let count = r ? pendingOf(r) : 0
    for (const [child, parent] of this.askParents) if (parent === chatId) count += this.pendingCount(child)
    for (const n of this.remotePending.get(chatId)?.values() ?? []) count += n
    return count
  }

  /**
   * What a peer's agent asked from this chat is waiting on, by call key; 0 forgets the key. Pushed up the ask chain like a local
   * card. `agent`: the asker, for the notification (the running slot's author is null in a single chat).
   */
  setRemotePending(chatId: string, key: string, n: number, agent?: string): void {
    const keys = this.remotePending.get(chatId) ?? new Map<string, number>()
    if ((keys.get(key) ?? 0) === n) return
    if (n > 0) keys.set(key, n)
    else keys.delete(key)
    if (keys.size > 0) this.remotePending.set(chatId, keys)
    else this.remotePending.delete(chatId)
    const slot = [...(this.running.get(chatId)?.slots ?? [])][0]
    this.pushPending(chatId, agent ?? slot?.agent ?? '')
  }

  /**
   * Every chat's count as its last approvals push gave it, asked chats included: a page that loads or reconnects reads
   * this, since a card can sit above a chat's newest page, where counting its items would miss it.
   */
  pendingCounts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const id of new Set([...this.running.keys(), ...this.askParents.values(), ...this.remotePending.keys()])) {
      const n = this.pendingCount(id)
      if (n > 0) out[id] = n
    }
    return out
  }

  /** The chat's waiting count, then each chat above it in its ask chain, all named after the agent whose turn changed it. */
  private pushPending(chatId: string, agent: string, computer = false): void {
    const seen = new Set<string>()
    for (let id: string | undefined = chatId; id !== undefined && !seen.has(id); id = this.askParents.get(id)) {
      seen.add(id)
      const pending = this.pendingCount(id)
      // `asked` marks a chat whose cards are answered higher up, so its count alone notifies nobody. A peer's asked chat has no
      // asker here, so it is not marked: its cards wait on this server's user, who is told.
      this.d.push({
        chatId: id,
        kind: 'approvals',
        pending,
        agent,
        ...(this.askParents.has(id) ? { asked: true as const } : {}),
        ...(computer ? { computer: true as const } : {})
      })
      this.pendingWatch.get(id)?.(pending)
    }
  }

  /**
   * The twin's decision on a held question card: answered for the user, or passed on (the card counts as waiting from then, so
   * the user is told). Dropped when the card was answered, skipped or closed meanwhile. A failure passes it on.
   */
  private weighQuestion(
    chatId: string,
    slot: TurnSlot,
    requestId: string,
    input: unknown,
    agent: string,
    items: readonly ChatItem[],
    on: { setMark(mark: TwinMark | null): void; pushApprovals(): void }
  ): void {
    const twin = this.d.twin!
    // In a room, the asking member's own last words: another member's reply is not what this question follows.
    const said = [...items]
      .reverse()
      .find((i) => i.type === 'assistant' && i.text.trim() !== '' && (slot.agent === null || i.agent === slot.agent))
    const context = said?.type === 'assistant' ? said.text : ''
    const abort = new AbortController()
    slot.twinHeld.set(requestId, abort)
    const release = (mark: TwinMark | null): void => {
      if (!slot.twinHeld.delete(requestId) || !slot.pending.has(requestId)) return
      on.setMark(mark)
      on.pushApprovals()
    }
    const drop = (r: { mark: TwinMark } | null, why: string): void => {
      if (r?.mark.state === 'answered') twin.dropped(r.mark.entry, why)
    }
    twin.decide({ chatId, agent, input, context }, abort.signal).then(
      (r) => {
        if (!slot.twinHeld.has(requestId) || !slot.pending.has(requestId)) {
          drop(r, 'You answered first, or the reply ended.')
          return
        }
        if (r && 'answers' in r) {
          try {
            checkAnswers(slot.pending.get(requestId)!.input, r.answers)
          } catch {
            drop(r, TWIN_WHY.failed)
            release({ state: 'passed', why: TWIN_WHY.failed })
            return
          }
          slot.twinHeld.delete(requestId)
          slot.answerQuestions?.(requestId, r.answers, r.mark)
          return
        }
        // Off now (null): the card simply waits, without a mark.
        release(r ? r.mark : null)
      },
      () => release({ state: 'passed', why: TWIN_WHY.failed })
    )
  }

  forget(chatId: string): void {
    for (const scope of [...this.allowed.keys()]) {
      if (scope === chatId || scope.startsWith(`${chatId}:`)) this.allowed.delete(scope)
    }
    // A chat deleted mid-pause never lands it; its flag file goes with the chat's temp folder.
    this.pauseFlags.delete(chatId)
    this.workflowRules.delete(chatId)
  }

  /**
   * Marks the chat a workflow room and adds these rules to what is held. Merges, never replaces: the saver writes the meta
   * asynchronously, so a turn that read the meta just before must not drop a rule the user has allowed since.
   */
  noteWorkflowRules(chatId: string, rules: readonly StepRule[]): void {
    let held = this.workflowRules.get(chatId) ?? []
    for (const r of rules) held = withStepRule(held, r)
    this.workflowRules.set(chatId, held)
  }

  /** A cloned room keeps what the user allowed for the old one. A copy, so forgetting one chat never touches the other. */
  copyAllowed(from: string, to: string): void {
    const keys = this.allowed.get(from)
    if (keys) this.allowed.set(to, new Set(keys))
  }

  /** Marks the chat running; the caller sets `done` and must release it. */
  claim(chatId: string): Running {
    if (this.running.has(chatId)) throw new Error('Chat is already running')
    const r: Running = { reason: null, done: Promise.resolve(), slots: new Set(), onStop: null }
    this.running.set(chatId, r)
    return r
  }

  /**
   * Takes the chat once no run is on it, or null when `signal` aborts first. For a writer that is not a turn (a held peer reply):
   * while it holds the chat, no turn can start on it and rewrite the item list behind it. `onStop`: called when the chat is stopped.
   */
  async claimWhenFree(chatId: string, signal: AbortSignal, onStop?: () => void): Promise<Running | null> {
    let wake: () => void = () => {}
    // One listener for the whole wait, however many runs end first.
    const onAbort = (): void => wake()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        if (signal.aborted) return null
        if (!this.running.has(chatId)) break
        // Woken by the chat leaving `running` (freed) or by the abort; then everything is looked at again.
        await new Promise<void>((resolve) => {
          wake = resolve
          const set = this.freeWaiters.get(chatId) ?? new Set<() => void>()
          set.add(resolve)
          this.freeWaiters.set(chatId, set)
        })
        this.freeWaiters.get(chatId)?.delete(wake)
        if (this.freeWaiters.get(chatId)?.size === 0) this.freeWaiters.delete(chatId)
      }
      const r = this.claim(chatId)
      if (onStop) r.onStop = onStop
      return r
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** The chat left `running`: the writers that waited for it look again. */
  private freed(chatId: string): void {
    const set = this.freeWaiters.get(chatId)
    if (!set) return
    this.freeWaiters.delete(chatId)
    for (const wake of set) wake()
  }

  release(chatId: string, r: Running): void {
    if (this.running.get(chatId) !== r) return
    this.running.delete(chatId)
    this.freed(chatId)
    // After a room's last member, not between members: a look still waiting has no turn left to take its frame.
    this.d.screenStopChat?.(chatId)
    this.d.inputStopChat?.(chatId)
    // After the delete, so the hook sees the chat as idle and may start its next run.
    this.d.onIdle?.(chatId)
  }

  /**
   * replyTo: the id of the agent message this one replies to; an id that is not one is ignored.
   * messageId: the id the client shows the message under; a new one when an item already has it.
   */
  send(
    chatId: string,
    text: string,
    attachments: Attachment[] = [],
    replyTo?: string,
    messageId?: string,
    command?: SentCommand,
    todo?: true,
    auto?: true,
    workflowSent?: WorkflowSent,
    cardAsk?: CardAsk,
    run?: RunMark,
    later?: number,
    picks?: PickMark[],
    guest?: GuestMark,
    // A website chat handed back: what the support team said meanwhile, read before the text (UserItem.handBack).
    handBack?: string
  ): Promise<void> {
    try {
      const r = this.claim(chatId)
      r.done = this.sendTurn(
        chatId,
        text,
        attachments,
        replyTo,
        messageId,
        command,
        todo,
        auto,
        workflowSent,
        cardAsk,
        run,
        later,
        picks,
        guest,
        handBack,
        r
      ).finally(() => this.endSingle(chatId, r))
      return r.done
    } catch (e) {
      return Promise.reject(e)
    }
  }

  /**
   * Runs the message again as a new version: `text` is the edit, null = Resend (same text). The old version's tail
   * is hidden (versions.ts) and the session is cut where the message started. Rejects, leaving the chat as it was,
   * for an unknown id or an empty edit. `todo`: the edit began with /todo or used a command that makes to-dos; Resend
   * (text null) keeps the old message's flag instead, an edit never does.
   */
  rerun(chatId: string, userId: string, text: string | null, command?: SentCommand, todo?: true): Promise<void> {
    try {
      const r = this.claim(chatId)
      r.done = this.rerunTurn(chatId, userId, text, command, todo, r).finally(() => this.endSingle(chatId, r))
      return r.done
    } catch (e) {
      return Promise.reject(e)
    }
  }

  /** Compacts the chat's Claude session (/compact, the note says what to keep). Adds no items unless it fails. */
  compact(chatId: string, note: string): Promise<void> {
    try {
      const r = this.claim(chatId)
      r.done = this.compactTurn(chatId, note, r).finally(() => this.release(chatId, r))
      return r.done
    } catch (e) {
      return Promise.reject(e)
    }
  }

  /**
   * Runs one turn of the asked agent in its A→B chat, for AgentAsks. Not queued: nothing else sends to that chat, so a
   * claim that fails means an earlier ask from the same chat still runs. Never throws: every end is an outcome.
   */
  runAsked(
    chatId: string,
    o: {
      from: string
      message: string
      chain: string[]
      // Absent for a peer's ask: no chat here asked it, so nothing above it counts its cards or stops it.
      parent?: string
      signal: AbortSignal
      auto?: true
      peer?: AskedFrom['peer']
      onPending?: (n: number) => void
    }
  ): Promise<AskedOutcome> {
    if (o.signal.aborted) return Promise.resolve({ kind: 'stopped' })
    let r: Running
    try {
      r = this.claim(chatId)
    } catch {
      return Promise.resolve({ kind: 'busy' })
    }
    const { parent, onPending } = o
    if (parent !== undefined) this.askParents.set(chatId, parent)
    if (onPending) this.pendingWatch.set(chatId, onPending)
    const onAbort = () => this.stop(chatId)
    o.signal.addEventListener('abort', onAbort)
    const run = this.askedTurn(chatId, o, r).finally(() => {
      // Unlinked first, so the asker's count no longer holds this chat's cards when it is pushed again.
      if (parent !== undefined && this.askParents.get(chatId) === parent) this.askParents.delete(chatId)
      if (onPending && this.pendingWatch.get(chatId) === onPending) this.pendingWatch.delete(chatId)
      o.signal.removeEventListener('abort', onAbort)
      try {
        if (parent !== undefined) this.pushPending(parent, o.from)
      } finally {
        this.release(chatId, r)
      }
    })
    r.done = run.then(
      () => {},
      () => {}
    )
    return run
  }

  private async askedTurn(
    chatId: string,
    o: { from: string; message: string; chain: string[]; auto?: true; peer?: AskedFrom['peer'] },
    r: Running
  ): Promise<AskedOutcome> {
    const { store, now, newId } = this.d
    // A chat deleted mid-run was stopped first (chats:remove), so a missing row reads as stopped, never as a failure.
    const ended = (): AskedOutcome => (r.reason !== null ? { kind: 'stopped' } : { kind: 'error' })
    try {
      const meta = await store.get(chatId)
      if (!meta) return ended()
      const peer = o.peer ?? meta.asked?.peer
      const history = [...(await store.loadItems(chatId))]
      // One that cannot be read (agent file broken) leaves the ask plain: the asked agent still answers.
      const command = await this.d.askCommand?.(chatId, o.message).catch(() => undefined)
      const user: UserItem = { type: 'user', id: newId(), text: o.message, ts: now(), from: o.from, ...(command ? { command } : {}) }
      const res = await this.runTurn(chatId, r, meta, {
        history,
        base: history,
        items: [...history, user],
        user,
        patch: {},
        extra: {
          systemPrompt: askedSystem(o.from, meta.asked?.fromTitle ?? '', peer),
          askChain: o.chain,
          questionsDenied: peer ? PEER_QUESTIONS_DENIED(o.from, peer.label) : QUESTIONS_DENIED(o.from),
          ...(o.auto ? { auto: true as const } : {})
        }
      })
      if (r.reason !== null || res?.stopped) return { kind: 'stopped' }
      // Read back as stored, so the outcome is what the chat shows: this turn's items are the ones after its message.
      const turn = turnOutcome(await store.loadItems(chatId), user.id)
      if (!res?.ok) {
        const last = turn?.items.at(-1)
        return last?.type === 'error' && last.limit ? { kind: 'limited', resetsAt: last.limit.resetsAt } : { kind: 'error' }
      }
      return { kind: 'ok', reply: turn?.reply ?? null }
    } catch {
      return ended()
    }
  }

  /** The model this turn runs on: the user item's command may set or raise the chat's model (chatModel.ts). */
  private async turnModelOf(meta: ChatMeta, user: UserItem): Promise<{ run?: string; save?: string | null }> {
    const picked = user.command?.agent === meta.agentName && isCommandModel(user.command.model) ? user.command.model : undefined
    // Read only for a command with a model: a failed read ranks as inherit, which never switches a running session.
    const agentModel = picked && this.d.agentModel ? await this.d.agentModel(meta.agentName).catch(() => null) : null
    const fresh = meta.sessionId === null || (meta.next !== undefined && 'seed' in meta.next)
    // A Codex pick left from when the agent ran on Codex is no Claude model: the turn runs as if the chat had none.
    const chatModel = engineChatModel('claude', meta)
    return turnModel({ chatModel, byHand: chatModel !== undefined && meta.modelByHand, agentModel, picked, fresh })
  }

  /**
   * A single chat's model picked by hand, from the next turn (one cache reload when it differs); commands no longer move it.
   * null puts the chat back on its agent's own model, where commands may set one again. The sidebar order stays. The model must
   * be one the agent's engine runs (Claude's three, a Codex name, or a plain ACP id), so neither CLI is ever handed the other's.
   * An ACP id is checked against the session when the turn starts.
   */
  async setModel(chatId: string, model: string | null): Promise<void> {
    // A due return is Claude before the fit check, so a Claude model is not a choice to stay where the chat moved.
    let cur = await this.d.store.get(chatId)
    if (cur) cur = (await this.returnToClaude(chatId, cur)) ?? cur
    if (model !== null && cur && !cur.group && !modelFits(await this.chatEngineOf(cur), model)) throw new Error(MODEL_REFUSED)
    const meta = await this.d.store.patchInPlace(chatId, (cur) => {
      if (cur.group) return null
      // A named model while the chat runs on its backup is a choice to stay. Default leaves the return in place.
      if (model === null)
        return cur.model === undefined && cur.modelByHand === undefined ? null : { model: undefined, modelByHand: undefined }
      const stayed = cur.engineReturn !== undefined ? { engineReturn: undefined } : {}
      return cur.model === model && cur.modelByHand && cur.engineReturn === undefined ? null : { model, modelByHand: true, ...stayed }
    })
    if (meta) this.d.push({ chatId, kind: 'meta', meta })
  }

  /** Remember the models and thought levels an ACP session advertised, so the pickers can list them. A room has no picker. */
  private async noteAcpOffer(chatId: string, offer: AcpSessionOffer): Promise<void> {
    const meta = await this.d.store.patchInPlace(chatId, (cur) => {
      if (cur.group || sameAcpOffer(cur.acpOffer, offer)) return null
      return { acpOffer: offer }
    })
    if (meta) this.d.push({ chatId, kind: 'meta', meta })
  }

  /** A single chat's permission mode from its next turn; null puts it back on the server's. Only a mode its engine runs (modeFits). */
  async setPermissionMode(chatId: string, mode: ChatMode | null): Promise<void> {
    let cur = await this.d.store.get(chatId)
    if (cur) cur = (await this.returnToClaude(chatId, cur)) ?? cur
    if (mode !== null && cur && !cur.group && !modeFits(await this.chatEngineOf(cur), mode)) throw new Error(MODE_REFUSED)
    const next = mode ?? undefined
    const meta = await this.d.store.patchInPlace(chatId, (cur) =>
      cur.group || cur.permissionMode === next ? null : { permissionMode: next }
    )
    if (meta) this.d.push({ chatId, kind: 'meta', meta })
  }

  /**
   * "Allow and continue" on a row Auto mode's classifier refused: stores a `Bash(<prefix>:*)` rule per prefix and a
   * `Read(//<folder>/**)` rule per folder the command cd's into, for this chat or the row's agent, marks the row so it cannot be
   * allowed twice, and returns the text the client sends as a normal message. Every prefix and folder is checked before any rule
   * is stored. The user's click is the only way a rule gets made.
   */
  async allowBlocked(
    chatId: string,
    toolUseId: string,
    prefixes: string[],
    scope: 'chat' | 'agent',
    folders: string[] = []
  ): Promise<{ rules: string[]; text: string; agent: string }> {
    const { store, push } = this.d
    const meta = await store.get(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    if (meta.inFlight || this.running.has(chatId)) throw new Error(CHAT_BUSY)
    const items = await store.loadItems(chatId)
    const at = items.findIndex((i) => i.type === 'tool' && i.id === toolUseId)
    const item = items[at]
    const agent = item?.type === 'tool' ? (item.agent ?? meta.agentName) : ''
    if (
      item?.type !== 'tool' ||
      item.name !== 'Bash' ||
      item.blockedBy !== 'classifier' ||
      agent === ZUMI_BOT_NAME ||
      meta.workflow ||
      meta.workflowTest !== undefined ||
      !agent
    ) {
      throw new Error(NOT_ALLOWABLE)
    }
    if (item.allowedAs) throw new Error(ALREADY_ALLOWED)
    if (!Array.isArray(prefixes) || !Array.isArray(folders)) throw new Error(ALLOW_COUNT)
    const count = prefixes.length + folders.length
    if (count < 1 || count > MAX_ALLOW) throw new Error(ALLOW_COUNT)
    const command = (item.input as { command?: unknown } | null)?.command
    if (typeof command !== 'string') throw new Error(NOT_ALLOWABLE)
    for (const p of prefixes) {
      const bad = checkPrefix(p, command)
      if (bad) throw new Error(bad)
    }
    // The server's home: a folder rule on it (or above it) would let the agent read ~/.ssh and the like.
    for (const f of folders) {
      const bad = checkFolder(f, command, homedir())
      if (bad) throw new Error(bad)
    }
    const rules = [...new Set([...prefixes.map(ruleOfPrefix), ...folders.map(ruleOfFolder)])]
    let next = meta
    if (scope === 'chat') {
      // Merged in the write, so a second tab's rules are not lost.
      const patched = await store.patchInPlace(chatId, (cur) => ({ allowRules: [...new Set([...(cur.allowRules ?? []), ...rules])] }))
      if (patched) next = patched
    } else {
      if (!this.d.agentRules) throw new Error('Rules are not available')
      for (const rule of rules) await this.d.agentRules.addCli(agent, rule)
    }
    if (scope === 'chat') push({ chatId, kind: 'meta', meta: next })
    // The writes above awaited, so another tab or a room send may have started a turn or added items since the first read:
    // mark the row on a fresh list, and leave the log alone when a turn runs now (its own save would race ours). The rules
    // are stored either way, and the row stays unmarked so Allow can be tried again once the reply ends.
    if (!this.running.has(chatId) && !(await store.get(chatId))?.inFlight) {
      const fresh = await store.loadItems(chatId)
      const k = fresh.findIndex((i) => i.type === 'tool' && i.id === toolUseId)
      if (k >= 0) {
        const out = fresh.map((i, j) => (j === k ? { ...(i as ChatItem & { type: 'tool' }), allowedAs: scope } : i))
        await store.saveItems(chatId, out)
        push({ chatId, kind: 'items', items: [...out], clearStreaming: false })
      }
    }
    // A part run by a shell or interpreter gets the same command refused again, so the agent is told to drop it.
    const text = continueText(rules, scope, agent, isGroup(meta) ? agent : null, gitCFolder(prefixes, command), programsIn(command))
    return { rules, text, agent }
  }

  /** The effort a turn runs at: the chat's own, else for the voice chat the Voice setting, else Medium (engineChatEffort). */
  private turnEffort(engine: Engine, meta: { agentName: string; effort?: Effort }): Effort | undefined {
    const voice = meta.effort === undefined && isVoiceAssistant(meta.agentName) ? this.d.voiceEffort?.() : undefined
    return voice !== undefined && effortFits(engine, voice) ? voice : engineChatEffort(engine, meta)
  }

  /** A single chat's reasoning effort from its next turn (Claude / Antigravity); null or Medium puts it back on the default (stored as absent). */
  async setEffort(chatId: string, effort: Effort | null): Promise<void> {
    let cur = await this.d.store.get(chatId)
    if (cur) cur = (await this.returnToClaude(chatId, cur)) ?? cur
    if (effort !== null && cur && !cur.group && !effortFits(await this.chatEngineOf(cur), effort)) throw new Error(EFFORT_REFUSED)
    const next = effort === null || effort === DEFAULT_EFFORT ? undefined : effort
    const meta = await this.d.store.patchInPlace(chatId, (cur) => (cur.group || cur.effort === next ? null : { effort: next }))
    if (meta) this.d.push({ chatId, kind: 'meta', meta })
  }

  /** As Claude Code leaves plan mode once its plan is approved; a mode the user picked meanwhile stays. */
  private async leavePlan(chatId: string): Promise<void> {
    const meta = await this.d.store.patchInPlace(chatId, (cur) => (cur.permissionMode === 'plan' ? { permissionMode: undefined } : null))
    if (meta) this.d.push({ chatId, kind: 'meta', meta })
  }

  /** Resolves once the chat's current run (if any) has ended and released its claim. */
  async whenIdle(chatId: string): Promise<void> {
    await this.running.get(chatId)?.done.catch(() => {})
  }

  /**
   * Shows another version of a message (single chat or room) and points the Claude sessions at where that version
   * ended. The version's own session is untouched, so the next message resumes it as it was.
   */
  async switchVersion(chatId: string, userId: string, index: number): Promise<void> {
    if (this.running.has(chatId)) throw new Error('Chat is busy')
    // Held while it works so a send cannot start midway, and `done` is the switch itself so whenIdle waits for it.
    // Dropped without release(): its onIdle would wake the task queue, which could start a task in a paused room.
    const r = this.claim(chatId)
    r.done = this.switchTurn(chatId, userId, index).finally(() => {
      if (this.running.get(chatId) === r) {
        this.running.delete(chatId)
        this.freed(chatId)
      }
    })
    return r.done
  }

  private async switchTurn(chatId: string, userId: string, index: number): Promise<void> {
    const { store, push } = this.d
    const meta = await store.get(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    const before = await store.loadVersions(chatId)
    const switched = switchTo(await store.loadItems(chatId), before, userId, index)
    // Already shown: nothing to write, and the sessions stay as the last send left them.
    if (switched.versions === before) return
    const items = switched.items
    // Three writes so a crash never loses a version: switchTo empties the target's slot, so first store the versions with
    // that slot still filled (the current one, filled by switchTo, is overwritten by the next switch anyway), then swap
    // the items, then store the final versions.
    const root = Object.keys(switched.versions).find((k) => switched.versions[k] !== before[k])!
    // A dropped stale empty slot is always the last one (branch reuses it instead of pushing), so no other slot moves
    // and the target's index is the same in both lists.
    const was = before[root]
    const after = switched.versions[root]
    const safe = { current: was.current, list: after.list.map((v, i) => (i === index ? was.list[i] : v)) }
    await store.saveVersions(chatId, { ...switched.versions, [root]: safe })
    await store.saveItems(chatId, items)
    await store.saveVersions(chatId, switched.versions)
    let next: ChatMeta
    if (isGroup(meta)) {
      const points = memberStartsBefore(items, items.length, meta.group.members)
      // Each member's mark follows its stamp, as a single chat's does: a Claude stamp clears a Codex mark.
      next = await store.updateGroup(chatId, (g) => {
        const { compact: _oldCompact, ...rest } = g
        const compact = keptGroupCompact(g.compact, items)
        return withSessionEngines(
          {
            ...rest,
            ...(compact ? { compact } : {}),
            sessions: { ...g.sessions, ...Object.fromEntries(Object.entries(points).map(([m, p]) => [m, p.sessionId])) },
            seen: { ...g.seen, ...Object.fromEntries(Object.entries(points).map(([m, p]) => [m, p.seen])) },
            next: Object.fromEntries(Object.entries(points).flatMap(([m, p]) => (p.next ? [[m, p.next]] : []))),
            queue: [],
            active: [],
            context: undefined // it described the version the members leave
          },
          enginesAfter(g.sessionEngines, points)
        )
      })
    } else {
      const start = startBefore(items, items.length)
      next = await store.update(chatId, {
        sessionId: start.sessionId,
        next: start.next ?? undefined,
        sessionEngine: start.engine,
        compact: keptCompact(meta.compact, items),
        context: undefined
      })
    }
    push({ chatId, kind: 'items', items: [...items], clearStreaming: true })
    push({ chatId, kind: 'meta', meta: next })
  }

  private async sendTurn(
    chatId: string,
    text: string,
    attachments: Attachment[],
    replyTo: string | undefined,
    messageId: string | undefined,
    command: SentCommand | undefined,
    todo: true | undefined,
    auto: true | undefined,
    workflowSent: WorkflowSent | undefined,
    cardAsk: CardAsk | undefined,
    run: RunMark | undefined,
    later: number | undefined,
    picks: PickMark[] | undefined,
    guest: GuestMark | undefined,
    handBack: string | undefined,
    r: Running
  ): Promise<void> {
    const { store, now, newId } = this.d
    const meta = await store.get(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    const history = [...(await store.loadItems(chatId))]
    const quoted = repliedItem(history, replyTo)
    const user: UserItem = {
      type: 'user',
      id: messageId !== undefined && !history.some((i) => i.id === messageId) ? messageId : newId(),
      text,
      ts: now(),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(quoted ? { replyTo: quoted.id } : {}),
      ...(command ? { command } : {}),
      ...(todo ? { todo } : {}),
      ...(workflowSent ? { workflowSent } : {}),
      ...(cardAsk ? { cardAsk } : {}),
      ...(run ? { run } : {}),
      ...(auto ? { auto } : {}),
      ...(later !== undefined ? { later } : {}),
      ...(picks?.length ? { picks } : {}),
      ...(guest ? { guest } : {}),
      ...(handBack ? { handBack } : {})
    }
    // A Run's result never titles the chat: the user did not write it.
    const title =
      meta.title === '' && !run
        ? meta.private
          ? { title: privateTitle(text) || makeTitle(titleFallback(attachments, picks)) || 'New chat', titlePending: undefined }
          : { title: makeTitle(text.trim() ? text : titleFallback(attachments, picks)), titlePending: true as const }
        : {}
    await this.runTurn(chatId, r, meta, {
      history,
      base: history,
      items: [...history, user],
      user,
      patch: title,
      ...(auto ? { extra: { auto } } : {})
    })
  }

  private async rerunTurn(
    chatId: string,
    userId: string,
    text: string | null,
    command: SentCommand | undefined,
    todo: true | undefined,
    r: Running
  ): Promise<void> {
    const { store, now, newId } = this.d
    const meta = await store.get(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    if (isGroup(meta)) throw new Error('A group room reruns a message through the room')
    const stored = [...(await store.loadItems(chatId))]
    const old = stored.find((i): i is UserItem => i.type === 'user' && i.id === userId)
    if (!old) throw new Error('Message not found')
    if (old.run) throw new Error(RUN_ITEM_FIXED)
    const body = text ?? old.text
    if (body.trim() === '' && !old.attachments?.length && !old.picks?.length) throw new Error('Message is empty')
    const user: UserItem = {
      type: 'user',
      id: newId(),
      text: body,
      ts: now(),
      ...(old.attachments?.length ? { attachments: old.attachments } : {}),
      ...(old.replyTo ? { replyTo: old.replyTo } : {}),
      // Never old.command: the new version resolved its own, or none.
      ...(command ? { command } : {}),
      // Resend keeps the flag the message had; an edit has its own, or none.
      ...((text === null ? old.todo : todo) ? { todo: true as const } : {}),
      // Resend keeps the workflow that sent it; an edit is the user's own text.
      ...(text === null && old.workflowSent ? { workflowSent: old.workflowSent } : {}),
      // Resend keeps the routine mark too, so the coach never reads it as typed; an edit is the user's own text.
      ...(text === null && old.auto ? { auto: true as const } : {}),
      // Resend and edit both keep the card context: an edited comment is still read inside its card. An edit drops the
      // comment as first written, so the edited text is what the agent reads.
      ...(old.cardAsk ? { cardAsk: text === null ? old.cardAsk : withoutComment(old.cardAsk) } : {}),
      // The picked elements are part of the message, edited or not (their crops are attachments, kept above).
      ...(old.picks?.length ? { picks: old.picks } : {}),
      // Resend keeps the guest, so the agent still reads who wrote it; an edit is the owner's own text.
      ...(text === null && old.guest ? { guest: old.guest } : {})
    }
    const b = branch(stored, await store.loadVersions(chatId), userId, user)
    const shown = b.items.slice(0, -1)
    // The point is read from the branched list, but what the session holds after it is the stored one: only there can the
    // turn this rewind discards be seen to be the only one, which is the condition for declaring it.
    const start = startBefore(b.items, b.items.length - 1, droppedTurn(stored, userId))
    await this.runTurn(chatId, r, meta, {
      history: shown,
      // Until the turn starts, a failure keeps the chat as it was, not half-branched.
      base: stored,
      items: b.items,
      user: b.items[b.items.length - 1] as UserItem,
      // The meter described the version being left; the new turn reports its own.
      // The mark follows the stamp: a Claude stamp clears a Codex mark.
      patch: {
        sessionId: start.sessionId,
        next: start.next ?? undefined,
        sessionEngine: start.engine,
        compact: keptCompact(meta.compact, shown),
        context: undefined
      },
      versions: b.versions,
      ...(old.picks?.length ? { picksFrom: userId } : {})
    })
  }

  /** A message's picks go to its new version (or back), through PickService; a failure only costs the comparison card. */
  private async rebindPicks(chatId: string, from: string, to: string, text: string): Promise<void> {
    try {
      await this.d.picks?.rebind(chatId, from, to, text)
    } catch (e) {
      console.error('picks rebind failed:', e instanceof Error ? e.message.slice(0, 120) : 'error')
    }
  }

  private async compactTurn(chatId: string, note: string, r: Running): Promise<void> {
    const { store, push } = this.d
    const loaded = await store.get(chatId)
    if (!loaded) throw new Error(`Chat not found: ${chatId}`)
    if (isGroup(loaded)) throw new Error('A group room compacts a member through the room')
    let meta: ChatMeta = (await this.returnToClaude(chatId, loaded)) ?? loaded
    const engine = await this.chatEngineOf(meta)
    const refusal = privateRefusal(meta, engine)
    if (refusal) throw new Error(refusal)
    const caps = this.caps(engine)
    if (!caps.compact) throw new Error(capRefusal(engine, 'compact'))
    // A session the other engine made is nothing this CLI can compact.
    const stale = (meta.sessionEngine ?? 'claude') !== engine
    // Without rewinds a cut point is never forked: the next turn reseeds, so nothing of this session is left to compact.
    const cutGone = !caps.rewind && meta.next !== undefined && 'at' in meta.next
    if (meta.sessionId === null || stale || cutGone || (meta.next !== undefined && 'seed' in meta.next)) throw new Error(NOTHING_TO_COMPACT)
    let items = await store.loadItems(chatId)
    const emulated = isEmulatedCompact(engine)
    const fresh = compactsFresh(engine)
    const compactAfter = items.at(-1)?.id ?? null
    const pathOf = (a: Attachment) => this.d.files.pathOf(chatId, a)
    const updateMeta = async (patch: Partial<Omit<ChatMeta, 'id'>>) => {
      meta = await store.update(chatId, patch)
      push({ chatId, kind: 'meta', meta })
    }
    const errors: unknown[] = []
    try {
      // Compacting the whole run: the CLI's own status events are not passed on, so they can't clear it midway.
      await updateMeta({ inFlight: true, compacting: true })
      const prompt = compactPrompt(note)
      let cut = false
      const compactSeedPrompt = (h: ChatItem[]) => {
        const formatted = withNotes(withPicksAll(withReplies(withCommands(h, meta.agentName, caps.bridges))), pathOf)
        const { summary, items: tail } = sliceAfterCompact(formatted, meta.compact)
        return buildSeedPrompt(tail, compactSummaryPrompt(prompt), SEED_MAX_CHARS, {
          ...(summary !== undefined ? { summary } : {}),
          onCut: () => {
            cut = true
          }
        })
      }
      const res = await this.agentTurn(
        chatId,
        r,
        {
          agentName: meta.agentName,
          model: engineChatModel(engine, meta),
          // The chat's effort, as for the model (another may write the cache again); it runs no tools, so the mode is the server's.
          effort: this.turnEffort(engine, meta),
          sessionId: fresh ? null : meta.sessionId,
          prompt: fresh ? compactSeedPrompt(items) : prompt,
          seedPrompt: emulated ? compactSeedPrompt : () => prompt,
          extraArgs: [],
          disallowedTools: this.d.disallowedToolsFor(meta.agentName),
          allowScope: chatId,
          // Emulated compaction never replaces the stored session id with the summarization run's own; it sets `next` below on success.
          saveSession: emulated ? async () => {} : (sessionId) => updateMeta({ sessionId, next: undefined }),
          resumeAt: meta.next && 'at' in meta.next ? meta.next.at : undefined,
          ...(meta.next && 'at' in meta.next && meta.next.drops !== undefined ? { resumeDrops: meta.next.drops } : {}),
          engine,
          compact: true,
          ...(emulated && meta.compact ? { compactSummary: meta.compact } : {}),
          window: meta.context?.window ?? null,
          saveContext: (context) => updateMeta({ context }),
          // Only for a cut compact to clear: a compact is never told.
          ...(meta.movedNote
            ? { movedNote: meta.movedNote, clearMovedNote: () => this.d.store.patchInPlace(chatId, () => ({ movedNote: undefined })) }
            : {}),
          ...(meta.lost && meta.lost.length > 0 ? { lost: meta.lost } : {}),
          saveLost: (lost) => this.saveLost(chatId, lost)
        },
        {
          get: () => items,
          set: (next) => {
            items = next
          }
        }
      )
      if (emulated && res.ok) {
        const summary = res.text.trim().slice(0, COMPACT_SUMMARY_MAX_CHARS)
        await updateMeta({
          compact: { text: summary, after: compactAfter },
          next: { seed: true, compacted: true }
        })
        if (cut) {
          items = [...items, { type: 'notice', id: this.d.newId(), kind: 'compactCut', text: NOTICE_TEXT.compactCut, ts: this.d.now() }]
          await store.saveItems(chatId, items)
          push({ chatId, kind: 'items', items: [...items], clearStreaming: true })
        }
      }
    } catch (e) {
      errors.push(e)
    } finally {
      await finishStep(errors, () => updateMeta({ inFlight: false, compacting: undefined }))
    }
    if (errors.length > 0) throw errors[0]
  }

  /**
   * The turn send, rerun and an ask run: records the user message, then runs the agent on it.
   * history: the items before the message (the seed and the reply quote read these, never hidden versions).
   * extra: what an asked turn adds to the spec. Resolves to the agent's result, or null when it failed before starting.
   */
  private async runTurn(
    chatId: string,
    r: Running,
    loaded: ChatMeta,
    t: {
      history: ChatItem[]
      base: ChatItem[]
      items: ChatItem[]
      user: UserItem
      patch: Partial<Omit<ChatMeta, 'id'>>
      versions?: Versions
      // A rerun of a message with picked elements: the id of the version being left, whose picks follow the new one.
      picksFrom?: string
      extra?: Pick<TurnSpec, 'systemPrompt' | 'askChain' | 'questionsDenied' | 'auto'>
    }
  ): Promise<TurnResult | null> {
    const { store, push, newId, now } = this.d
    let meta: ChatMeta = loaded
    const { history, user } = t
    let items: ChatItem[] = t.base
    // A usage-limit backup returns to Claude on the first turn after the reset, before this turn's engine is read.
    meta = (await this.returnToClaude(chatId, meta)) ?? meta
    const ref: ItemsRef = {
      get: () => items,
      set: (next) => {
        items = next
      }
    }

    const pushItems = (clearStreaming: boolean) => push({ chatId, kind: 'items', items: [...items], clearStreaming })
    const updateMeta = async (patch: Partial<Omit<ChatMeta, 'id'>>) => {
      // Filming is background work, so its metadata must not reorder the chat list.
      meta = await store.update(chatId, { ...patch, ...(user.run?.proof ? { updatedAt: loaded.updatedAt } : {}) })
      push({ chatId, kind: 'meta', meta })
    }

    // Once agentTurn starts it records, saves and pushes its own outcome; a failure before that is recorded here.
    let started = false
    let reboundFrom: string | undefined
    let result: TurnResult | null = null
    // The meta patch a failure before the save still applies (the message it keeps has its title).
    let kept: Partial<Omit<ChatMeta, 'id'>> = {}
    const errors: unknown[] = []
    const ackStop = new AbortController()
    try {
      const pathOf = (a: Attachment) => this.d.files.pathOf(chatId, a)
      // Read before anything is stored, so the refusal below stores nothing. An agent list that can't be read is still the
      // turn's error after its message, which is kept with its title (a rerun keeps the list it had), as before the refusal.
      const engine = await this.chatEngineOf(meta).catch((e: unknown) => {
        if (!t.versions) {
          items = t.items
          kept = t.patch
        }
        throw e
      })
      const refusal = privateRefusal(meta, engine)
      if (refusal) throw new Error(refusal)
      const bridges = engine === 'local' ? await this.localTodos(meta) : this.caps(engine).bridges
      // The one place every path (send, edit, resend, routine, workflow step) goes through: an agent without ZumiBot's to-do
      // tools is never asked for to-dos. Thrown here, it is this turn's error item and nothing runs.
      if (asksTodos(user) && !bridges) throw new Error(todoRefusal(engine, meta.agentName))
      // A Codex skill is looked up now: one removed since the menu was built is this turn's error, before anything is stored.
      let skills: CodexSkillRef[] | undefined
      // Resolved before this turn's engine is known (a queued message, a resend's kept command): an engine command runs only on
      // its own engine. A Codex skill must not reach Claude as `$name` once the return is due, nor a Claude Code command reach
      // the engine Continue on… moved the chat to (or a Codex skill Antigravity) as typed text.
      const cmdEngine = user.command?.engine
      if (cmdEngine !== undefined && cmdEngine !== engine) {
        throw new Error(
          engine === 'claude'
            ? 'That command is not available once this chat returns to Claude.'
            : `That command is not available while this chat runs on ${ENGINE_LABEL[engine]}.`
        )
      }
      if (engine === 'codex' && user.command?.engine === 'codex') {
        const skill = await this.d.codexSkill?.(meta.cwd, meta.agentName, user.command.name)
        if (!skill) throw new Error(`Codex has no $${user.command.name} skill any more`)
        skills = [skill]
      }
      // For good, and before anything of this turn is stored or read: from here no hosted model sees the chat (private chats,
      // local-models.md). A mark that can't be written ends the turn.
      if (engine === 'local' && !isPrivateChat(meta)) {
        const marked = await store.patchInPlace(chatId, () => ({ private: true }))
        if (!marked) throw new Error(`Chat not found: ${chatId}`)
        meta = marked
        push({ chatId, kind: 'meta', meta })
      }
      // A Claude command reads as one only at the start of the message, so a reply's quote goes after it (messagePrompt).
      const { noted, blocks } = await messagePrompt(user, history, meta.agentName, bridges, pathOf)
      // Optional semantic memory RAG (Mem0 / CortexDB): skips Voice Assistant (which recalls directly in voice_link.py) and slash commands.
      const semanticNote =
        !isVoiceAssistant(meta.agentName) && this.d.semanticRecall
          ? await this.d.semanticRecall.recallNote(chatId, meta.agentName, user.text).catch(() => null)
          : null
      const notedWithMemory = semanticNote ? (noted ? `${noted}\n\n${semanticNote}` : semanticNote) : noted
      // Tell the agent once about any files reverted since its last reply; the stored user bubble stays untouched.
      const reverted = revertNote(history)
      const promptText = reverted ? (notedWithMemory ? `${reverted}\n\n${notedWithMemory}` : reverted) : notedWithMemory
      // Versions first: a failure or crash between the two writes leaves the old tail stored twice, never lost, and
      // the next edit or switch reads the shown item's index (an unmarked original counts as slot 0) and reuses or drops
      // the empty slot this left.
      // `items` stays the unbranched list until the versions are safe, so a failed save here loses nothing.
      if (t.versions) await store.saveVersions(chatId, t.versions)
      items = t.items
      await store.saveItems(chatId, [...items])
      // Once the new version is what is stored: the picks' card follows it, and the next idle shoots its after-shot.
      if (t.picksFrom !== undefined) {
        await this.rebindPicks(chatId, t.picksFrom, user.id, user.text)
        reboundFrom = t.picksFrom
      }
      // `once` drops here, once the turn has started. A refusal before this leaves the hold, so the retry stays on Codex.
      await updateMeta({ inFlight: true, ...t.patch, ...(holdPatch(meta) ?? {}), proofTurn: user.run?.proof })
      pushItems(false)
      // Only for a message the user typed (an edit and a resend too), never a routine's, a workflow's or another agent's ask.
      // Never for a website visitor: the call costs money outside the embed's own cap (website-embed.md).
      const acknowledge = meta.embed || meta.private ? undefined : this.d.acknowledge
      if (acknowledge && !t.extra?.auto && user.from === undefined && !user.run && !isVoiceAssistant(meta.agentName)) {
        const userId = user.id
        acknowledge({
          chatId,
          agent: meta.agentName,
          user,
          lastReply: lastReplyOf(history),
          todos: asksTodos(user) && bridges,
          signal: ackStop.signal
        })
          .then(async (ack) => {
            if (ack === null || ackStop.signal.aborted) return
            // Through `items`, which agentTurn's ref also writes, so its own adds keep the line and its saves store it.
            items = items.map((i) => (i.type === 'user' && i.id === userId ? { ...i, ack } : i))
            pushItems(false)
            await store.saveItems(chatId, [...items])
          })
          .catch((e: unknown) => console.error('acknowledge failed:', chatId, e instanceof Error ? e.message : 'error'))
      }
      // A session the other engine made means nothing to this engine's CLI: the turn starts fresh from the history (expired notice).
      const stale = meta.sessionId !== null && (meta.sessionEngine ?? 'claude') !== engine
      // The engine goes with every session saved, so the other CLI is never handed it; a chat that never ran on Codex keeps its meta.
      const mark = sessionMark(engine)
      const engineMark: Partial<Omit<ChatMeta, 'id'>> =
        mark !== undefined ? { sessionEngine: mark } : meta.sessionEngine !== undefined ? { sessionEngine: undefined } : {}
      let model: { run?: string; save?: string | null }
      switch (engine) {
        case 'claude':
          model = await this.turnModelOf(meta, user)
          break
        // Codex has no command models: its thread runs on a model picked by hand, else the agent file's.
        case 'codex': {
          const pick = engineChatModel('codex', meta)
          model = pick !== undefined ? { run: pick } : {}
          break
        }
        // Antigravity has no command models: its session runs on a model picked by hand, else the agent file's.
        case 'agy': {
          const pick = engineChatModel('agy', meta)
          model = pick !== undefined ? { run: pick } : {}
          break
        }
        // Grok has no command models either: a model picked by hand, else the agent file's.
        case 'grok': {
          const pick = engineChatModel('grok', meta)
          model = pick !== undefined ? { run: pick } : {}
          break
        }
        // A hand pick only: a command's Claude model is not one this agent advertised.
        case 'acp': {
          const pick = engineChatModel('acp', meta)
          model = pick !== undefined ? { run: pick } : {}
          break
        }
        // Nor a Local agent's: a model picked by hand, else the agent file's.
        case 'local': {
          const pick = engineChatModel('local', meta)
          model = pick !== undefined ? { run: pick } : {}
          break
        }
        // Nor a remote agent's: its model is its server's.
        case 'ag-ui':
          model = {}
          break
        default:
          model = assertNever(engine)
      }
      // A command's model is no pick by hand: a later command may still move it.
      if (model.save !== undefined) await updateMeta({ model: model.save ?? undefined, modelByHand: undefined })
      const compactedStart = meta.next !== undefined && 'compacted' in meta.next
      const freshStart = meta.next !== undefined && 'fresh' in meta.next
      const seedNext: NextStart = compactedStart
        ? { seed: true, compacted: true }
        : freshStart
          ? { seed: true, fresh: true }
          : { seed: true }
      const spec: TurnSpec = {
        agentName: meta.agentName,
        model: model.run,
        permissionMode: engineChatMode(engine, meta),
        effort: this.turnEffort(engine, meta),
        sessionId: stale ? null : meta.sessionId,
        prompt: withImages(promptText, blocks),
        seedPrompt: () => {
          const formatted = withNotes(withPicksAll(withReplies(withCommands(history, meta.agentName, bridges))), pathOf)
          const { summary, items: tail } = sliceAfterCompact(formatted, meta.compact)
          return withImages(
            buildSeedPrompt(
              tail,
              promptText,
              SEED_MAX_CHARS,
              summary !== undefined ? { summary, ...(compactedStart ? { compacted: true } : {}) } : undefined
            ),
            blocks
          )
        },
        extraArgs: addDirArgs(items, this.d.files.dirOf(chatId)),
        disallowedTools: this.d.disallowedToolsFor(meta.agentName),
        allowScope: chatId,
        // A run that fails before `init` saves nothing, so `next` survives for the retry.
        // null is saved only on the reseed path: if that run fails before `init` too, the next send reseeds again (keeping compacted/fresh).
        saveSession: (sessionId) =>
          updateMeta({ ...(sessionId === null ? { sessionId, next: seedNext } : { sessionId, next: undefined }), ...engineMark }),
        resumeAt: meta.next && 'at' in meta.next ? meta.next.at : undefined,
        ...(meta.next && 'at' in meta.next && meta.next.drops !== undefined ? { resumeDrops: meta.next.drops } : {}),
        reseed: stale || (meta.next !== undefined && 'seed' in meta.next),
        engine,
        ...(skills ? { skills } : {}),
        ...(freshStart ? { freshStart: true } : {}),
        ...(compactedStart ? { compactedStart: true } : {}),
        ...(meta.compact ? { compactSummary: meta.compact } : {}),
        window: meta.context?.window ?? null,
        saveContext: (context) => updateMeta({ context }),
        ...(meta.context?.used === null ? { hadCompactedContext: true, clearContext: () => updateMeta({ context: undefined }) } : {}),
        setCompacting: (on) => updateMeta({ compacting: on ? true : undefined }),
        ...(user.todo ? { todoAsked: true } : {}),
        ...(user.run?.proof ? { proof: user.run.processId } : {}),
        ...(user.guest ? { guest: true as const } : {}),
        ...(meta.asked ? { asked: true as const } : {}),
        // The prompt follows the chat's origin, kept or not, so its prefix never changes; only the silent end drops with keep.
        ...(meta.workflow ? { systemPrompt: workflowSystem(meta.workflow.name) } : {}),
        ...(meta.workflow && !meta.workflow.keep ? { workflow: true as const } : {}),
        // A step test's chat: the same paragraph, but no run reports for it, so its turn end stays a normal one.
        ...(!meta.workflow && meta.workflowTest !== undefined ? { systemPrompt: workflowSystem(meta.workflowTest) } : {}),
        ...(meta.movedNote
          ? { movedNote: meta.movedNote, clearMovedNote: () => this.d.store.patchInPlace(chatId, () => ({ movedNote: undefined })) }
          : {}),
        ...(meta.lost && meta.lost.length > 0 ? { lost: meta.lost } : {}),
        ...(meta.handoff ? { handoff: meta.handoff } : {}),
        // A task's chat: the questions go on its card (ask_user), where the user answers whenever they like.
        ...(meta.task ? { questionsDenied: TASK_QUESTIONS_DENIED } : {}),
        saveLost: (lost) => this.saveLost(chatId, lost),
        // Only a turn the user started: a routine's, a workflow step's, an asked chat's or a card comment's reply is data
        // that flows elsewhere, and a Run result is no message they typed.
        ...(this.caps(engine).steer &&
        !t.extra?.auto &&
        !meta.workflow &&
        !meta.asked &&
        !user.cardAsk &&
        !user.run &&
        user.from === undefined
          ? { steerable: true as const }
          : {}),
        ...t.extra
      }
      started = true
      const res = await this.agentTurn(chatId, r, spec, ref)
      result = res
      // Both stamps go on the turn's last item: where its session ended, and the id its own prompt went out under.
      if (res.end && items.length > 0) {
        items = [...items.slice(0, -1), { ...items[items.length - 1], end: res.end, ...(res.sent ? { sent: res.sent } : {}) }]
        await store.saveItems(chatId, [...items])
        pushItems(false)
      }
    } catch (e) {
      if (started) errors.push(e)
      // A rerun fails back to the pre-branch list: its meta patch (session cut) never ran, so keeping the branched
      // items would let the next send resume a session that still remembers the hidden tail.
      else {
        items = [...(t.versions ? t.base : items), { type: 'error', id: newId(), text: errorText(e), ts: now() }]
        // The old version is what stays stored, so its picks stay with it.
        const left = t.base.find((i): i is UserItem => i.type === 'user' && i.id === reboundFrom)
        if (reboundFrom !== undefined) await this.rebindPicks(chatId, user.id, reboundFrom, left?.text ?? '')
      }
    } finally {
      ackStop.abort()
      await finishStep(errors, () => updateMeta({ ...kept, inFlight: false, proofTurn: undefined, compacting: undefined }))
      if (!started) {
        await finishStep(errors, () => store.saveItems(chatId, [...items]))
        await finishStep(errors, () => pushItems(true))
      }
    }
    if (errors.length > 0) throw errors[0]
    return result
  }

  /**
   * Runs one agent turn on a claimed chat, in its own turn slot, so several can run under one claim.
   * Every item read and write goes through `ref`, so items another writer adds meanwhile are kept.
   * Does not touch the chat's inFlight flag or title.
   */
  async agentTurn(chatId: string, r: Running, spec: TurnSpec, ref: ItemsRef): Promise<TurnResult> {
    const { store, push, now, newId } = this.d
    const engine: Engine = spec.engine ?? 'claude'
    const current = await store.get(chatId)
    if (current) {
      const refusal = privateRefusal(current, engine)
      if (refusal) throw new Error(refusal)
    }
    // A visitor's chat runs on the embed spec alone; anything short of a full spec on a Claude agent refuses the turn.
    const embedRun = await this.embedRunOf(chatId, engine)
    const embed = embedRun.spec
    const embedRefusal = embedRun.refusal
    // The two engines that run the Claude CLI, for what depends on the CLI itself: its session log, hooks, temp folder and flags.
    const claudeCli = engine === 'claude' || engine === 'local'
    // None of ZumiBot's bridges, desktop, processes, memory, file tracking or keep-warm pings reach a visitor's run.
    const caps = embed
      ? { ...this.caps(engine), bridges: false, desktop: false, processes: false, memory: false, files: false, keepWarm: false }
      : engine === 'local'
        ? { ...this.caps(engine), bridges: false }
        : this.caps(engine)
    // The to-do bridge apart from the others: it is the one a Local chat may have.
    const todos = engine === 'local' ? current !== null && (await this.localTodos(current)) : caps.bridges
    // The embed's agent as it is now, not the one the chat was made under (the owner may have changed it since).
    if (embed) spec = { ...spec, agentName: embed.agent, extraArgs: embed.extraArgs, disallowedTools: embed.disallowedTools }
    // Without rewinds (ACP has no fork at a point) a cut point starts a fresh session from the history instead, as in Phase 1:
    // that is how Edit, Resend and Fork work on Antigravity, Grok and ACP agents.
    if (!caps.rewind && spec.resumeAt !== undefined) spec = { ...spec, resumeAt: undefined, reseed: true }
    // Engines without native compaction (Antigravity, Grok, ACP, AG-UI) emulate Compact via a silent, tool-less summary turn.
    const emulatedCompact = spec.compact === true && isEmulatedCompact(engine)
    const history = [...ref.get()]
    // The next turn after a hookless Pause: the run was cancelled, so the agent must not assume its last tools finished.
    const fromEnd = [...history].reverse().findIndex((i) => i.type === 'user')
    const userIndex = fromEnd < 0 ? -1 : history.length - 1 - fromEnd
    const beforeUser = userIndex > 0 ? history[userIndex - 1] : undefined
    if (!spec.compact && PAUSE_CANCELS[engine] && beforeUser?.type === 'notice' && beforeUser.kind === 'userPaused') {
      const note =
        'Your previous run was cancelled because the user paused this task. Continue from where you left off; check interrupted work before repeating it.'
      // A reseed builds its own prompt from the history and the original message, so the note has to ride that too.
      const baseSeed = spec.seedPrompt
      spec = {
        ...spec,
        prompt: withTrailingText(spec.prompt, note),
        seedPrompt: (items) => withTrailingText(baseSeed(items), note)
      }
      const user = history[userIndex]
      if (user?.type === 'user') history[userIndex] = { ...user, text: `${user.text}\n\n${note}` }
    }
    const turnMessage = [...history].reverse().find((i) => i.type === 'user')?.id ?? null // spend caps: whose turn this is
    // A remote agent's input: the whole visible history with this turn's message last (or from the stored compact summary onward),
    // built once per turn, so a reseed sends it too. The adapter never reads the prompt on normal turns, so nothing else of this turn
    // (a note, a seed) reaches the remote host. Each message reads as a seed reads it (its command filled, its reply quoted).
    const aguiInput: AguiMessage[] | null =
      engine === 'ag-ui'
        ? aguiMessages(withPicksAll(withReplies(withCommands(history, spec.agentName, caps.bridges))), spec.compactSummary)
        : null
    /**
     * A remote agent's launch, then what this turn would send: a chat that holds another engine's turn would hand local file
     * contents and command output quoted there to the remote host, and attachments are never sent. Checked before the turn
     * touches its session, and again by every attempt (a reseed too), so an edit outside Agent Studio between two is refused.
     */
    const aguiCheck = async (): Promise<{ endpoint: string; launch: AguiLaunch } | { error: string }> => {
      const l = await this.aguiLaunch(spec.agentName)
      if ('error' in l) return l
      if (foreignHistory(history)) return { error: AGUI_TEXT.otherEngine }
      const own = history.find((i) => i.type === 'user' && i.id === turnMessage)
      if (!spec.compact && own?.type === 'user' && (own.attachments?.length ?? 0) > 0) return { error: AGUI_TEXT.noAttachments }
      return l
    }
    const previousEnd = [...history]
      .reverse()
      .find((i) => i.end?.session === spec.sessionId && (spec.author === undefined || i.end.agent === spec.author))?.end
    const start =
      spec.sessionId === null || spec.reseed
        ? null
        : spec.resumeAt !== undefined
          ? { session: spec.sessionId, at: spec.resumeAt }
          : previousEnd
            ? { session: previousEnd.session, at: previousEnd.at }
            : null
    // A base the other engine's run of this agent left no longer matches the chat's session: until this attempt publishes, none.
    const keptBase = this.sideBases.get(`${chatId}\n${spec.agentName}`)
    if (keptBase && sideBaseEngine(keptBase) !== engine) this.sideBases.delete(`${chatId}\n${spec.agentName}`)
    let sideBase = this.sideBases.get(`${chatId}\n${spec.agentName}`) ?? null
    if (sideBase) {
      sideBase.active = true
      sideBase.live = null
      if (sideBase.codex) Object.assign(sideBase.codex, codexPoint(start))
      else sideBase.start = start
    }
    let clean = new CleanPoint()
    const clearSideLive = () => {
      if (sideBase) sideBase.live = null
    }
    const slot: TurnSlot = {
      get agent() {
        return spec.author ?? null
      },
      handle: null,
      pending: new Map(),
      browserPending: new Set(),
      vaultPending: new Set(),
      screenPending: new Set(),
      tabPending: new Set(),
      inputPending: new Set(),
      twinHeld: new Map(),
      disposeBrowser: null,
      disposeDesktop: null,
      answer: null,
      answerQuestions: null,
      answerPlan: null
    }
    // Mid-turn steers (docs/architecture/mid-turn-messages.md): only a turn the user started on an engine that takes them, never a compaction.
    const steering = spec.steerable === true && caps.steer && !spec.compact && !embed
    // Accepted steers the CLI has not echoed back yet; handed back to the front of the tray when a run ends without them.
    const unreadSteers = new Map<string, QueuedTask>()
    // Accepted while no run was up (the turn still preparing it, or between attempts): written as the next run starts.
    const unsentSteers = new Map<string, UserContent>()
    let steersClosed = false // the turn is ending: a steer now would have no run to read it
    // A steer's ack line that came before the CLI read it: it goes on the bubble when that lands.
    const steerAcks = new Map<string, string>()
    const steerAckStop = new AbortController()
    const giveBack = async (ids: string[]): Promise<void> => {
      for (const id of ids) steerAcks.delete(id) // a task again: it gets its own line when it runs as a turn
      await store
        .returnSteers(chatId, ids)
        .then((meta) => push({ chatId, kind: 'meta', meta }))
        .catch((err: unknown) => {
          if (!(err instanceof Error && err.message.startsWith('Chat not found'))) console.error('steers not handed back:', errorText(err))
        })
    }
    const writeUnsent = (h: RunHandle): void => {
      if (unsentSteers.size === 0) return
      const back = [...unsentSteers].flatMap(([id, content]) => (h.steer?.(content, id) ? [] : [id]))
      unsentSteers.clear()
      if (back.length === 0) return
      for (const id of back) unreadSteers.delete(id)
      later(() => giveBack(back))
    }
    if (steering) {
      // A file is read by its path: the running CLI reaches the attachments folder only when it started with it.
      const dir = this.d.files.dirOf(chatId)
      const hasDir = spec.extraArgs.some((a, i) => a === '--add-dir' && spec.extraArgs[i + 1] === dir)
      const turnUser = [...history].reverse().find((i): i is UserItem => i.type === 'user')
      // Like the turn's own message, a steer gets a line on how the agent takes it in (docs/architecture/ui.md, Ack line).
      const ackSteer = (user: UserItem) => {
        const acknowledge = this.d.acknowledge
        if (!acknowledge || isVoiceAssistant(spec.agentName)) return
        acknowledge({ chatId, agent: spec.agentName, user, lastReply: '', todos: false, signal: steerAckStop.signal, earlier: turnUser })
          .then((ack) => {
            if (ack === null || steerAckStop.signal.aborted) return
            if (!ref.get().some((i) => i.type === 'user' && i.id === user.id)) {
              if (unreadSteers.has(user.id)) steerAcks.set(user.id, ack)
              return
            }
            ref.set(ref.get().map((i) => (i.type === 'user' && i.id === user.id ? { ...i, ack } : i)))
            saveAndPush(false)
          })
          .catch((e: unknown) => console.error('acknowledge failed:', chatId, e instanceof Error ? e.message : 'error'))
      }
      slot.steer = async (task) => {
        if (steersClosed || forkIgnored !== undefined || r.reason !== null) return false
        if (needsAttachmentDir(task.attachments) && !hasDir) return false
        const user = steeredItem(task, task.ts)
        const { noted, blocks } = await messagePrompt(user, ref.get(), spec.agentName, todos, (a) => this.d.files.pathOf(chatId, a))
        const content = withImages(noted, blocks)
        if (steersClosed || r.reason !== null) return false
        // Stored before it is written: the CLI may echo it back before this resolves.
        push({ chatId, kind: 'meta', meta: await store.addSteer(chatId, task) })
        const h = slot.handle
        if (!steersClosed && r.reason === null) {
          unreadSteers.set(task.id, task)
          if (h === null) {
            unsentSteers.set(task.id, content)
            ackSteer(user)
            return true
          }
          if (h.steer?.(content, task.id)) {
            ackSteer(user)
            return true
          }
          unreadSteers.delete(task.id)
        }
        push({ chatId, kind: 'meta', meta: await store.dropSteer(chatId, task.id) })
        return false
      }
    }
    // The run's audit tap, made once the meta is read (before any spawn); every answer below tells it why a call ran or not.
    let tap: AuditTap | null = null
    // A visitor's turn that ran past its time limit: stopped by the timer below, and ended with the timeout copy, not a Stop notice.
    let embedTimedOut = false
    // This attempt's sandbox network list (null: not sandboxed), and whether an on-list fetch runs without a card: only in auto
    // mode, where no card would have been shown before; in every other mode it gets the card it always got.
    let sandboxNet: string[] | null = null
    let sandboxAutoFetch = false
    // A contained attempt's container: the hosts its network proxy refused are added to the tool result they came during.
    let container: ContainerRun | null = null
    // Read each time: a group member renamed mid-turn signs the rest of its turn, and its pushes, with the new name.
    const by = () => (spec.author === undefined ? {} : { agent: spec.author })
    // Every item the turn adds carries its turn id; all but notices and errors carry its author.
    const stamp = (item: ChatItem): ChatItem => ({
      ...item,
      ...(item.type === 'notice' || item.type === 'error' ? {} : by()),
      ...(spec.turnId === undefined ? {} : { turn: spec.turnId })
    })
    // The attempt's folder (the chat's folder or worktree): an ACP edit's card may be remembered only while its paths stay inside.
    let runCwd = ''
    // Two turns may hold cards with the same CLI request id; a turn only touches its own.
    const ownCard = (i: ChatItem, id: string): i is Extract<ChatItem, { type: 'approval' }> =>
      i.type === 'approval' && i.id === id && i.turn === spec.turnId
    const texts: string[] = []
    // Capabilities and IPC paths of this turn's browser and desktop: never in a chat item.
    const privateValues = new Map<string, string>()
    // The vault values of this attempt's agent (API keys) and the scrubber for its streamed text; empty when the agent has none.
    let scrub: ReadonlyMap<string, string> = new Map()
    let deltas = new DeltaScrubber(scrub)
    let thoughts = new DeltaScrubber(scrub) // the thinking stream's own: a held tail must never cross into the reply's
    let thinkStart: number | null = null // when the thinking block now streaming began
    // One key for every attempt of this turn, so a reseed retry adds to the same touch.
    const todoKey = randomUUID()
    const turnLabel = todoLabel(history)
    // Only ours: an attempt that runs without the bridge (none wired, or it failed to start) may have someone else's
    // tool of that name, which asks like any other.
    let todoBridged = false
    const ownTodo = (name: string) => todoBridged && todoTool(name)
    let vaultBridged = false // as todoBridged: only our own bridge's tool skips the card
    const ownVault = (name: string) => vaultBridged && vaultTool(name)
    // A guest's turn runs without ZumiBot's no-card bridges (docs/architecture/invites.md, Safety): the agent never sees their tools.
    // Only the chat's own to-dos stay. Its connector reads are denied below, and its own tools keep the owner's approvals.
    const guestTurn = spec.guest === true
    // Antigravity in Auto runs ask-first; ZumiBot answers each request (autoJudge.ts). Never a guest's or a visitor's turn.
    const judging = new Map<string, AbortController>()
    const judgedTurn =
      this.d.agyJudge !== undefined && engine === 'agy' && !guestTurn && !embed && runMode(this.d.permissionMode, spec.permissionMode) === 'auto'
    // Single chats only: a room hands work over by @mention, Zumi Bot never delegates, and /compact runs no tools. The ask tool
    // is a bridge: an engine without `bridges` (remote) gets none.
    const askable =
      this.d.askTurns !== undefined &&
      spec.author === undefined &&
      spec.agentName !== ZUMI_BOT_NAME &&
      !spec.compact &&
      caps.bridges &&
      !guestTurn
    let askBridged = false // as todoBridged: only our own bridge's tool skips the card
    const ownAsk = (name: string) => askBridged && isAskTool(name)
    // Runs the user drives: not a routine or workflow (`auto`), not an A→B asked run, not Zumi Bot, not a Compact. The user
    // approves every look on a card, so the tool itself is never one the CLI or a rule asks about.
    const screenableRun =
      spec.auto !== true &&
      spec.workflow !== true &&
      spec.asked !== true &&
      (spec.askChain ?? []).length === 0 &&
      spec.agentName !== ZUMI_BOT_NAME &&
      !spec.compact &&
      caps.bridges &&
      !guestTurn
    const screenable = this.d.screenTurns !== undefined && screenableRun
    let screenBridged = false // as todoBridged: only our own bridge's tool skips the CLI's card
    // The same runs as the screen, on Claude only (the env reaches its Bash), never sandboxed or contained: the helper talks to a
    // socket on the host, and sudo cannot raise a sandboxed process anyway. A function: the isolation level is read later.
    const inputable = () => this.d.inputTurns !== undefined && screenableRun && engine === 'claude' && isolationOf() === 'off'
    let tabBridged = false // as todoBridged: only our own bridge's tools skip the CLI's card, since the first call has its own
    const ownTab = (name: string) => tabBridged && tabTool(name)
    const ownScreen = (name: string) => screenBridged && name === SCREEN_TOOL_NAME
    // Zumi Bot, and the Voice Assistant read-only, never a Compact. Neither joins a room; the author check keeps a room turn out.
    // Only a message the user typed to Zumi Bot may change routines and workflows: Jarvis hands a change to Zumi Bot.
    const voiceReader = isVoiceAssistant(spec.agentName)
    const automatable =
      this.d.automationTurns !== undefined &&
      spec.author === undefined &&
      (spec.agentName === ZUMI_BOT_NAME || voiceReader) &&
      !spec.compact &&
      !embed &&
      engine === 'claude' &&
      !guestTurn
    // Never for a guest's message either: it is not the owner's typing (belt: a guest turn gets no automation bridge at all).
    const automationWritable = spec.auto !== true && !guestTurn && !voiceReader
    let automationBridged = false // as todoBridged: only our own bridge's tools skip the card
    // A delete is never ours to allow: it always gets the user's card.
    const ownAutomation = (name: string) => automationBridged && automationTool(name) && !confirmOnly(name)
    // The attempt's claude.ai connector tool prefixes (its own run config's); {} on Codex and before an attempt reads it.
    let runPrefixes: Readonly<Record<string, ConnectorId>> = {}
    let runOff: readonly ConnectorId[] = []
    const isolationOf = (): IsolationLevel => this.d.isolation?.levelOf(ruleAgent()) ?? 'off'
    let processBridged = false // as todoBridged: only our own bridge's tools skip the card, and never start, which runs a command
    let desktopBridged = false
    // The spawned agent's recall scope, read once per turn with the system prompt; null = off (no bridge, no paragraph).
    let recallScope: RecallScope | null = null
    let recallBridged = false // as todoBridged: only our own bridge's tools skip the card
    let miniAppBridged = false
    let ownedMiniApps: Set<string> = new Set()
    const miniAppCreates = new Set<string>() // this turn's miniapps_create tool uses: their result's id becomes owned
    const isServerGatedBridgeTool = (name: string): boolean =>
      (miniAppBridged && MINIAPP_GATED_TOOLS.has(name)) ||
      (processBridged && name === PROCESS_START_TOOL) ||
      (desktopBridged && DESKTOP_ACTION_SET.has(name))
    // One-shot credits recorded when Claude CLI's own can_use_tool approves a gated bridge tool, so the IPC server does not raise a second card.
    const cliApprovedCredits: Array<{ toolName: string; key: string }> = []
    const creditClaudeBridge = (toolName: string, input: unknown) => {
      if (engine === 'claude' && isServerGatedBridgeTool(toolName)) {
        cliApprovedCredits.push({ toolName, key: canonicalBridgeKey(toolName, input) })
      }
    }
    let memoryBridged = false // as todoBridged: only our own bridge's tools skip the card
    const ownMemory = (name: string) => memoryBridged && name.startsWith(MEMORY_TOOL_PREFIX)
    const ownRecall = (name: string) => recallBridged && name.startsWith(RECALL_TOOL_PREFIX)
    const ownMiniApp = (name: string, input: unknown): boolean => {
      if (!miniAppBridged) return false
      if (name === MINIAPP_LIST_TOOL || name === MINIAPP_GET_TOOL) return true
      // A new sandboxed app grants nothing (no trust, no schedule): no card, except while the turn plans.
      if (name === MINIAPP_CREATE_TOOL) return !planning()
      if (name === MINIAPP_SET_DATA_TOOL) {
        if (planning()) return false
        const id = (input as { id?: unknown } | null)?.id
        return typeof id === 'string' && ownedMiniApps.has(id)
      }
      return false
    }
    let mem0Bridged = false // opt-in Mem0 MCP bridge (off by default): auto-allowed only when attached by us
    const ownMem0 = (name: string) => mem0Bridged && name.startsWith(MEM0_TOOL_PREFIX)
    const ownProcess = (name: string) => processBridged && name.startsWith(PROCESS_TOOL_PREFIX) && name !== PROCESS_START_TOOL
    // A turn that started in Plan plans until its plan card is approved: no process starts or unapproved mini-app writes before that.
    let planApproved = false
    const planning = () => spec.permissionMode === 'plan' && !planApproved
    const todoUses = new Set<string>()
    let todoSpawned = false // an attempt reached the CLI, so the agent read the list's state
    let todoReadRev: number | undefined // the list's rev as the latest note read it; none when that read failed
    let cardAsked = false // the agent put questions on its task card: the turn end tells notifications
    // What a stop killed in this agent's last turn. A plain resume is told (a cut run or a seed starts from before that
    // turn); either way it stays stored until an attempt's CLI is heard from, so a run that never started keeps it.
    // A compact is never told: /compact is its whole message. A plain one leaves the note for the next turn, but one that
    // cuts the session (after a rewind) drops that turn as any cut run does, and the next turn resumes plainly from it.
    let movedStored = spec.movedNote !== undefined && !spec.compact
    let movedClearing = false
    const clearMoved = async () => {
      try {
        await spec.clearMovedNote?.()
        movedStored = false
      } catch {
        // Keep it for the next turn if storage failed.
      }
    }
    const lost = spec.compact ? [] : (spec.lost ?? [])
    let lostStored = (spec.lost?.length ?? 0) > 0 && spec.saveLost !== undefined && (!spec.compact || spec.resumeAt !== undefined)
    let lostClearing = false // tried once per turn: a store that keeps failing must not be written on every event
    const saveLost = async (descriptions: string[] | null): Promise<boolean> => {
      try {
        await spec.saveLost?.(descriptions)
        return true
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Chat not found')) return true
        // Only the code: an fs error names the data folder. Bookkeeping never fails a turn.
        const code = (err as { code?: unknown } | null)?.code
        console.error('lost subagents not saved:', chatId, typeof code === 'string' ? code : 'error')
        return false
      }
    }
    const withLostNote = (content: UserContent): UserContent => {
      const note = lostNote(lost)
      return note === null ? content : withTrailingText(content, note)
    }

    const pushItems = (clearStreaming: boolean) => push({ chatId, kind: 'items', items: [...ref.get()], clearStreaming, ...by() })
    // The last assistant/tool item this turn adds carries the memory line, so it sits where the work ended.
    let lastWork: string | null = null
    const add = (item: ChatItem) => {
      if (item.type === 'assistant' || item.type === 'tool') lastWork = item.id
      if (item.type === 'tool') timeCall('tool', (t) => t.tool(chatId, costAgent, item.name))
      ref.set([...ref.get(), stamp(item)])
    }
    // Memory files this turn wrote, by tool id (existence is read at the call, before the write lands).
    const memoryUses = new Map<string, { file: string; existedAtUse: boolean; tool: string }>()
    const memoryTouched = new Map<string, 'saved' | 'updated'>()
    let memoryDir: string | null = null
    const noteMemoryUse = (id: string, name: string, input: unknown) => {
      if (memoryDir === null || !['Write', 'Edit', 'MultiEdit'].includes(name)) return
      const fp = (input as { file_path?: unknown } | null)?.file_path
      if (typeof fp !== 'string') return
      const resolved = resolve(fp)
      // Strictly inside, as a direct child: a `..` escape or a subfolder is not this agent's memory.
      if (!resolved.startsWith(resolve(memoryDir) + sep) || dirname(resolved) !== resolve(memoryDir) || basename(resolved) === MEMORY_INDEX)
        return
      memoryUses.set(id, { file: resolved, existedAtUse: existsSync(resolved), tool: name })
    }
    const noteMemoryResult = (id: string, isError: boolean) => {
      const u = memoryUses.get(id)
      if (!u || isError) return
      // Once saved it stays saved: a later edit of the same file adds nothing.
      if (!memoryTouched.has(u.file)) memoryTouched.set(u.file, u.tool === 'Write' && !u.existedAtUse ? 'saved' : 'updated')
    }
    const addAssistant = (text: string, cut?: SessionCut) => {
      texts.push(text)
      add({ type: 'assistant', id: newId(), text, ts: now(), ...(cut ? { cut } : {}) })
    }
    const addNotice = (kind: NoticeKind, text: string = NOTICE_TEXT[kind]) => add({ type: 'notice', id: newId(), kind, text, ts: now() })
    // Once a turn: a reseed's second attempt that falls back again says nothing new.
    let unguardedNoticed = false
    const addError = (t: string, limit?: LimitHit) => {
      add({ type: 'error', id: newId(), text: redactPrivate(t, privateValues), ts: now(), ...(limit ? { limit } : {}) })
    }
    // The reset of the usage limit that rejected a request of this turn (null: unknown); a routine reads it off the error.
    let limitResets: number | null | undefined
    // The session last saved, and the one the CLI reported; a failed save is retried at the end.
    let savedSession = spec.sessionId
    let wantedSession: string | null | undefined
    // Per attempt: when its run started, and whether a result with a cost came back (else the usage log is searched).
    let attemptStart = 0
    let costSeen = false
    let lastCost: RunCost | null = null // this attempt's previous result: a late steer's second turn reports a total of both
    let baseline: Promise<ModelSpends | null> | null = null // read before the run starts: the run appends its own cost-state
    let costReport: Promise<void> = Promise.resolve()
    let spendKey = '' // this attempt's key for its live spend
    // Mission Control's cost of this turn, none for Compact. A throw never reaches the turn.
    const turnCost = spec.compact ? undefined : this.d.turnCost
    const costAgent = spec.author ?? spec.agentName
    const costCall = (what: string, fn: (t: NonNullable<typeof turnCost>) => void): void => {
      if (!turnCost) return
      try {
        fn(turnCost)
      } catch (err) {
        console.error(`turn cost ${what} failed`, err)
      }
    }
    const timeCall = (what: string, fn: (t: NonNullable<typeof this.d.turnTimes>) => void): void => {
      if (spec.compact || !this.d.turnTimes) return
      try {
        fn(this.d.turnTimes)
      } catch (err) {
        console.error('turn time ' + what + ' failed', err)
      }
    }
    let spent = new Map<string, number>() // the highest price seen per request this attempt
    let attemptSession: string | null = null // from this attempt's init only, so a retry never inherits the last one's
    let attemptResume: string | null = null
    // This attempt's prompt uuid: a fresh one per attempt, since a reseed writes its prompt again under a new id.
    let attemptPrompt: string = randomUUID()
    // The last session-log entry the CLI wrote in this attempt: where the session can be cut to.
    let tip: string | null = null
    // Set while a cut run (resume + resume-at) is the attempt: the session id it resumed from.
    let cutFrom: string | null = null
    let forkIgnored: string | null | undefined // the CLI version, once --fork-session was seen to be ignored
    const saveSession = async (id: string | null) => {
      await spec.saveSession(id)
      savedSession = id
    }
    // Streamed text not yet covered by a complete assistant message; kept when the reply ends without one.
    let partial = ''
    const flushPartial = () => {
      if (partial) {
        if (emulatedCompact) texts.push(partial)
        else addAssistant(partial)
      }
      partial = ''
    }

    // Event-driven saves are chained so the turn can await them before finishing.
    let pending: Promise<unknown> = Promise.resolve()
    const later = (fn: () => Promise<unknown>) => {
      pending = pending.then(fn).catch(() => {})
    }
    // The context meter, saved like the items: a save not yet started takes the latest, so a burst is one write.
    let window = spec.window ?? null
    let model: string | null = null
    let context: ContextUse | null = null
    let contextWaiting = false
    const saveContext = (next: ContextUse) => {
      context = next
      // The `keepWarm` cap: a ping warms a prompt cache, which a Codex thread has none of, so its contexts arm no slot.
      if (caps.keepWarm) {
        try {
          this.d.onContext?.(chatId, spec.agentName, next)
        } catch (err) {
          console.error('onContext failed', err)
        }
      }
      if (!spec.saveContext || contextWaiting) return
      contextWaiting = true
      later(() => {
        contextWaiting = false
        return spec.saveContext!(context!)
      })
    }
    // A save not yet started covers every event before it: a long chat is written once per burst, not once per event.
    let saveWaiting = false
    const saveAndPush = (clearStreaming: boolean) => {
      if (!saveWaiting) {
        saveWaiting = true
        // Reads the items when the save runs, so an item another writer appended meanwhile is not overwritten.
        later(() => {
          saveWaiting = false
          return store.saveItems(chatId, [...ref.get()])
        })
      }
      pushItems(clearStreaming)
    }
    // Set once the chat is loaded (its cwd is needed); events only arrive after that. Never built for the moderator or a Compact's tools.
    let tracker: FileTracker | null = null
    // The tracker's work already runs; only the save waits its turn, so the turn's final `await pending` covers it.
    const track = (p: Promise<{ itemId: string; change: FileChange } | null>) => {
      later(async () => {
        const hit = await p
        if (!hit) return
        patchTool(hit.itemId, (t) => ({ changes: [...(t.changes ?? []), hit.change] }))
        saveAndPush(false)
      })
    }
    // A Codex patch changes several files at once; they land on the one tool item together.
    const trackMany = (itemId: string, p: Promise<FileChange[]>) => {
      later(async () => {
        const got = await p
        if (got.length === 0) return
        patchTool(itemId, (t) => ({ changes: [...(t.changes ?? []), ...got] }))
        saveAndPush(false)
      })
    }
    // A result's images (a screenshot) become the chat's files on its tool row. Never the built-in browser's, desktop's or shared
    // screen's: those stay out of the chat on purpose (vault-filled pages, the user's own screen).
    const keepImages = (toolUseId: string, images: ToolImage[]) => {
      const tool = ref.get().find((i) => i.type === 'tool' && i.id === toolUseId && i.turn === spec.turnId)
      if (tool?.type !== 'tool' || privateToolOf(tool.name) !== null) return
      const sink = this.d.files
      if (!sink.saveImage) return
      later(async () => {
        const saved = await saveToolImages({ saveImage: (c, n, b) => sink.saveImage!(c, n, b) }, chatId, images)
        if (saved.length === 0) return
        patchTool(toolUseId, (t) => ({ images: [...(t.images ?? []), ...saved] }))
        saveAndPush(false)
      })
    }
    const patchTool = (id: string, patch: (t: Extract<ChatItem, { type: 'tool' }>) => Partial<Extract<ChatItem, { type: 'tool' }>>) => {
      ref.set(ref.get().map((i) => (i.type === 'tool' && i.id === id && i.turn === spec.turnId ? { ...i, ...patch(i) } : i)))
    }

    // The agent lets a room's notification say who is waiting.
    const pushApprovals = (computer = false) => this.pushPending(chatId, spec.author ?? spec.agentName, computer)
    const blockTool = (toolUseId: string | null) => {
      if (toolUseId !== null) patchTool(toolUseId, () => ({ blocked: true }))
    }
    // answeredTs: when the card stopped waiting on the user, so Turn X-ray can show the wait (set once).
    const setApproval = (id: string, status: ApprovalStatus) => {
      ref.set(ref.get().map((i) => (ownCard(i, id) ? { ...i, status, answeredTs: i.answeredTs ?? now() } : i)))
    }
    const approvalOf = (id: string) => ref.get().find((i) => ownCard(i, id))
    const reply = (message: object): boolean => slot.handle?.send(message) ?? false
    // Ends every card still waiting: the CLI cannot be answered any more.
    const endPending = () => {
      for (const c of judging.values()) c.abort()
      judging.clear()
      if (slot.pending.size === 0) return
      const entries = [...slot.pending.entries()]
      slot.pending.clear()
      for (const abort of slot.twinHeld.values()) abort.abort()
      slot.twinHeld.clear()
      for (const [id, p] of entries) {
        setApproval(id, 'unanswered')
        p.bridge?.resolve({ allow: false, reason: DENIED_BY_USER }, { kind: 'unanswered' })
      }
      ref.set(ref.get().map((i) => (entries.some(([id]) => ownCard(i, id)) ? unthink(i) : i)))
      saveAndPush(false)
      pushApprovals()
    }
    const allowedKeys = () => {
      let set = this.allowed.get(spec.allowScope)
      if (!set) {
        set = new Set()
        this.allowed.set(spec.allowScope, set)
      }
      return set
    }
    // Read when used, so a group member renamed mid-turn follows (spec.author). A single chat's agentName is fixed at
    // turn start: a rule saved after a rename mid-turn lands under the old name, which the next start's prune drops.
    const ruleAgent = () => spec.author ?? spec.agentName
    // Only the item's name and the field: the stamp, the ref and the item id are the browser's, not the chat's.
    const fillRowInput = (input: unknown): { item: string; field: string } => {
      const { item, field } = (input !== null && typeof input === 'object' ? input : {}) as { item?: unknown; field?: unknown }
      let name: string | null = null
      if (typeof item === 'string' && this.d.vaultItemName) {
        try {
          name = this.d.vaultItemName(item, ruleAgent())
        } catch {
          name = null
        }
      }
      return { item: name ?? 'unknown item', field: isFillField(field) ? field : 'unknown field' }
    }
    slot.answer = (requestId, decision) => {
      const p = slot.pending.get(requestId)
      if (!p) return
      // A question card needs answers, not a decision: chats:answer only knows Skip (deny); allow is ignored.
      if (p.toolName === QUESTION_TOOL) {
        if (decision === 'deny') slot.answerQuestions?.(requestId, null)
        return
      }
      // A plan is approved or sent back, never remembered: every allow-* is a plain approval.
      if (p.toolName === PLAN_TOOL) {
        slot.answerPlan?.(requestId, decision !== 'deny', null)
        return
      }
      slot.pending.delete(requestId)
      const item = approvalOf(requestId)
      let status: ApprovalStatus = 'unanswered'
      if (decision === 'deny') {
        if (p.bridge) {
          status = 'denied'
          blockTool(item?.toolUseId ?? null)
          p.bridge.resolve({ allow: false, reason: DENIED_BY_USER }, { kind: 'deniedByUser' })
        } else if (reply(denyResponse(requestId, DENIED_BY_USER))) {
          status = 'denied'
          blockTool(item?.toolUseId ?? null)
          tap?.decided(requestId, { kind: 'deniedByUser' })
        }
      } else if (p.bridge || reply(allowResponse(requestId, p.input))) {
        // A delete (or a once-only ACP card) is allowed once whatever was pressed: its card offers no other choice, and no answer may remember it.
        // So is a step rule's refused tool, and Allow for this step outside a workflow room (the map holds only those).
        const held = this.workflowRules.get(chatId)
        // A rule the workflow couldn't keep (a long command, a 101st rule) would make every later save of it fail, so that call is only allowed once.
        // A connector write is remembered only while its Remember switch is on (read now, not at card time), and never for a step.
        const given =
          p.connector !== undefined && (decision === 'allow-step' || !this.d.connectorRemembers?.(p.connector)) ? 'allow-once' : decision
        const stepRule =
          given === 'allow-step' && held && !stepRuleRefused(p.toolName) ? stepRuleOf(p.toolName, p.shown ?? p.input, ruleAgent()) : null
        const kept =
          confirmOnly(p.toolName) || isMiniAppConfirmOnly(p.toolName) || p.onceOnly
            ? 'allow-once'
            : given === 'allow-step' && (!stepRule || !stepRuleFits(stepRule, held ?? []))
              ? 'allow-once'
              : given
        status =
          kept === 'allow-chat'
            ? 'allowed-chat'
            : kept === 'allow-agent'
              ? 'allowed-agent'
              : kept === 'allow-step'
                ? 'allowed-step'
                : 'allowed-once'
        const auditDecision: AuditDecision = {
          kind: 'approvedByUser',
          scope: kept === 'allow-chat' ? 'chat' : kept === 'allow-agent' ? 'agent' : kept === 'allow-step' ? 'step' : 'once'
        }
        if (p.bridge) p.bridge.resolve({ allow: true }, auditDecision)
        else {
          tap?.decided(requestId, auditDecision)
          creditClaudeBridge(p.toolName, p.input)
        }
        if (kept === 'allow-chat') allowedKeys().add(allowKey(p.toolName, p.input))
        else if (kept === 'allow-agent') this.d.agentRules?.add(ruleAgent(), ruleOf(p.toolName, p.shown ?? p.input))
        else if (kept === 'allow-step' && held && stepRule) {
          this.workflowRules.set(chatId, withStepRule(held, stepRule))
          try {
            this.d.onStepRule?.(chatId, stepRule)
          } catch (err) {
            const code = (err as { code?: unknown } | null)?.code
            console.error('onStepRule failed', typeof code === 'string' ? code : 'error')
          }
        }
      }
      setApproval(requestId, status)
      saveAndPush(false)
      pushApprovals()
    }
    slot.answerQuestions = (requestId, answers, twin) => {
      const p = slot.pending.get(requestId)
      if (!p) return
      slot.pending.delete(requestId)
      // The user answered (or skipped) before the twin decided: its call stops, and a decision that still lands is dropped.
      slot.twinHeld.get(requestId)?.abort()
      slot.twinHeld.delete(requestId)
      const item = approvalOf(requestId)
      let patch: Partial<Extract<ChatItem, { type: 'approval' }>> = { status: 'unanswered' }
      if (answers === null) {
        if (reply(denyResponse(requestId, SKIPPED_BY_USER))) {
          patch = { status: 'skipped' }
          blockTool(item?.toolUseId ?? null)
          tap?.decided(requestId, { kind: 'deniedByUser' }, { skipped: true })
        }
      } else if (reply(allowResponse(requestId, { ...(p.input as object), answers }))) {
        patch = { status: 'answered', answers, ...(twin ? { twin } : {}) }
        tap?.decided(requestId, twin ? { kind: 'answeredByTwin' } : { kind: 'approvedByUser', scope: 'once' }, { answers })
        spec.onAnswered?.()
        // Only the user's own answers teach the twin, never its own.
        if (!twin) {
          void store
            .get(chatId)
            .then((meta) => {
              if (chatSource(meta) === 'open') this.d.twin?.learn(ruleAgent(), p.input, answers)
            })
            .catch(() => {})
        }
      } else if (twin) {
        // The CLI is gone: nothing was sent, so the twin's answer never counted.
        if (twin.state === 'answered') this.d.twin?.dropped(twin.entry, 'The reply ended before the answer was sent.')
      }
      ref.set(ref.get().map((i) => (ownCard(i, requestId) ? unthink({ ...i, ...patch, answeredTs: i.answeredTs ?? now() }) : i)))
      saveAndPush(false)
      pushApprovals()
    }

    slot.answerPlan = (requestId, approve, feedback) => {
      const p = slot.pending.get(requestId)
      if (!p) return
      slot.pending.delete(requestId)
      let patch: Partial<Extract<ChatItem, { type: 'approval' }>> = { status: 'unanswered' }
      // Approving sends the input back unchanged: the CLI's tool restores the earlier permission mode itself. A process that
      // started in plan mode has none, so the CLI would go on in `default` and ask before every edit: it gets the server's.
      // Only on an engine with the `plan` cap: one without sends no plan, so no card of its own could have started in it.
      const startedInPlan = caps.plan && spec.permissionMode === 'plan'
      if (approve) {
        const toMode = startedInPlan
          ? [{ type: 'setMode' as const, mode: this.d.permissionMode, destination: 'session' as const }]
          : undefined
        if (reply(allowResponse(requestId, p.input, toMode))) {
          patch = { status: 'approved' }
          tap?.decided(requestId, { kind: 'approvedByUser', scope: 'once' }, { approved: true })
          planApproved = true
          if (startedInPlan) {
            this.leavePlan(chatId).catch((err: unknown) => {
              const code = (err as { code?: unknown } | null)?.code
              console.error('plan mode not left:', typeof code === 'string' ? code : 'error')
            })
          }
        }
      } else if (reply(denyResponse(requestId, planSentBack(feedback, engine)))) {
        patch = { status: 'sent-back', ...(feedback === null ? {} : { feedback }) }
        tap?.decided(requestId, { kind: 'deniedByUser' }, { approved: false, ...(feedback === null ? {} : { feedback }) })
      }
      if (patch.status !== 'unanswered') spec.onAnswered?.()
      ref.set(ref.get().map((i) => (ownCard(i, requestId) ? { ...i, ...patch, answeredTs: i.answeredTs ?? now() } : i)))
      saveAndPush(false)
      pushApprovals()
    }

    // A tool whose card is still pending (or never answered) must not be marked blocked by later CLI events.
    const unansweredCard = (toolUseId: string) =>
      ref.get().some((i) => i.type === 'approval' && i.toolUseId === toolUseId && (i.status === 'pending' || i.status === 'unanswered'))

    // What the subagents this turn dispatches do; set just before the run starts. A /compact runs no tools.
    let dispatched: DispatchRecorder | null = null
    // The agent's own subagents running when a Stop (or a shutdown) was asked for. The CLI's SIGINT aborts its running
    // query first, so it may close them `failed` before it exits: still running at the end is not the only sign of a kill.
    // The pause's cap stops the handle itself, with nothing running, so it notes nothing.
    const atStop = new Set<string>()
    slot.onStop = () => {
      for (const c of judging.values()) c.abort()
      for (const d of dispatched?.entries() ?? []) if (d.parent === null && d.status === 'running') atStop.add(d.id)
      // Release any IPC bridge calls waiting on a server-side approval card immediately so the child exits cleanly.
      let released = false
      for (const [id, p] of [...slot.pending.entries()]) {
        if (!p.bridge) continue
        slot.pending.delete(id)
        setApproval(id, 'unanswered')
        p.bridge.resolve({ allow: false, reason: DENIED_BY_USER }, { kind: 'unanswered' })
        released = true
      }
      if (released) {
        saveAndPush(false)
        pushApprovals()
      }
    }
    // Pause, on main runs only (single chats and room members, never a Compact): the hook blocks the agent's own new
    // calls while the chat's flag exists. Per attempt: the agent's calls still open, and its responses ("rounds") in
    // which the hook blocked a call. Rounds, not calls: a response of parallel calls is blocked all at once, before the
    // agent has read a single block, and it must still get to write its status.
    // Claude's hook is a --settings; Codex's a hook on the app-server's argv (codexHooks below), so only while its cap is on.
    const claudePause =
      !spec.compact && !embed && claudeCli && this.d.pauseHook && this.d.tmp
        ? { settings: this.d.pauseHook.settings, flag: this.d.tmp.pauseFlagOf(chatId) }
        : null
    const codexPause =
      !spec.compact && engine === 'codex' && caps.pause && this.d.codexPauseHook && this.d.tmp
        ? { hook: this.d.codexPauseHook, flag: this.d.tmp.pauseFlagOf(chatId) }
        : null
    const pause = claudePause ?? codexPause
    const openCalls = new Set<string>()
    let blockedRounds = 0
    // The response the latest main-thread calls came in: its API message id when the stream has one (on Codex, the id the
    // mapper gives each response), and whether a result came back since it began. The CLI runs tools while a response still streams, so a result can land between
    // two calls of one response: the id keeps them together. Without an id, a call after a result starts a new one.
    let round: { message: string | null; sawResult: boolean; blocked: boolean } | null = null
    let blockedNow = false // this event was a call the hook blocked: the only event that may reach the cap
    // Every main run, not a Compact (it runs no tools); the CLI keeps only the last --settings, so buildArgs merges them into one.
    const vaultGuard = !spec.compact && claudeCli ? this.d.vaultGuard : undefined
    // Codex's: the same main runs, as hooks on the app-server's argv. Codex skips an untrusted hook silently, so the runner ends a
    // run before any thread unless codex lists them trusted; only then may the agent's API keys be in its env.
    const codexVault =
      engine === 'codex' && !spec.compact && caps.vaultKeys && this.d.codexVaultHooks?.length ? this.d.codexVaultHooks : null
    // The pause hook goes with them, one set trusted and checked together, so a run has both or (after a failed check) neither.
    const codexHooks = codexVault || codexPause ? [...(codexVault ?? []), ...(codexPause ? [codexPause.hook] : [])] : null
    // Grok's: the vault guard on a turn, the block of every tool on a Compact (grokGuard.ts).
    const grokGuard =
      engine === 'grok' && caps.vaultKeys ? ((spec.compact ? this.d.grok?.guards?.side : this.d.grok?.guards?.vault) ?? null) : null
    // Pause uses no hook on these engines: it cancels the owned run (ACP session/cancel then the tree kill, AG-UI abort).
    const cancelOnPause = PAUSE_CANCELS[engine] && !spec.compact
    let capStopped = false // the server ended the run for the pause: no stopped notice, finishPause adds its own
    if (cancelOnPause)
      slot.onPause = () => {
        capStopped = true
        for (const c of judging.values()) c.abort()
        const entries = [...slot.pending.entries()]
        for (const [id, p] of entries) {
          slot.pending.delete(id)
          setApproval(id, 'denied')
          if (p.bridge) p.bridge.resolve({ allow: false, reason: 'The user paused this task.' }, { kind: 'deniedByHook', hook: 'pause' })
          else reply(denyResponse(id, 'The user paused this task.'))
        }
        if (entries.length > 0) {
          saveAndPush(false)
          pushApprovals()
        }
        slot.handle?.stop()
      }
    /**
     * Server-side approval gate shared by zumibot_miniapps, zumibot_processes, zumibot_desktop and zumibot_computer IPC servers.
     * Uses the chat’s ApprovalCard even when the provider runs in Auto mode.
     * On Claude, consumes the one-shot credit from the CLI's own permissionRequest so the user never sees a second card.
     */
    const approveBridgeCall = async (req: BridgeApprovalRequest): Promise<BridgeApprovalVerdict> => {
      if (req.signal.aborted || r.reason) return { allow: false, reason: DENIED_BY_USER }
      // Claude and Codex pause through their hook, which lets a call that had passed it, and a subagent's, finish.
      if (cancelOnPause && (this.pauseFlags.has(chatId) || capStopped)) {
        tap?.bridgeDecided(req.toolName, req.input, { kind: 'deniedByHook', hook: 'pause' })
        return { allow: false, reason: 'The user paused this task.' }
      }
      if (embed) {
        tap?.bridgeDecided(req.toolName, req.input, { kind: 'deniedByZumiBot', why: 'embed' })
        return { allow: false, reason: EMBED_COPY.denied }
      }
      if (spec.compact) return { allow: false, reason: 'No tools while compacting' }
      if (processBridged && req.toolName === PROCESS_START_TOOL && planning()) {
        return { allow: false, reason: PROCESS_REFUSALS.plan }
      }
      if (engine === 'claude') {
        const key = canonicalBridgeKey(req.toolName, req.input)
        const idx = cliApprovedCredits.findIndex((c) => c.toolName === req.toolName && c.key === key)
        if (idx >= 0) {
          cliApprovedCredits.splice(idx, 1)
          return { allow: true }
        }
      }
      const ruled = this.d.toolGate?.(chatId, req.toolName, req.input) ?? null
      if (ruled && !ruled.allow) {
        tap?.bridgeDecided(req.toolName, req.input, { kind: 'deniedByRule' })
        return { allow: false, reason: ruled.deny }
      }
      // A rule the user agreed to for an unattended run covers the call, as it does on Claude: nobody is there to answer a card.
      if (ruled) {
        tap?.bridgeDecided(req.toolName, req.input, { kind: 'allowedByWorkflowRule' })
        return { allow: true }
      }
      const requestId = this.d.newId()
      const shownInput = scrubValue(req.input, scrub)
      const held = new Set([...slot.pending.keys()].map((id) => approvalOf(id)?.toolUseId ?? null))
      const openRows = ref.get().filter((i) => i.type === 'tool' && i.turn === spec.turnId && i.result === null && !held.has(i.id))
      const row = rowOfCall(req, openRows as Extract<ChatItem, { type: 'tool' }>[])
      const toolUseId = row?.id ?? null
      const card = {
        type: 'approval' as const,
        id: requestId,
        toolUseId,
        toolName: req.toolName,
        input: shownInput,
        description: null,
        reason: null,
        onceOnly: true as const,
        ts: now()
      }
      const place = (entry: ChatItem) => {
        const items = ref.get()
        const stamped = stamp(entry)
        const at = toolUseId === null ? -1 : items.findIndex((i) => i.type === 'tool' && i.id === toolUseId)
        ref.set(at < 0 ? [...items, stamped] : [...items.slice(0, at + 1), stamped, ...items.slice(at + 1)])
      }
      return await new Promise<BridgeApprovalVerdict>((resolve) => {
        let settled = false
        const finish = (v: BridgeApprovalVerdict) => {
          if (settled) return
          settled = true
          req.signal.removeEventListener('abort', onAbort)
          resolve(v)
        }
        const onAbort = () => {
          if (slot.pending.delete(requestId)) {
            tap?.bridgeDecided(req.toolName, req.input, { kind: 'unanswered' })
            setApproval(requestId, 'unanswered')
            saveAndPush(false)
            pushApprovals()
          }
          finish({ allow: false, reason: DENIED_BY_USER })
        }
        place({ ...card, status: 'pending' })
        slot.pending.set(requestId, {
          toolName: req.toolName,
          input: req.input,
          shown: shownInput,
          onceOnly: true,
          bridge: {
            resolve: (verdict, decision) => {
              tap?.bridgeDecided(req.toolName, req.input, decision)
              finish(verdict)
            },
            row: row?.sure ? row.id : null,
            withdraw: onAbort
          }
        })
        req.signal.addEventListener('abort', onAbort, { once: true })
        saveAndPush(false)
        pushApprovals(isHostDesktopTool(req.toolName))
        if (this.d.approvalRisk && !desktopTool(req.toolName)) {
          store
            .get(chatId)
            .then((meta) =>
              isPrivateChat(meta)
                ? null
                : this.d.approvalRisk!(chatId, {
                    toolName: req.toolName,
                    input: riskInput(req.toolName, shownInput),
                    description: null,
                    reason: null
                  })
            )
            .then(
              (risk) => {
                if (!risk || !slot.pending.has(requestId)) return
                ref.set(ref.get().map((i) => (ownCard(i, requestId) ? { ...i, risk } : i)))
                saveAndPush(false)
              },
              () => {}
            )
        }
      })
    }
    const notePause = (e: RunEvent) => {
      blockedNow = false
      if (e.kind === 'toolUse') {
        const message = e.message ?? null
        const fresh = round === null || (message !== null && round.message !== null ? message !== round.message : round.sawResult)
        if (fresh) round = { message, sawResult: false, blocked: false }
        openCalls.add(e.id)
      } else if (e.kind === 'toolResult') {
        openCalls.delete(e.toolUseId)
        round ??= { message: null, sawResult: false, blocked: false }
        round.sawResult = true
        if (e.isError && e.content.includes(PAUSE_MARKER) && this.pauseFlags.has(chatId)) {
          blockedNow = true
          if (!round.blocked) {
            round.blocked = true
            blockedRounds++
          }
        }
      }
    }
    // An agent that keeps trying tools never ends on its own. Judged only on a block, never when an allowed call closes:
    // after its last result the agent always gets a request to read it and write its status. Stopping is safe only with
    // nothing mid-flight: none of its own calls (a parallel one the hook let through before the pause) and no subagent.
    const pauseCap = () => {
      if (capStopped || blockedRounds < PAUSE_BLOCK_CAP || openCalls.size > 0 || !slot.handle) return
      if (dispatched?.entries().some((d) => d.status === 'running')) return
      capStopped = true
      slot.handle.stop()
    }
    const onRunEvent = (e: RunEvent) => {
      if (movedStored && !movedClearing) {
        movedClearing = true
        later(clearMoved)
      }
      // The CLI runs, so it has its message: the note (or the rewind that made it moot) is spent. Not at spawn: a spawn
      // error (a missing folder) only shows at the end, and that run told the agent nothing.
      if (lostStored && !lostClearing) {
        lostClearing = true
        later(async () => {
          if (await saveLost(null)) lostStored = false
        })
      }
      // Once the fork was ignored the run is being stopped; nothing it still sends may be recorded or stamped.
      if (forkIgnored !== undefined) return
      dispatched?.event(e)
      tap?.event(e)
      if (pause) notePause(e)
      if (e.kind === 'entry') clean.entry(e.uuid)
      else if (e.kind === 'toolUse') clean.toolUse(e.id)
      else if (e.kind === 'toolResult') clean.toolResult(e.toolUseId)
      // Not on Codex: its only entry is the running turn's own id, which comes as the turn ends; its base keeps the turn it started from.
      if (sideBase && engine === 'claude') {
        const at = clean.get()
        sideBase.live = attemptSession !== null && at !== null ? { session: attemptSession, at } : null
      }
      switch (e.kind) {
        case 'init':
          // The same id after a cut run means the original session may be written to: stop before it is.
          if (cutFrom !== null && e.sessionId === cutFrom) {
            forkIgnored = e.version ?? null
            slot.handle?.stop()
            break
          }
          // A remote agent's handle starts one run per interrupt round, each on the same thread: a repeat has nothing new.
          if (e.sessionId === attemptSession) break
          wantedSession = e.sessionId
          attemptSession = e.sessionId
          if (sideBase && engine === 'claude' && clean.get() !== null) sideBase.live = { session: e.sessionId, at: clean.get()! }
          if (e.sessionId !== savedSession) later(() => saveSession(e.sessionId))
          break
        case 'entry':
          tip = e.uuid
          break
        case 'userReplay': {
          // The CLI took a steer in: its bubble goes here, between what the agent did before and after reading it.
          const task = unreadSteers.get(e.uuid)
          if (!task) break // the turn's own prompt, echoed too
          unreadSteers.delete(e.uuid)
          const ack = steerAcks.get(e.uuid)
          steerAcks.delete(e.uuid)
          add({ ...steeredItem(task, now()), ...(ack !== undefined ? { ack } : {}) })
          saveAndPush(false)
          later(async () => push({ chatId, kind: 'meta', meta: await store.dropSteer(chatId, task.id) }))
          break
        }
        case 'textDelta':
          partial += e.text
          if (!emulatedCompact) push({ chatId, kind: 'delta', text: e.text, ...by() })
          break
        case 'thinkingDelta':
          if (emulatedCompact) break
          if (thinkStart === null) thinkStart = now()
          push({ chatId, kind: 'delta', text: e.text, thought: true, ...by() })
          break
        case 'thinking': {
          if (emulatedCompact) break
          const end = now()
          add({ type: 'thinking', id: newId(), text: e.text, ts: Math.min(e.startedAt ?? thinkStart ?? end, end), doneTs: end })
          thinkStart = null
          // Clears the live thought it replaces; the block ends before any reply text of its request streams.
          saveAndPush(true)
          break
        }
        case 'assistantText':
          partial = ''
          if (emulatedCompact) {
            texts.push(e.text)
            break
          }
          // Never on Codex: its one entry is the turn's own id, sent as the turn ends, so the turn's end stamp is its only cut point.
          addAssistant(
            e.text,
            claudeCli && typeof wantedSession === 'string' && tip !== null
              ? { session: wantedSession, at: tip, ...engineField(engine) }
              : undefined
          )
          saveAndPush(true)
          break
        case 'toolUse':
          if (emulatedCompact) break
          // The list is the panel's: its calls show as the reply's to-do lines (the touch), never as rows.
          if (ownTodo(e.name)) {
            todoUses.add(e.id)
            break
          }
          noteMemoryUse(e.id, e.name, e.input)
          if (e.name === MINIAPP_CREATE_TOOL) miniAppCreates.add(e.id)
          add({
            type: 'tool',
            id: e.id,
            name: e.name,
            input: e.name === FILL_TOOL ? fillRowInput(e.input) : browserTool(e.name) || tabTool(e.name) ? {} : e.input,
            result: null,
            isError: false,
            blocked: false,
            ts: now()
          })
          saveAndPush(false)
          break
        case 'toolResult':
          if (emulatedCompact) break
          if (todoUses.delete(e.toolUseId)) break
          if (miniAppCreates.delete(e.toolUseId) && !e.isError) {
            const made = createdMiniAppId(e.content)
            if (made) ownedMiniApps.add(made)
          }
          noteMemoryResult(e.toolUseId, e.isError)
          // The agent has its result while the card still waits: it gave the call up (a timeout of its own), so a late Allow runs nothing.
          for (const p of [...slot.pending.values()]) if (p.bridge?.row === e.toolUseId) p.bridge.withdraw()
          patchTool(e.toolUseId, (tool) => ({
            result:
              tool.name === FILL_TOOL
                ? fillResultLine(e.content, e.isError)
                : browserTool(tool.name)
                  ? e.isError
                    ? 'Browser command failed.'
                    : 'Browser command completed.'
                  : desktopTool(tool.name)
                    ? e.isError
                      ? 'Desktop command failed.'
                      : 'Desktop command completed.'
                    : // Only the count and the names: the rest of an item (user, sites, variable) is not the chat's to keep.
                      tool.name === VAULT_ITEMS_TOOL
                      ? vaultRowResult(e.content, e.isError)
                      : // Shared or not, never the frame or the tool's text.
                        tool.name === SCREEN_TOOL_NAME
                        ? screenRowResult(e.content, e.isError)
                        : tabTool(tool.name)
                          ? tabRowResult(e.content, e.isError)
                          : e.content,
            isError: e.isError,
            doneTs: now(),
            ...(e.isError && e.content === APPROVAL_REQUIRED && !unansweredCard(e.toolUseId) ? { blocked: true } : {})
          }))
          saveAndPush(false)
          if (e.images && this.d.files.saveImage) keepImages(e.toolUseId, e.images)
          if (tracker && !e.isError) {
            const item = ref.get().find((i) => i.type === 'tool' && i.id === e.toolUseId && i.turn === spec.turnId)
            if (item?.type === 'tool' && (item.name === 'Edit' || item.name === 'Write')) {
              const itemId = item.id
              track(tracker.own(item, e.detail).then((change) => (change ? { itemId, change } : null)))
            } else if (item?.type === 'tool' && item.name === 'ApplyPatch') {
              trackMany(item.id, tracker.ownPatch(item, e.detail))
            } else if (item?.type === 'tool' && item.name === 'AcpEdit' && (engine === 'acp' || engine === 'agy' || engine === 'grok')) {
              // An ACP diff is a whole file's old and new text, or a hunk of it; the file on disk settles which (exact copies or none).
              trackMany(item.id, tracker.ownAcp(item, e.detail))
            }
          }
          break
        case 'subToolUse':
          tracker?.subUse(e)
          break
        case 'subToolResult': {
          // Called here, not in the chain: its disk read must start before the subagent's next step can change the file.
          // A Codex subagent's patch or a Grok one's edit lands its changes as the main thread's do; anything else is a Claude subagent's Edit/Write.
          const patch = tracker?.subPatch(e) ?? null
          if (patch) trackMany(patch.itemId, patch.changes)
          else if (tracker) track(tracker.subResult(e))
          break
        }
        case 'permissionRequest': {
          // Only where a pause cancels the run. Claude's and Codex's hook lets subagents finish, so their requests are answered as ever.
          if (cancelOnPause && (this.pauseFlags.has(chatId) || capStopped)) {
            reply(denyResponse(e.requestId, 'The user paused this task.'))
            tap?.decided(e.requestId, { kind: 'deniedByHook', hook: 'pause' })
            break
          }
          // A visitor's run: every request, a question and a plan too, is denied before any card, rule or remembered approval.
          if (embed) {
            reply(denyResponse(e.requestId, EMBED_COPY.denied))
            tap?.decided(e.requestId, { kind: 'deniedByZumiBot', why: 'embed' })
            break
          }
          // Compaction runs no tools: every permission request (and question/plan) is denied before any card, rule or remembered approval.
          if (spec.compact) {
            reply(denyResponse(e.requestId, 'No tools while compacting'))
            break
          }
          // The to-do tools only touch this chat's list, and the user can undo any change in the panel: no card, rule or risk hint.
          if (ownTodo(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'todos' })
            break
          }
          // The vault tool only lists what the user granted this agent, without a secret: no card, rule or risk hint.
          if (ownVault(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'vault' })
            break
          }
          // The user decides each look on its own card, so no CLI card, rule or risk hint ever covers it.
          if (ownScreen(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'screen' })
            break
          }
          // The user allows the tab on its own card, before anything of it is read, so no CLI card, rule or risk hint covers it.
          if (ownTab(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'tab' })
            break
          }
          // An ask runs nothing itself: every tool the asked agent uses goes through that agent's own approvals.
          if (ownAsk(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'ask' })
            break
          }
          // Zumi Bot's reads, saves and edits: the bridge refuses a write the user did not send, and the user sees every change.
          if (ownAutomation(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'automation' })
            break
          }
          // Recall only reads the chats the agent's own setting covers, which the user turned on: no card, rule or risk hint.
          if (ownRecall(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'recall' })
            break
          }
          // An agent's own memory, as on Claude: its folder only, refused by the server while the turn plans. No card.
          if (ownMemory(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'memory' })
            break
          }
          // Mini-App list/get and creator-agent set_data skip the approval card; non-owner set_data and update ask normally.
          if (ownMiniApp(e.toolName, e.input)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'miniapps' })
            break
          }
          // Opt-in Mem0 MCP bridge: user explicitly enabled Mem0 MCP for their agents, so skip manual approval cards.
          if (ownMem0(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'recall' })
            break
          }
          // list, logs, wait and stop touch only this chat's processes and start nothing: no card, rule or risk hint.
          if (ownProcess(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            break
          }
          // Refused before any card while the turn still plans: the bridge would refuse it after the user's yes.
          if (processBridged && e.toolName === PROCESS_START_TOOL && planning()) {
            reply(denyResponse(e.requestId, PROCESS_REFUSALS.plan))
            break
          }
          // Codex asks for an MCP call in Ask mode, and our bridge then asks for the same one: only the bridge's card counts. Never
          // for an ACP agent, whose own words are all that name the tool.
          if (engine === 'codex' && isServerGatedBridgeTool(e.toolName)) {
            reply(allowResponse(e.requestId, e.input))
            break
          }
          // A delete in a turn the user did not type is refused before any card: the bridge would refuse it after the user's yes.
          if (automationBridged && !automationWritable && confirmOnly(e.toolName)) {
            reply(denyResponse(e.requestId, WRITE_REFUSED))
            tap?.decided(e.requestId, { kind: 'deniedByZumiBot', why: 'writeRefused' })
            break
          }
          // Nobody reads an A→B chat live: the asked agent's question goes back to the asker in its reply instead.
          if (spec.questionsDenied !== undefined && e.toolName === QUESTION_TOOL) {
            reply(denyResponse(e.requestId, spec.questionsDenied))
            tap?.decided(e.requestId, { kind: 'deniedByZumiBot', why: 'questionsDenied' })
            break
          }
          // A feature's own rule for the chat's questions (Autopilot's spec writer: at most 5, or none): the line goes back to the agent.
          const gated = e.toolName === QUESTION_TOOL ? (this.d.questionGate?.(chatId, e.input) ?? null) : null
          if (gated !== null) {
            reply(denyResponse(e.requestId, gated))
            tap?.decided(e.requestId, { kind: 'deniedByZumiBot', why: 'questionsDenied' })
            break
          }
          // A run's own allow list (Autopilot's card chats): inside it no card, outside it a denial the run turns into the card's
          // question. Never for a question or a plan, which keep their own paths.
          const ruled =
            e.toolName === QUESTION_TOOL || e.toolName === PLAN_TOOL ? null : (this.d.toolGate?.(chatId, e.toolName, e.input) ?? null)
          if (ruled !== null) {
            if (ruled.allow) {
              reply(allowResponse(e.requestId, e.input))
              tap?.decided(e.requestId, { kind: 'allowedByWorkflowRule' })
              creditClaudeBridge(e.toolName, e.input)
            } else {
              reply(denyResponse(e.requestId, ruled.deny))
              tap?.decided(e.requestId, { kind: 'deniedByRule' })
            }
            break
          }
          // A sandboxed agent's fetch: an off-list host is refused with a line, never a card, so no approval can widen the list
          // mid-turn. An on-list one runs without a card only in auto mode; otherwise it gets its usual card below.
          if (sandboxNet !== null && e.toolName === 'WebFetch') {
            const host = hostOfFetch(e.input)
            if (host === null || !hostAllowed(host, sandboxNet)) {
              reply(denyResponse(e.requestId, WEBFETCH_BLOCKED(host ?? 'that address')))
              tap?.decided(e.requestId, { kind: 'deniedBySandbox', target: host })
              break
            }
            if (sandboxAutoFetch) {
              reply(allowResponse(e.requestId, e.input))
              tap?.decided(e.requestId, { kind: 'allowedByAllowlist', host })
              break
            }
          }
          // A repeated id must not add a second card or answer twice.
          if (slot.pending.has(e.requestId) || judging.has(e.requestId) || approvalOf(e.requestId)) break
          // A claude.ai connector's call: a read never asks, a write in a run the user did not type is refused before any card, and a
          // write the user can answer asks (its memory applies only while the service's Remember switch is on).
          const call = connectorCallOf(e.toolName, runPrefixes)
          let remembering = false
          if (call) {
            // The CLI denies an off connector already; this is the belt, ahead of every other branch, with no card.
            if (runOff.includes(call.id)) {
              reply(denyResponse(e.requestId, guestTurn ? GUEST_CONNECTORS_OFF : offRefusal(call.id)))
              tap?.decided(e.requestId, { kind: 'deniedByZumiBot', why: 'connectorOff' })
              break
            }
            if (isReadTool(call.id, call.tool)) {
              reply(allowResponse(e.requestId, e.input))
              tap?.decided(e.requestId, { kind: 'allowedByZumiBot', why: 'connectorRead' })
              break
            }
            if (spec.auto) {
              reply(denyResponse(e.requestId, unattendedRefusal(call.id, call.tool)))
              tap?.decided(e.requestId, { kind: 'deniedByZumiBot', why: 'connectorUnattended' })
              break
            }
            remembering = this.d.connectorRemembers?.(call.id) === true
          }
          const memoryAllowed = !call || remembering
          // The card, a risk hint and a remembered rule are copies that get stored or shown: scrubbed. The CLI is answered
          // with the raw input (slot.pending), or an approved command would run with a label where its key should be.
          const shownInput = scrubValue(e.input, scrub)
          const shownText = (t: string | null): string | null => (t === null ? null : scrubText(t, scrub))
          const base = {
            type: 'approval' as const,
            id: e.requestId,
            toolUseId: e.toolUseId,
            toolName: e.toolName,
            input: browserTool(e.toolName) ? {} : shownInput,
            description: browserTool(e.toolName) ? null : shownText(e.description),
            reason: browserTool(e.toolName) ? null : shownText(e.reason),
            ts: now(),
            ...(call ? { connector: { id: call.id, tool: call.tool, remember: remembering } } : {})
          }
          // Places a card right after its own tool row, else appends.
          const place = (card: ChatItem) => {
            const items = ref.get()
            const item = stamp(card)
            const at = e.toolUseId === null ? -1 : items.findIndex((i) => i.type === 'tool' && i.id === e.toolUseId)
            ref.set(at < 0 ? [...items, item] : [...items.slice(0, at + 1), item, ...items.slice(at + 1)])
          }
          // A question needs the user's own answers and a plan the user's own decision: chat memory and agent rules never auto-allow them.
          // Nor a routine or workflow delete (by its name, whoever serves it), which is the user's yes each time.
          const needsUser = e.toolName === QUESTION_TOOL || e.toolName === PLAN_TOOL
          const askEveryTime = needsUser || confirmOnly(e.toolName) || isMiniAppConfirmOnly(e.toolName)
          // An ACP call no rule may hold (an unclassified call, or an edit whose paths leave the chat's folder): asked every time
          // with Allow once and Deny only. Judged on the raw input the agent is answered for, never the scrubbed copy.
          const onceOnly =
            !needsUser && (engine === 'acp' || engine === 'agy' || engine === 'grok') && !acpRememberable(e.toolName, e.input, runCwd)
          // While it plans, the agent should only read: no remembered rule may say yes to more. The Claude CLI holds that itself.
          const remembered = !askEveryTime && !onceOnly && !(engine !== 'claude' && planning())
          const card = onceOnly ? { ...base, onceOnly: true as const } : base
          // Jev's guess of a waiting card's risk. A question or a plan runs nothing, so it has no risk to guess; a delete's card
          // already names exactly what goes.
          const guessRisk = () => {
            if (!this.d.approvalRisk || askEveryTime || browserTool(e.toolName)) return
            const { requestId } = e
            store
              .get(chatId)
              .then((meta) =>
                isPrivateChat(meta)
                  ? null
                  : this.d.approvalRisk!(chatId, {
                      toolName: e.toolName,
                      input: riskInput(e.toolName, shownInput),
                      description: shownText(e.description),
                      reason: shownText(e.reason)
                    })
              )
              .then(
                (risk) => {
                  // Too late once answered: the guess only helps while the user decides.
                  if (!risk || !slot.pending.has(requestId)) return
                  ref.set(ref.get().map((i) => (ownCard(i, requestId) ? { ...i, risk } : i)))
                  saveAndPush(false)
                },
                () => {}
              )
          }
          if (r.reason) {
            // Stop already pressed: nobody can answer any more, so no live card.
            place({ ...card, status: 'unanswered' })
          } else if (remembered && memoryAllowed && this.allowed.get(spec.allowScope)?.has(allowKey(e.toolName, e.input))) {
            const ok = reply(allowResponse(e.requestId, e.input))
            place({ ...card, status: ok ? 'auto-allowed' : 'unanswered' })
            tap?.decided(e.requestId, { kind: 'allowedByChatRule' })
            if (ok) creditClaudeBridge(e.toolName, e.input)
          } else if (remembered && memoryAllowed && this.d.agentRules?.has(ruleAgent(), agentAllowKey(e.toolName, shownInput))) {
            const ok = reply(allowResponse(e.requestId, e.input))
            place({ ...card, status: ok ? 'auto-allowed-agent' : 'unanswered' })
            tap?.decided(e.requestId, { kind: 'allowedByAgentRule', rule: agentAllowKey(e.toolName, shownInput) })
            if (ok) creditClaudeBridge(e.toolName, e.input)
          } else if (
            // Claude takes the agent's prefix rules as CLI allow rules; ACP CLIs take none, so ZumiBot applies them here.
            // Judged on the raw command, the one that runs.
            remembered &&
            memoryAllowed &&
            (engine === 'acp' || engine === 'agy' || engine === 'grok') &&
            e.toolName === 'Bash' &&
            prefixRulesAllow(String((e.input as { command?: unknown } | null)?.command ?? ''), this.d.agentRules?.cli(ruleAgent()) ?? [])
          ) {
            place({ ...card, status: reply(allowResponse(e.requestId, e.input)) ? 'auto-allowed-agent' : 'unanswered' })
            tap?.decided(e.requestId, { kind: 'allowedByAgentRule', rule: 'prefix rules' })
          } else if (remembered && !call && stepRulesAllow(this.workflowRules.get(chatId) ?? [], ruleAgent(), e.toolName, shownInput)) {
            const ok = reply(allowResponse(e.requestId, e.input))
            place({ ...card, status: ok ? 'auto-allowed-workflow' : 'unanswered' })
            tap?.decided(e.requestId, { kind: 'allowedByWorkflowRule' })
            if (ok) creditClaudeBridge(e.toolName, e.input)
          } else if (judgedTurn && !call && !askEveryTime && !planning()) {
            // Held while judged: a rule verdict comes at once, a Haiku check within its timeout. Stop or the turn's end aborts it,
            // and the CLI's own close answers the request then. Checked for abort first: a rule verdict does not look at it.
            const ac = new AbortController()
            judging.set(e.requestId, ac)
            // Set once the allow is sent: a throw after that must not put up a card and answer the request a second time.
            let answered = false
            const { requestId, toolName, input } = e
            // A pause or Stop that came while it was judged wins, even if its abort did not reach here first.
            const gone = () => ac.signal.aborted || Boolean(r.reason) || capStopped || (cancelOnPause && this.pauseFlags.has(chatId))
            const hold = (autoReason: string) => {
              place({ ...card, status: 'pending', autoReason })
              slot.pending.set(requestId, {
                toolName,
                input,
                shown: shownInput,
                ...(onceOnly ? { onceOnly: true as const } : {})
              })
              saveAndPush(false)
              pushApprovals(isHostDesktopTool(toolName))
              guessRisk()
            }
            this.d
              .agyJudge!.judge(chatId, { toolName, input, shown: shownInput, folder: runCwd }, ac.signal)
              .then((v) => {
                judging.delete(requestId)
                if (gone()) return
                // A rule quotes the raw path and the check words its own reason: either can carry a key.
                const why = scrubText(v.reason, scrub)
                if (v.verdict === 'allow') {
                  const ok = reply(allowResponse(requestId, input))
                  if (ok) answered = true
                  place({ ...card, status: ok ? 'auto-allowed-mode' : 'unanswered', autoReason: why })
                  tap?.decided(requestId, ok ? { kind: 'allowedByMode' } : { kind: 'unanswered' })
                  saveAndPush(false)
                  return
                }
                hold(why)
              })
              .catch(() => {
                judging.delete(requestId)
                // Never left held with no card and no answer: a request still open gets its card (again).
                if (gone()) return
                try {
                  if (slot.pending.has(requestId)) {
                    saveAndPush(false)
                    pushApprovals(isHostDesktopTool(toolName))
                  } else if (!answered && !approvalOf(requestId)) hold(CHECK_FAILED_REASON)
                } catch {
                  // Nothing more to try: the turn's end still settles the request.
                }
              })
            break
          } else {
            // The twin weighs a question first: the card shows it thinking and counts as waiting only if it passes it on.
            const weighed = e.toolName === QUESTION_TOOL && !guestTurn && !embed && this.d.twin?.holds(chatId) === true
            place({ ...card, status: 'pending', ...(weighed ? { twin: { state: 'thinking' as const } } : {}) })
            slot.pending.set(e.requestId, {
              toolName: e.toolName,
              input: e.input,
              shown: shownInput,
              ...(onceOnly ? { onceOnly: true as const } : {}),
              ...(call ? { connector: call.id } : {})
            })
            saveAndPush(false)
            if (weighed) {
              this.weighQuestion(chatId, slot, e.requestId, e.input, ruleAgent(), ref.get(), {
                setMark: (mark) => {
                  ref.set(
                    ref.get().map((i) => {
                      if (!ownCard(i, e.requestId) || i.type !== 'approval') return i
                      if (mark) return { ...i, twin: mark }
                      const { twin: _gone, ...rest } = i
                      return rest
                    })
                  )
                  saveAndPush(false)
                },
                pushApprovals: () => pushApprovals()
              })
              break
            }
            pushApprovals(isHostDesktopTool(e.toolName))
            guessRisk()
            break
          }
          saveAndPush(false)
          break
        }
        case 'permissionCancel':
          // Withdrawn while judged: no card comes of it.
          if (judging.has(e.requestId)) {
            judging.get(e.requestId)!.abort()
            judging.delete(e.requestId)
            tap?.decided(e.requestId, { kind: 'unanswered' })
          }
          if (slot.pending.delete(e.requestId)) {
            tap?.decided(e.requestId, { kind: 'unanswered' })
            setApproval(e.requestId, 'unanswered')
            saveAndPush(false)
            pushApprovals()
          }
          break
        case 'controlUnknown':
          if (e.requestId !== null) reply(errorResponse(e.requestId, UNKNOWN_REQUEST_ERROR))
          addError(`The CLI sent a request ZumiBot does not handle (${e.subtype || 'unknown'}).`)
          saveAndPush(false)
          break
        case 'denied':
          // Only the classifier's refusal is marked: a deny rule, a hook or the user's own Deny is not ours to override.
          if (e.reasonType === 'classifier') {
            patchTool(e.toolUseId, () => ({ blocked: true, blockedBy: 'classifier' }))
            saveAndPush(false)
          }
          break
        case 'result': {
          if (e.cost) {
            costSeen = true
            // The exact cost replaces the estimate: dropped first, so no check meanwhile counts both (a short undercount is safer).
            try {
              this.d.spend?.ended(spendKey)
            } catch (err) {
              console.error('spend cap end failed', err)
            }
            const run = {
              id: e.uuid ?? this.d.newId(),
              chatId,
              agent: ruleAgent(),
              sessionId: e.sessionId || attemptSession || null,
              window: [attemptStart, now()] as [number, number]
            }
            const costKey = spendKey // read now: a later attempt changes it before a baselined report lands
            const report = (cost: RunCost) => {
              if (engine === 'claude' || engine === 'codex' || Object.values(cost.models).some((m) => m.costUsd !== null))
                costCall('exact', (t) => t.exact(costKey, chatId, costAgent, cost.totalUsd))
              try {
                this.d.onRunCost?.({ ...run, cost })
              } catch (err) {
                console.error('onRunCost failed', err)
              }
            }
            const cost = e.cost
            const prev = lastCost
            lastCost = cost
            // A later result of the same process (a late steer's turn): what it added since the previous one, which already
            // had the session's restored cost taken off. After that report, so the two land in order.
            if (prev !== null) {
              const grown = costSince(cost, prev)
              costReport = costReport.then(() => report(grown))
            } else if (baseline) costReport = baseline.then((b) => report(minusBaseline(cost, b)))
            else report(cost)
          }
          if (!emulatedCompact) {
            const denied = new Set(e.denials.map((x) => x.toolUseId))
            ref.set(ref.get().map((i) => (i.type === 'tool' && denied.has(i.id) && !unansweredCard(i.id) ? { ...i, blocked: true } : i)))
            saveAndPush(false)
          }
          const reported = windowOf(e.windows, model)
          if (reported !== undefined && reported !== window) {
            window = reported
            if (context) saveContext({ ...context, window })
          }
          break
        }
        case 'context':
          model = e.model ?? model
          if (emulatedCompact) break
          saveContext({ used: e.tokens, window, at: now() })
          break
        case 'spend': {
          // Repeated on each content block line with the usage so far: only the growth is new.
          const before = spent.get(e.id) ?? 0
          if (e.usd > before) {
            spent.set(e.id, e.usd)
            try {
              this.d.spend?.live({
                chatId,
                agent: ruleAgent(),
                attempt: spendKey,
                usd: e.usd - before,
                message: turnMessage,
                ...(embed ? { embed: true as const } : {})
              })
            } catch (err) {
              console.error('spend cap check failed', err)
            }
            costCall('live', (t) => t.live(spendKey, chatId, costAgent, e.usd - before))
          }
          break
        }
        case 'compacted':
          // Codex never reports the size after a compaction (and the one before is 0 in a compaction's own process), so its
          // meter names none rather than "0 → 0".
          saveContext({ used: null, window, ...(claudeCli ? { compacted: { pre: e.pre, post: e.post } } : {}), at: now() })
          break
        case 'compacting':
          if (spec.setCompacting) later(() => spec.setCompacting!(e.on))
          break
        case 'limited':
          limitResets = e.resetsAt
          break
        case 'notice':
          if (emulatedCompact) break
          // A remote run's fixed sentence (an approval it could not show, tools it asked for), scrubbed like every event.
          addNotice('remote', e.text)
          saveAndPush(false)
          break
      }
      // After the event is recorded, so the blocked call that reached the cap is in the items.
      if (pause && blockedNow) pauseCap()
    }

    // Every parsed event passes here first: vault values never reach the items, the feed, the dispatch record or a log. Text deltas
    // keep a short tail back, so a value split across two of them is caught; it goes out before the message or result that follows.
    const flushDeltas = () => {
      const rest = deltas.flush()
      if (rest) onRunEvent({ kind: 'textDelta', text: rest })
    }
    const flushThoughts = () => {
      const rest = thoughts.flush()
      if (rest) onRunEvent({ kind: 'thinkingDelta', text: rest })
    }
    const onEvent = (event: RunEvent) => {
      let raw = event
      if (container && raw.kind === 'toolResult') {
        const hosts = container.drainDenied()
        if (hosts.length > 0) raw = { ...raw, content: withNetBlocks(raw.content, hosts) }
      }
      if (scrub.size === 0) return onRunEvent(raw)
      if (raw.kind === 'textDelta') {
        const text = deltas.push(raw.text)
        if (text) onRunEvent({ kind: 'textDelta', text })
        return
      }
      if (raw.kind === 'thinkingDelta') {
        const text = thoughts.push(raw.text)
        if (text) onRunEvent({ kind: 'thinkingDelta', text })
        return
      }
      if (raw.kind === 'assistantText' || raw.kind === 'result') flushDeltas()
      if (raw.kind === 'thinking' || raw.kind === 'result') flushThoughts()
      onRunEvent(scrubEvent(raw, scrub))
    }

    // A logical turn never rebinds to a replacement identity after clear/delete.
    // Renames retain this profile; each CLI attempt still gets its own capability.
    let browserProfileId: string | null | undefined
    let desktopPlan: DesktopPlan | undefined
    // A handoff becomes a card through the current ref and counts as waiting; a desktop's card carries its surface.
    const handoffCard = (surface?: 'desktop') => async (handoff: BrowserHandoff) => {
      const same = (i: ChatItem): i is Extract<ChatItem, { type: 'browser-action' }> =>
        i.type === 'browser-action' && i.surface === surface && i.id === handoff.id && i.handoff.turnId === handoff.turnId
      const card: ChatItem = {
        type: 'browser-action',
        id: handoff.id,
        ts: handoff.createdAt,
        agent: handoff.agent,
        handoff: { ...handoff },
        ...(surface ? { surface } : {}),
        ...(spec.turnId === undefined ? {} : { turn: spec.turnId })
      }
      ref.set(
        ref.get().some(same)
          ? ref.get().map((i) => (same(i) ? { ...i, agent: handoff.agent, handoff: { ...handoff } } : i))
          : [...ref.get(), card]
      )
      if (handoff.status === 'pending') slot.browserPending.add(handoff.id)
      else slot.browserPending.delete(handoff.id)
      saveAndPush(false)
      pushApprovals()
      await pending
    }
    // A vault approval request becomes a card the same way, under the attempt's turn id; once the attempt is over it writes nothing.
    const vaultCard = (open: { value: boolean }) => async (request: VaultApprovalRequest) => {
      if (!open.value) return
      const same = (i: ChatItem): i is Extract<ChatItem, { type: 'vault-approval' }> => i.type === 'vault-approval' && i.id === request.id
      const card: ChatItem = {
        type: 'vault-approval',
        id: request.id,
        ts: now(),
        agent: spec.author ?? spec.agentName,
        request: { ...request },
        ...(spec.turnId === undefined ? {} : { turn: spec.turnId })
      }
      ref.set(ref.get().some(same) ? ref.get().map((i) => (same(i) ? { ...i, request: { ...request } } : i)) : [...ref.get(), card])
      if (request.status === 'pending') slot.vaultPending.add(request.id)
      else slot.vaultPending.delete(request.id)
      saveAndPush(false)
      pushApprovals()
      await pending
    }
    // What a turn that ends leaves behind: its waiting vault cards read interrupted, never pending.
    const closeVaultCards = (turnId: string) => {
      const counted = slot.vaultPending.size > 0
      slot.vaultPending.clear()
      const mine = (i: ChatItem): i is Extract<ChatItem, { type: 'vault-approval' }> =>
        i.type === 'vault-approval' && i.request.turnId === turnId && i.request.status === 'pending'
      const changed = ref.get().some(mine)
      if (changed) ref.set(ref.get().map((i) => (mine(i) ? { ...i, request: { ...i.request, status: 'interrupted' } } : i)))
      // The card callback is closed by now, so nobody else tells the client, the notifier or a routine that nothing waits any more.
      if (changed || counted) {
        saveAndPush(false)
        pushApprovals()
      }
    }
    // A screen look becomes a card the same way, under the attempt's turn id; once the attempt is over it writes nothing.
    // The card never holds a frame: only the request's status and size.
    const screenCard = (open: { value: boolean }) => async (request: ScreenRequest) => {
      if (!open.value) return
      const same = (i: ChatItem): i is Extract<ChatItem, { type: 'screen-request' }> => i.type === 'screen-request' && i.id === request.id
      const card: ChatItem = {
        type: 'screen-request',
        id: request.id,
        ts: now(),
        agent: spec.author ?? spec.agentName,
        request: { ...request },
        ...(spec.turnId === undefined ? {} : { turn: spec.turnId })
      }
      ref.set(ref.get().some(same) ? ref.get().map((i) => (same(i) ? { ...i, request: { ...request } } : i)) : [...ref.get(), card])
      if (request.status === 'pending') slot.screenPending.add(request.id)
      else slot.screenPending.delete(request.id)
      saveAndPush(false)
      pushApprovals()
      await pending
    }
    // What a turn that ends leaves behind: its waiting screen cards read interrupted, never pending.
    const closeScreenCards = (turnId: string) => {
      const counted = slot.screenPending.size > 0
      slot.screenPending.clear()
      const mine = (i: ChatItem): i is Extract<ChatItem, { type: 'screen-request' }> =>
        i.type === 'screen-request' && i.request.turnId === turnId && i.request.status === 'pending'
      const changed = ref.get().some(mine)
      if (changed) ref.set(ref.get().map((i) => (mine(i) ? { ...i, request: { ...i.request, status: 'interrupted' } } : i)))
      if (changed || counted) {
        saveAndPush(false)
        pushApprovals()
      }
    }
    // The use of a tab becomes a card the same way, under the attempt's turn id; once the attempt is over it writes nothing.
    const tabCard = (open: { value: boolean }) => async (request: TabRequest) => {
      if (!open.value) return
      const same = (i: ChatItem): i is Extract<ChatItem, { type: 'tab-request' }> => i.type === 'tab-request' && i.id === request.id
      const card: ChatItem = {
        type: 'tab-request',
        id: request.id,
        ts: now(),
        agent: spec.author ?? spec.agentName,
        request: { ...request },
        ...(spec.turnId === undefined ? {} : { turn: spec.turnId })
      }
      ref.set(ref.get().some(same) ? ref.get().map((i) => (same(i) ? { ...i, request: { ...request } } : i)) : [...ref.get(), card])
      if (request.status === 'pending') slot.tabPending.add(request.id)
      else slot.tabPending.delete(request.id)
      saveAndPush(false)
      pushApprovals()
      await pending
    }
    // What a turn that ends leaves behind: its waiting tab cards read interrupted, never pending.
    const closeTabCards = (turnId: string) => {
      const counted = slot.tabPending.size > 0
      slot.tabPending.clear()
      const mine = (i: ChatItem): i is Extract<ChatItem, { type: 'tab-request' }> =>
        i.type === 'tab-request' && i.request.turnId === turnId && i.request.status === 'pending'
      const changed = ref.get().some(mine)
      if (changed) ref.set(ref.get().map((i) => (mine(i) ? { ...i, request: { ...i.request, status: 'interrupted' } } : i)))
      if (changed || counted) {
        saveAndPush(false)
        pushApprovals()
      }
    }
    // A terminal prompt or login link becomes a card the same way, under the attempt's turn id; once the attempt is over it
    // writes nothing. The card never holds the answer: only the prompt, the program and its status.
    const inputCard = (open: { value: boolean }) => async (request: InputRequest) => {
      if (!open.value) return
      const same = (i: ChatItem): i is Extract<ChatItem, { type: 'input-request' }> => i.type === 'input-request' && i.id === request.id
      const card: ChatItem = {
        type: 'input-request',
        id: request.id,
        ts: now(),
        agent: spec.author ?? spec.agentName,
        request: { ...request },
        ...(spec.turnId === undefined ? {} : { turn: spec.turnId })
      }
      ref.set(ref.get().some(same) ? ref.get().map((i) => (same(i) ? { ...i, request: { ...request } } : i)) : [...ref.get(), card])
      if (request.status === 'pending') slot.inputPending.add(request.id)
      else slot.inputPending.delete(request.id)
      saveAndPush(false)
      pushApprovals()
      await pending
    }
    // What a turn that ends leaves behind: its waiting input cards read interrupted, never pending.
    const closeInputCards = (turnId: string) => {
      const counted = slot.inputPending.size > 0
      slot.inputPending.clear()
      const mine = (i: ChatItem): i is Extract<ChatItem, { type: 'input-request' }> =>
        i.type === 'input-request' && i.request.turnId === turnId && i.request.status === 'pending'
      const changed = ref.get().some(mine)
      if (changed) ref.set(ref.get().map((i) => (mine(i) ? { ...i, request: { ...i.request, status: 'interrupted' } } : i)))
      if (changed || counted) {
        saveAndPush(false)
        pushApprovals()
      }
    }
    const attempt = async (
      bin: string,
      cwd: string,
      resumeId: string | null,
      prompt: UserContent,
      system: string,
      resumeAt?: string
    ): Promise<RunOutcome> => {
      if (spec.movedNote && !spec.compact) prompt = withTrailingText(prompt, movedNoteText(spec.movedNote))
      tip = null
      clean = new CleanPoint()
      costSeen = false
      lastCost = null
      baseline = null
      costReport = Promise.resolve()
      spendKey = `${chatId}:${++this.spendSeq}` // not newId(): ids of items stay as they were
      spent = new Map()
      attemptSession = null
      attemptResume = resumeId
      attemptPrompt = randomUUID()
      cutFrom = resumeId !== null && resumeAt !== undefined ? resumeId : null
      todoBridged = false
      vaultBridged = false
      askBridged = false
      screenBridged = false
      tabBridged = false
      automationBridged = false
      sandboxNet = null
      container = null
      processBridged = false
      recallBridged = false
      memoryBridged = false
      miniAppBridged = false
      ownedMiniApps = new Set()
      mem0Bridged = false
      runPrefixes = {}
      runOff = []
      blockedRounds = 0
      round = null
      openCalls.clear()
      if (r.reason || embedTimedOut) {
        return { exitCode: null, signal: null, stderr: '', spawnError: null, result: null, stopped: true }
      }
      if (sideBase?.codex) Object.assign(sideBase.codex, codexPoint(resumeId === null ? null : start))
      else if (sideBase) sideBase.start = resumeId === null ? null : start
      runCwd = cwd
      let browser: BrowserTurn | undefined
      let desktop: DesktopTurn | undefined
      let todo: TodoTurn | null = null
      let vault: VaultTurn | null = null
      let ask: AskTurn | null = null
      let screen: ScreenTurn | null = null
      let input: InputTurn | null = null
      let tab: TabTurn | null = null
      let automation: AutomationTurn | null = null
      let proc: ProcessTurn | null = null
      let recall: RecallTurn | null = null
      let memory: MemoryBridgeTurn | null = null
      let miniApp: MiniAppTurn | null = null
      let mem0: Mem0Turn | null = null
      // One id for the browser turn and the vault's approvals: the fill call runs in the browser manager under it.
      const turnId = randomUUID()
      const vaultOpen = { value: true }
      const unregisterVault = this.d.vaultApprovals?.registerTurn(turnId, vaultCard(vaultOpen))
      const screenOpen = { value: true }
      const tabOpen = { value: true }
      const inputOpen = { value: true }
      // The Voice Assistant skips only the heavy bridges (browser, desktop, screen, terminal input): each starts a session per
      // turn. It keeps the core ones (board, asks, vault, processes, recall, Mem0) so it can act; they start in parallel.
      const voiceLean = isVoiceAssistant(spec.agentName)
      try {
        // The browser is a bridge: an engine without `bridges` (remote) or the lean Voice Assistant gets none, not even the prompt.
        // Emulated compaction runs tool-less and starts a new session afterward, so it spawns no bridges either.
        if (this.d.browserTurns && caps.bridges && !emulatedCompact && !voiceLean) {
          if (browserProfileId === undefined) browserProfileId = await this.d.browserTurns.profileId(ruleAgent(), chatId)
          const profileId = browserProfileId
          browser =
            profileId === null
              ? noBrowserTurn()
              : await this.d.browserTurns.create(
                  { profileId, chatId, turnId },
                  handoffCard(),
                  spec.proof === undefined ? {} : { proof: spec.proof }
                )
          slot.disposeBrowser = () => browser!.dispose()
          notePrivateValues(privateValues, 'browser', browser.env)
        }
        cliApprovedCredits.length = 0
        desktopBridged = false
        // The `desktop` cap: off for remote agents only (local engines enforce action cards inside desktopIpc), and for the lean Voice Assistant.
        if (this.d.desktopTurns && caps.desktop && !emulatedCompact && !voiceLean) {
          // Planned once, like the browser profile: a retry after a clear, delete or rename never rebinds.
          desktopPlan ??= await this.d.desktopTurns.plan(ruleAgent(), chatId)
          const plan = desktopPlan
          if (plan !== 'off') {
            desktop =
              plan === 'unavailable'
                ? noDesktopTurn()
                : await this.d.desktopTurns.create({ profileId: plan.profileId, chatId, turnId: randomUUID() }, handoffCard('desktop'), {
                    approve: approveBridgeCall
                  })
            desktopBridged = desktop.mcp.command !== ''
            slot.disposeDesktop = () => desktop!.dispose()
            notePrivateValues(privateValues, 'desktop', desktop.env)
          }
        }
        if (r.reason) return { exitCode: null, signal: null, stderr: '', spawnError: null, result: null, stopped: true }
        const localOwn = engine === 'local' ? ((await this.d.local?.definitionOf(spec.agentName).catch(() => null)) ?? null) : null
        if (engine === 'local' && localOwn === null)
          return { exitCode: null, signal: null, stderr: '', spawnError: LOCAL_TEXT.failed, result: null, stopped: false }
        // An ACP agent's launch, read and checked on every attempt (a reseed too), so an edit outside Agent Studio between two
        // attempts is refused as well. Its refusal ends the attempt before anything is spawned.
        let acpOwn: { bin: string; launch: AcpLaunch; body: string } | null = null
        if (engine === 'acp') {
          const l = await this.acpLaunch(spec.agentName)
          if ('error' in l) return { exitCode: null, signal: null, stderr: '', spawnError: l.error, result: null, stopped: false }
          acpOwn = l
        }
        // A remote agent's launch and turn, the same way; its thread is read per attempt too, as the last run kept it.
        let aguiOwn: { endpoint: string; launch: AguiLaunch; thread: AguiThread | null } | null = null
        if (engine === 'ag-ui') {
          const l = await aguiCheck()
          if ('error' in l) return { exitCode: null, signal: null, stderr: '', spawnError: l.error, result: null, stopped: false }
          const thread = await this.d.agui!.thread.load(chatId).catch((err: unknown) => {
            // Only the code: an fs error names the data folder. A thread that can't be read starts afresh.
            const code = (err as { code?: unknown } | null)?.code
            console.error('remote agent thread not read:', typeof code === 'string' ? code : 'error')
            return null
          })
          aguiOwn = { ...l, thread }
        }
        // Read per attempt, so an Agent Studio change applies from the next turn. Env changes no prompt, so the cache holds.
        const compactAt = this.d.compactWindow ? await this.d.compactWindow(spec.agentName).catch(() => null) : null
        const compactEnv = compactAt !== null && engine === 'claude' ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactAt) } : undefined
        // Codex takes it as a thread config key instead, only while its Compact is on and only below the model's window. A turn
        // that starts its thread afresh may hold another engine's window (a Claude session the agent left), so none is known there.
        const codexCompactAt =
          engine === 'codex' && caps.compact ? codexCompactLimit(compactAt, spec.reseed || spec.sessionId === null ? null : window) : null
        // Also per attempt, so a Save in Agent Studio applies from the next run; a Compact too, so its tools match the session's.
        // A visitor's run has none of the agent's own servers, plugins, skills or hooks; every claude.ai connector stays denied.
        const own: AgentRunConfig = embed
          ? { ...NO_RUN_CONFIG, disallowedTools: CONNECTORS_ALL_OFF.disallowedTools }
          : engine === 'claude'
            ? await this.runConfigOf(spec.agentName)
            : NO_RUN_CONFIG
        const ownMcp: OwnMcpSpecs =
          !embed && !spec.compact && !emulatedCompact && !claudeCli && engine !== 'ag-ui' ? await this.ownMcpOf(spec.agentName) : NO_OWN_MCP
        const ownEnv = Object.keys(own.env).length > 0 ? own.env : undefined
        // The rules the user granted after Auto's classifier refused a call, read per attempt so a grant applies from the next turn.
        // Main runs only (a Compact runs no tools; side runs build from the base, not from this spawn). The agent is the room member's.
        // A visitor's run always asks, and ZumiBot denies every ask: never the server's Auto or a chat's own mode.
        // A Local run always asks too: Auto's classifier is a hosted model, and a small model's calls need an eye on them.
        const runModeNow = embed || engine === 'local' ? 'manual' : runMode(this.d.permissionMode, spec.permissionMode)
        const allowArgs =
          engine === 'claude' && !spec.compact && !embed
            ? allowSettingsArgs(
                (await this.d.store.get(chatId).catch(() => null))?.allowRules,
                this.d.agentRules?.cli(ruleAgent()) ?? [],
                runModeNow
              )
            : []
        runPrefixes = own.connectorPrefixes
        // A guest's turn reads none of the owner's claude.ai connectors (mail, chat, drive): every call is refused before any card.
        runOff = guestTurn ? CONNECTOR_IDS : own.connectorsOff
        // On every attempt, used or not: tools that come and go between turns would change the cached prompt prefix.
        // The owner's agent is read per call, so a room member renamed mid-turn acts under its new name.
        // None for an engine without `bridges` (remote) or an emulated compaction (tool-less, fresh session afterward).
        if (todos && !emulatedCompact) todo = this.todoTurn({ chatId, agent: ruleAgent, turn: todoKey, label: turnLabel })
        todoBridged = todo !== null
        for (const value of [todo?.env.ZUMIBOT_TODOS_CAPABILITY, todo?.env.ZUMIBOT_TODOS_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // The same for the vault, whatever the agent may use: its answer depends on the grants, its definition never does.
        if (caps.bridges && !guestTurn && !emulatedCompact) vault = this.vaultTurn({ chatId, agent: ruleAgent, turn: todoKey })
        vaultBridged = vault !== null
        for (const value of [vault?.env.ZUMIBOT_VAULT_CAPABILITY, vault?.env.ZUMIBOT_VAULT_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Also on every attempt, under the turn's key, so the per-turn ask limit spans a reseed retry.
        if (askable)
          ask = this.askTurn({
            chatId,
            agent: ruleAgent,
            chain: spec.askChain ?? [],
            turn: todoKey,
            ...(spec.auto ? { auto: true as const } : {})
          })
        askBridged = ask !== null
        for (const value of [ask?.env.ZUMIBOT_ASKS_CAPABILITY, ask?.env.ZUMIBOT_ASKS_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Also on every attempt: the tool never comes and goes between a chat's turns. The attempt's turn id owns the look and is
        // what closeScreenCards matches (`request.turnId`); the card's own `turn` stamp is spec.turnId.
        if (screenable && !voiceLean) screen = this.screenTurn({ chatId, turnId, agent: ruleAgent }, screenCard(screenOpen))
        screenBridged = screen !== null
        for (const value of [screen?.env.ZUMIBOT_SCREEN_CAPABILITY, screen?.env.ZUMIBOT_SCREEN_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Only with a message that came with a tab, so an ordinary turn never sees these tools.
        if (screenableRun && !embed && !emulatedCompact && turnMessage !== null)
          tab = this.tabTurn({ chatId, turnId, agent: ruleAgent, messageId: turnMessage }, tabCard(tabOpen))
        tabBridged = tab !== null
        for (const value of [tab?.env.ZUMIBOT_TAB_CAPABILITY, tab?.env.ZUMIBOT_TAB_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Also on every attempt, so the prompt never varies between a chat's turns. Env only: no tool, no MCP server.
        if (inputable() && !voiceLean) input = this.inputTurn({ chatId, turnId, agent: ruleAgent }, inputCard(inputOpen))
        for (const value of [input?.env.ZUMIBOT_INPUT_CAPABILITY, input?.env.ZUMIBOT_INPUT_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Zumi Bot's, also on every attempt, so its tools never come and go between turns. Whether it may write is the turn's.
        if (automatable) automation = this.automationTurn({ chatId, writable: automationWritable })
        automationBridged = automation !== null
        for (const value of [automation?.env.ZUMIBOT_AUTOMATIONS_CAPABILITY, automation?.env.ZUMIBOT_AUTOMATIONS_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // On every attempt of an engine with the cap, a native Compact too, so the tools never come and go between a chat's turns.
        // Never for a sandboxed or contained agent: its processes run on the host, outside the isolation (governance.md 2.3, 2.4).
        if (caps.processes && caps.bridges && isolationOf() === 'off' && !guestTurn && !emulatedCompact)
          proc = this.processTurn({ chatId, agent: ruleAgent, turn: todoKey, planning, approve: approveBridgeCall })
        processBridged = proc !== null
        for (const value of [proc?.env.ZUMIBOT_PROCESSES_CAPABILITY, proc?.env.ZUMIBOT_PROCESSES_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // On every attempt of a turn whose agent has recall on, a native Compact too, so the tools match its other turns.
        if (recallScope !== null && caps.bridges && !emulatedCompact) recall = this.recallTurn({ chatId, agent: ruleAgent, turn: todoKey })
        recallBridged = recall !== null
        for (const value of [recall?.env.ZUMIBOT_RECALL_CAPABILITY, recall?.env.ZUMIBOT_RECALL_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Only where the engine has no memory of its own, and only while the agent's is on (`memoryIndexed`).
        if (memoryIndexed && caps.bridges)
          memory = this.memoryTurn({
            agent: spawnedName,
            planning,
            // Once saved it stays saved, as for a file the Claude CLI writes.
            touched: (file, how) => void (memoryTouched.has(file) || memoryTouched.set(file, how))
          })
        memoryBridged = memory !== null
        for (const value of [memory?.env.ZUMIBOT_MEMORY_CAPABILITY, memory?.env.ZUMIBOT_MEMORY_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Pinned Mini-Apps bridge on every bridged attempt so tools stay stable across turns.
        // Write approval is enforced server-side inside miniAppIpc (`approveBridgeCall`), so every bridged engine can read and write safely.
        // Not for the Voice Assistant: it hands Mini-App work to other agents.
        if (caps.bridges && !emulatedCompact && !voiceLean) {
          miniApp = this.miniAppTurn({
            chatId,
            agent: ruleAgent,
            turn: todoKey,
            planning,
            approve: approveBridgeCall,
            onCreated: (id) => ownedMiniApps.add(id)
          })
        }
        miniAppBridged = miniApp !== null
        if (miniAppBridged && this.d.miniAppTurns) {
          ownedMiniApps = new Set(await this.d.miniAppTurns.ownedAppIds(chatId, ruleAgent()).catch(() => new Set<string>()))
        }
        for (const value of [miniApp?.env.ZUMIBOT_MINIAPPS_CAPABILITY, miniApp?.env.ZUMIBOT_MINIAPPS_IPC])
          if (value) privateValues.set(value, '[private browser value]')
        // Opt-in Mem0 MCP bridge (off by default): attached only when enabled in Settings.
        if (this.d.mem0Turns && caps.bridges && !emulatedCompact) mem0 = this.d.mem0Turns.create(ruleAgent())
        mem0Bridged = mem0 !== null
        if (mem0?.env.ZUMIBOT_MEMORY_TOKEN) privateValues.set(mem0.env.ZUMIBOT_MEMORY_TOKEN, '[private memory token]')
        if (mem0?.env[MEM0_CAPABILITY_ENV]) privateValues.set(mem0.env[MEM0_CAPABILITY_ENV], '[private browser value]')
        if (mem0?.env.ZUMIBOT_MEMORY_CF_CLIENT_SECRET) {
          privateValues.set(mem0.env.ZUMIBOT_MEMORY_CF_CLIENT_SECRET, '[private memory cf secret]')
        }
        // The agent's API keys: env for a main run only (a Compact runs no tools), but the values are scrubbed from a Compact's output too.
        const keys = this.vaultKeys(ruleAgent())
        const mcpValues = [
          ...ownMcp.stdio.flatMap(({ spec }) => Object.values(spec.fixedEnv)),
          ...ownMcp.remote.flatMap(({ headers }) => Object.values(headers))
        ]
        const attemptScrub = new Map(keys.scrub)
        for (const value of mcpValues) if (value && !attemptScrub.has(value)) attemptScrub.set(value, '[private MCP value]')
        scrub = attemptScrub
        deltas = new DeltaScrubber(scrub)
        thoughts = new DeltaScrubber(scrub)
        thinkStart = null
        for (const [value, label] of scrub) privateValues.set(value, label)
        // An ACP agent's own sign-in keys (`acp.authEnv`): each must be granted, or the send fails naming it, never a value.
        const acpKeys = acpOwn?.launch.authEnv ?? []
        const keyMissing = acpKeys.find((name) => !Object.hasOwn(keys.env, name))
        if (keyMissing !== undefined)
          return { exitCode: null, signal: null, stderr: '', spawnError: ACP_TEXT.authEnvMissing(keyMissing), result: null, stopped: false }
        // A remote agent's auth key (`agui.authKey`): granted, and fit for a header, or the send fails naming it, never a value.
        const authKey = aguiOwn?.launch.authKey ?? null
        if (authKey !== null && !Object.hasOwn(keys.env, authKey))
          return { exitCode: null, signal: null, stderr: '', spawnError: AGUI_TEXT.authKeyMissing(authKey), result: null, stopped: false }
        if (authKey !== null && keyUnusable(keys.env[authKey]))
          return { exitCode: null, signal: null, stderr: '', spawnError: AGUI_TEXT.authKeyUnusable(authKey), result: null, stopped: false }
        // On Codex only beside the vault guard's hooks, and never under a name codex reads for itself; the output is still
        // scrubbed of every value either way.
        let keyEnv: Record<string, string> | undefined
        if (embed || Object.keys(keys.env).length === 0) keyEnv = undefined
        else if (spec.compact) {
          // A Compact runs no tools, so general Vault keys stay out; an ACP agent still needs its own sign-in keys (`acp.authEnv`).
          keyEnv = engine === 'acp' && acpKeys.length ? Object.fromEntries(acpKeys.map((name) => [name, keys.env[name]])) : undefined
        } else {
          switch (engine) {
            case 'claude':
              keyEnv = keys.env
              break
            case 'codex': {
              if (!codexVault) {
                keyEnv = undefined
                break
              }
              const kept = Object.entries(keys.env).filter(([name]) => !isCodexOwnEnv(name))
              if (kept.length < Object.keys(keys.env).length)
                console.error('vault API keys left out of a Codex run: their names are reserved by codex')
              keyEnv = kept.length ? Object.fromEntries(kept) : undefined
              break
            }
            // No guard stands beside an Antigravity agent (`vaultKeys` off), so no vault keys enter its env.
            case 'agy':
              keyEnv = undefined
              break
            // As on Codex: only beside the confirmed guard hook, and never under a name Grok reads for itself.
            case 'grok': {
              const kept = grokGuard ? Object.entries(keys.env).filter(([name]) => !isGrokOwnEnv(name)) : []
              if (grokGuard && kept.length < Object.keys(keys.env).length)
                console.error('vault API keys left out of a Grok run: their names are reserved by Grok')
              keyEnv = kept.length ? Object.fromEntries(kept) : undefined
              break
            }
            // No guard stands beside an ACP agent (`vaultKeys` off): only the keys its own sign-in names, under their own names.
            case 'acp':
              keyEnv = acpKeys.length ? Object.fromEntries(acpKeys.map((name) => [name, keys.env[name]])) : undefined
              break
            // Nothing runs here for a remote agent: its auth key goes in one request header, and no key is env.
            case 'ag-ui':
              keyEnv = undefined
              break
            case 'local':
              keyEnv = undefined
              break
            default:
              keyEnv = assertNever(engine)
          }
        }
        attemptStart = now()
        // An unreadable log keeps the CLI's totals: too much is better than a run that cost nothing.
        // A Codex result's cost is the turn's own already.
        baseline = resumeId !== null && claudeCli && this.d.costBaseline ? this.d.costBaseline(resumeId).catch(() => null) : null
        // Made on every attempt: the folder may have been removed since the last one. A failure costs the run only the folder.
        let tmpDir: string | null = null
        // Codex gets one only when sandboxed: the profile leaves /tmp out.
        if (this.d.tmp && (claudeCli || (engine === 'codex' && isolationOf() === 'sandbox'))) {
          try {
            tmpDir = await this.d.tmp.ensure(chatId)
          } catch (err) {
            const code = (err as { code?: unknown } | null)?.code
            console.error('chat temp folder not made:', typeof code === 'string' ? code : 'error')
          }
        }
        // A sandboxed agent's run gets the sandbox's settings, or is refused (never run unsandboxed). Side runs block every tool
        // by their own guard, and a Compact runs none, so neither needs it. Every engine asks: one without the level's cap is
        // refused here when its agent is set to it.
        let sandboxSettings: string | null = null
        let codexProfile: CodexSandbox | null = null
        let containerPlan: ContainerPlan | null = null
        // A visitor's run has no Bash for the OS sandbox to hold: the file guard alone does it. Only a Container agent keeps its container.
        if (this.d.isolation && !spec.compact && (!embed || isolationOf() === 'container')) {
          const iso = await this.d.isolation.runFor(ruleAgent(), {
            engine,
            cwd,
            tmpDir,
            addDirs: addDirsOf(spec.extraArgs),
            memoryDir,
            desktop: !!desktop,
            chatId,
            bin,
            manual: runMode(this.d.permissionMode, spec.permissionMode) === 'manual'
          })
          if ('refused' in iso) return { exitCode: null, signal: null, stderr: '', spawnError: iso.refused, result: null, stopped: false }
          if (iso.level === 'sandbox') {
            if ('codex' in iso) codexProfile = iso.codex
            else sandboxSettings = iso.settings
            sandboxNet = iso.network
            sandboxAutoFetch = runMode(this.d.permissionMode, spec.permissionMode) === 'auto'
          } else if (iso.level === 'container') {
            containerPlan = iso.plan
            sandboxSettings = JSON.stringify(containerRunSettings(iso))
            sandboxNet = iso.network
            sandboxAutoFetch = runMode(this.d.permissionMode, spec.permissionMode) === 'auto'
          }
          // The belt: only Claude's CLI takes the sandbox's settings or a container's wrap, and only Codex its profile; another run
          // would go without. runFor refuses such a run already; this keeps it refused, never run as Off, if the two ever disagree.
          const held = engine === 'claude' ? sandboxSettings !== null : engine === 'codex' && codexProfile !== null
          if (iso.level !== 'off' && !(held && caps[iso.level === 'container' ? 'container' : 'isolation'])) {
            return {
              exitCode: null,
              signal: null,
              stderr: '',
              spawnError: isolationRefusal(engine, iso.level),
              result: null,
              stopped: false
            }
          }
        }
        // Before the side base is published, so nothing awaits between it and the spawn.
        if (pause) {
          try {
            await this.dropStaleFlag(chatId)
          } catch (err) {
            const code = (err as { code?: unknown } | null)?.code
            console.error('pause flag not checked:', typeof code === 'string' ? code : 'error')
          }
        }
        // Read per attempt, so an Agent Studio edit applies from the next one. Codex has no --agent: the file's body leads its instructions.
        const def =
          engine === 'codex'
            ? await this.codex!.definitionOf(spec.agentName).catch(() => null)
            : engine === 'agy'
              ? await this.d.agy!.definitionOf(spec.agentName).catch(() => null)
              : engine === 'grok'
                ? await this.d.grok!.definitionOf(spec.agentName).catch(() => null)
                : null
        const thinking = !voiceLean && engine === 'claude' && this.d.thinkingDisplay ? await this.d.thinkingDisplay(bin).catch(() => false) : false
        // A Stop pressed during the awaits above found no process to stop.
        if (r.reason || embedTimedOut) return { exitCode: null, signal: null, stderr: '', spawnError: null, result: null, stopped: true }
        switch (engine) {
          // No side questions on a visitor's chat: a side run would replay args the owner never chose for it.
          case 'claude': {
            if (embed) break
            sideBase = {
              bin,
              cwd,
              tmpDir,
              browser:
                !!browser ||
                todo !== null ||
                vault !== null ||
                ask !== null ||
                screen !== null ||
                automation !== null ||
                proc !== null ||
                recall !== null,
              asks: ask !== null,
              desktop: !!desktop,
              active: true,
              live: null,
              start: resumeId === null ? null : start,
              ...(proc !== null ? { processes: true as const } : {}),
              ...(screen !== null ? { screen: true as const } : {}),
              ...(recall !== null ? { recall: true as const } : {}),
              ...(scrub.size > 0 ? { scrub: new Map(scrub) } : {}),
              ...(ownEnv
                ? { env: { ...ownEnv }, ownParts: { disallowedTools: own.disallowedTools.length, extraArgs: own.extraArgs.length } }
                : {}),
              args: {
                agentName: spec.agentName,
                ...(spec.model ? { model: spec.model } : {}),
                ...(spec.effort ? { effort: spec.effort } : {}),
                permissionMode: this.d.permissionMode,
                // The agent's parts right after the turn's own, as in the spawn below: a side run replays these first.
                disallowedTools: [...spec.disallowedTools, ...own.disallowedTools],
                extraArgs: [...spec.extraArgs, ...own.extraArgs],
                appendSystemPrompt: system,
                ...(thinking ? { thinking } : {}),
                ...(steering ? { replayUser: true } : {})
              }
            }
            this.sideBases.set(`${chatId}\n${spec.agentName}`, sideBase)
            break
          }
          case 'codex':
            if (caps.btw) {
              // A Codex side run is its own request (sideRun.ts) on the same thread, instructions and model. `args` only names the agent
              // (a rename follows it there); its other fields are the Claude CLI's. None without side questions, as in Phase 1.
              const model = codexModel(spec.model ?? def?.model)
              sideBase = {
                bin,
                cwd,
                tmpDir: null,
                browser: !!browser || todo !== null || vault !== null || ask !== null || screen !== null || recall !== null,
                asks: ask !== null,
                ...(screen !== null ? { screen: true as const } : {}),
                active: true,
                live: null,
                start: null,
                ...(recall !== null ? { recall: true as const } : {}),
                ...(scrub.size > 0 ? { scrub: new Map(scrub) } : {}),
                args: {
                  agentName: spec.agentName,
                  permissionMode: this.d.permissionMode,
                  disallowedTools: [],
                  extraArgs: [],
                  appendSystemPrompt: ''
                },
                codex: {
                  ...codexPoint(resumeId === null ? null : start),
                  baseInstructions: [def?.body ?? '', system].filter(Boolean).join('\n\n'),
                  ...(model !== undefined ? { model } : {})
                }
              }
              this.sideBases.set(`${chatId}\n${spec.agentName}`, sideBase)
            }
            break
          // Antigravity, Grok and ACP side runs always start a fresh read-only session seeded from the visible chat (never fork),
          // so `baseFor` builds their base fresh per side question with live mode, launch-trust and Vault checks.
          case 'agy':
          case 'grok':
          case 'acp':
            break
          // No side questions for a remote agent (`btw` off): AG-UI tools run remotely and cannot be stopped by ZumiBot.
          case 'ag-ui':
            break
          // Nor for a Local one (`btw` off).
          case 'local':
            break
          default:
            assertNever(engine)
        }
        const tmpEnv = tmpDir === null ? undefined : engine === 'codex' ? { TMPDIR: tmpDir } : { CLAUDE_CODE_TMPDIR: tmpDir }
        // Env only, like the hook: neither enters the prompt, so the cache prefix holds.
        const pauseEnv = pause ? { ZUMIBOT_PAUSE_FILE: pause.flag } : undefined
        // The agent's API keys go first, so no key's name can stand in for a value the server set for the run (a capability, a
        // socket, the temp folder, the pause flag, its own servers' Vault values); envNameError refuses such names on save, and a
        // sync join re-checks nothing.
        const envOf = (keys: Record<string, string> | undefined) =>
          browser ||
          todo ||
          vault ||
          ask ||
          screen ||
          tab ||
          input ||
          automation ||
          proc ||
          recall ||
          memory ||
          miniApp ||
          mem0 ||
          desktop ||
          compactEnv ||
          tmpEnv ||
          pauseEnv ||
          ownEnv ||
          embed ||
          keys
            ? {
                ...keys,
                ...ownEnv,
                ...browser?.env,
                ...todo?.env,
                ...vault?.env,
                ...ask?.env,
                ...screen?.env,
                ...tab?.env,
                ...input?.env,
                ...automation?.env,
                ...proc?.env,
                ...recall?.env,
                ...memory?.env,
                ...miniApp?.env,
                ...mem0?.env,
                ...desktop?.env,
                ...compactEnv,
                ...tmpEnv,
                ...pauseEnv,
                // A visitor's run reads no auto memory: the folder's project memory is the owner's (EmbedRunSpec.env).
                ...embed?.env
              }
            : undefined
        const env = envOf(keyEnv)
        // The container opens once the env is known: its names cross into it, their values stay in podman's own env.
        if (containerPlan) {
          const opened = await containerPlan.open(stringEnv(env))
          if ('refused' in opened)
            return { exitCode: null, signal: null, stderr: '', spawnError: opened.refused, result: null, stopped: false }
          container = opened
          if (r.reason) return { exitCode: null, signal: null, stderr: '', spawnError: null, result: null, stopped: true }
        }
        // The turn as both engines read it: where its session comes from (a cut run forks at the stamped point, keeping the old
        // session as it was) and what it does on it. Each adapter spells its own CLI's form of the two (core/engines/).
        // The cut declares the turn it discards only where that is known and the binary takes the flag; otherwise it cuts as
        // it always did. The SDK adapter's dep answers true for every binary: its option is typed and pins a CLI version.
        const drops =
          resumeAt !== undefined && spec.resumeDrops !== undefined && engine === 'claude' && this.d.dropsTurn
            ? (await this.d.dropsTurn(bin).catch(() => false))
              ? spec.resumeDrops
              : undefined
            : undefined
        const sessionStart = turnStart(resumeId, resumeAt, drops)
        // promptUuid: the id the CLI writes this prompt's own entry under, kept on the message so a later cut can declare it.
        const action: TurnAction = {
          kind: spec.compact ? 'compact' : 'turn',
          prompt,
          ...(engine === 'claude' && !spec.compact ? { promptUuid: attemptPrompt } : {})
        }
        const turnOf = (runEnv: NodeJS.ProcessEnv | undefined): EngineTurn => ({
          bin,
          cwd,
          ...(runEnv ? { env: runEnv } : {}),
          ...(container ? { wrap: container.wrap } : {}),
          start: sessionStart,
          action,
          ...(engine !== 'local' && isPrivateChat(current) ? { privateChat: true as const } : {}),
          onEvent
        })
        // The same order as the Claude run's --mcp-config flags. Automations never apply: Zumi Bot is a Claude agent.
        const bridgeServers = codexServers([
          browser?.mcp,
          todo?.mcp,
          vault?.mcp,
          ask?.mcp,
          screen?.mcp,
          tab?.mcp,
          proc?.mcp,
          recall?.mcp,
          memory?.mcp,
          miniApp?.mcp,
          mem0?.mcp,
          ...(desktop ? (desktop.servers ?? [desktop.mcp]) : [])
        ])
        // Own servers using Vault refs ride only beside a guard, as `keyEnv` does.
        const acpServersOf = (guarded: boolean) => {
          const stdio = [...bridgeServers, ...ownMcp.stdio.filter((s) => guarded || !s.usesVault).map((s) => s.spec)]
          const remote = ownMcp.remote
            .filter((s) => guarded || !s.usesVault)
            .map(({ name, type, url, headers }) => ({ name, type, url, headers }))
          return { ...(stdio.length ? { mcpServers: stdio } : {}), ...(remote.length ? { remoteMcpServers: remote } : {}) }
        }
        // Codex gets the same bridges, prompt texts and env, less the Claude-only parts gated off above, as its own request.
        // `guard`: the hooks from the trust cache, the same with their trust asked afresh, or none (and so no keys). The flag
        // path stays in a hookless run's env: nothing reads it there, and a pause still lands when that run ends.
        const codexRun = (guard: 'cached' | 'fresh' | 'none') => {
          const guarded = guard !== 'none' && codexHooks !== null
          // Own servers using Vault refs ride only when Codex's vault guard hooks are trusted (`guarded`), matching `keyEnv`.
          const ownCodex = codexServers(ownMcp.stdio.filter((s) => guarded || !s.usesVault).map((s) => s.spec))
          return this.codex!.start(turnOf(guarded ? env : envOf(undefined)), {
            // The pre-flight that reads the hooks' trust starts no model: the base env alone, never the agent's keys.
            ...(guarded ? { hookTrustEnv: {} } : {}),
            ...(guarded && guard === 'fresh' ? { freshHookTrust: true } : {}),
            // Codex numbers each process's requests from 0 and a card's item id is its request id: a fresh tag per attempt keeps a
            // turn's first card from taking an earlier attempt's id and being dropped as a repeat.
            requestTag: randomUUID(),
            // Skill items go on a real turn only: a compaction takes no input.
            ...(spec.skills && !spec.compact ? { skills: spec.skills } : {}),
            ...(caps.questions ? {} : { questions: false }),
            // Codex subagents, which the Dispatched agents panel shows and a stop ends with the process; a compaction runs none.
            ...(caps.dispatch && !spec.compact ? { subagents: true } : {}),
            ...(caps.plan && !spec.compact && planning() ? { plan: true } : {}),
            thread: {
              cwd,
              model: codexModel(spec.model ?? def?.model),
              permissionMode: spec.permissionMode === 'manual' ? 'manual' : this.d.permissionMode,
              ...(codexCompactAt !== null ? { autoCompactTokenLimit: codexCompactAt } : {}),
              baseInstructions: [def?.body ?? '', system, browser?.prompt, desktop?.prompt, tab?.prompt, mem0?.prompt].filter(Boolean).join('\n\n'),
              mcpServers: [...bridgeServers, ...ownCodex],
              ...(codexProfile ? { profile: codexProfile } : {}),
              ...(guarded ? { hooks: codexHooks } : {})
            }
          })
        }
        // A contained run's CLI cannot reach this server's loopback, so its bridges stay processes inside the container.
        const claudeBridgeArgs = (): string[] => {
          const args = [
            ...(browser?.args ?? []),
            ...(todo?.args ?? []),
            ...(vault?.args ?? []),
            ...(ask?.args ?? []),
            ...(screen?.args ?? []),
            ...(tab?.args ?? []),
            ...(automation?.args ?? []),
            ...(proc?.args ?? []),
            ...(recall?.args ?? []),
            ...(miniApp?.args ?? []),
            ...(mem0?.args ?? []),
            ...(desktop?.args ?? [])
          ]
          if (!containerPlan) return args
          const turns = [browser, todo, vault, ask, screen, automation, proc, recall, miniApp, mem0]
          const specs = turns.flatMap((t) => (t ? [t.mcp] : []))
          return stdioBridgeArgs(args, [...specs, ...(desktop ? (desktop.servers ?? [desktop.mcp]) : [])])
        }
        const claudeConfig = (): ClaudeTurnConfig => ({
          agentName: spec.agentName,
          model: spec.model,
          effort: spec.effort,
          permissionMode: runModeNow,
          // Several --mcp-config flags all load. The browser's stays first, then to-dos, vault, asks, screen and Zumi Bot's automations: the
          // order sideBrowser joins them in for side runs; the desktop's server goes after them. buildArgs merges the automations' and
          // the desktop's ask rules and the pause hook into one --settings. Those go in the spawn only, never the side base: side
          // runs keep their own settings. The agent's own parts (its settings and servers) go before every bridge, in the base too.
          disallowedTools: [...spec.disallowedTools, ...own.disallowedTools],
          extraArgs: [
            ...spec.extraArgs,
            ...own.extraArgs,
            ...claudeBridgeArgs(),
            ...(claudePause ? ['--settings', claudePause.settings] : []),
            ...allowArgs,
            ...(vaultGuard ? ['--settings', vaultGuard] : []),
            ...(sandboxSettings ? ['--settings', sandboxSettings] : []),
            // Voice loads only the --mcp-config servers above (its bridges): the CLI waits for every MCP server before the first
            // turn, and one unreachable user-level server cost each voice turn ~26 s (CLI 2.1.352).
            ...(voiceLean ? ['--strict-mcp-config'] : [])
          ],
          appendSystemPrompt: [system, browser?.prompt, desktop?.prompt, tab?.prompt, mem0?.prompt].filter(Boolean).join('\n\n'),
          thinking,
          ...(steering ? { replayUser: true } : {})
        })
        const claudeRun = (): RunHandle => this.claude.start(turnOf(env), claudeConfig())
        // The same run on this machine's model; the agent file is read here, since the run loads no agents folder.
        const localRun = (own: LocalDefinition): RunHandle =>
          this.local!.start(turnOf(env), {
            ...claudeConfig(),
            model: spec.model ?? own.model ?? undefined,
            agent: { name: spec.agentName, description: own.description, body: own.body },
            tools: own.tools,
            contextOverride: own.context
          })
        // Auto is ask-first on Antigravity; ZumiBot answers each request (autoJudge.ts). Compact runs read-only.
        const agyRunMode = engine === 'agy' ? (emulatedCompact ? 'plan' : runModeNow) : runModeNow
        // A Claude agent's file on Antigravity or Grok (Continue on… moved its chat here): its Claude file model is not this
        // engine's. A native agent keeps its file model, which may be a Claude model its engine hosts.
        const fileFromClaude = (engine === 'agy' || engine === 'grok') && (await this.engineOf(spec.agentName)) === 'claude'
        const protocolBaseline = this.d.acpCostBaseline
          ? { costBaseline: (sessionId: string) => this.d.acpCostBaseline!(chatId, ruleAgent(), sessionId) }
          : {}
        // Native Antigravity CLI (`agy acp`): body + turn system text via `_meta.antigravity.systemPrompt.append`, plus model and --add-dir.
        const agyRun = (): RunHandle => {
          const pickedModel =
            spec.model !== undefined ? agyModel(spec.model) : fileFromClaude ? agyFileModel(def?.model) : agyModel(def?.model)
          return this.agy!.start(
            { ...turnOf(env), env: env ?? {} },
            {
              ...protocolBaseline,
              ...(pickedModel !== undefined ? { model: pickedModel } : {}),
              // Single chats pass `engineChatEffort('agy', meta)` (default `'medium'`, since Medium is stored as absent),
              // intentionally superseding any legacy `-low|-medium|-high|-xhigh` suffix on a combined model ID; rooms
              // and direct callers with `effort: undefined` fall back to `modelSwitchPlan`'s suffix extraction.
              ...(spec.effort !== undefined ? { effort: spec.effort } : {}),
              permissionMode: agyRunMode,
              addDirs: addDirsOf(spec.extraArgs),
              systemPrompt: [def?.body ?? '', system, browser?.prompt, desktop?.prompt, tab?.prompt, mem0?.prompt].filter(Boolean).join('\n\n'),
              ...acpServersOf(false),
              requestTag: randomUUID()
            }
          )
        }
        // Native Grok Build CLI (`grok agent stdio`): body + turn system text ride the runner's first-prompt preamble. No effort, no
        // add-dirs: `grokAcpMode` runs every mode but plan as `default`.
        // `guarded` false: after Grok did not confirm the guard, so with no hook, keys or server that uses one.
        const grokRun = (guarded = grokGuard !== null): RunHandle => {
          const pickedModel =
            spec.model !== undefined ? grokModel(spec.model) : fileFromClaude ? grokFileModel(def?.model) : grokModel(def?.model)
          return this.grok!.start(
            { ...turnOf(env), env: (guarded ? env : envOf(undefined)) ?? {} },
            {
              ...protocolBaseline,
              ...(pickedModel !== undefined ? { model: pickedModel } : {}),
              permissionMode: runModeNow,
              systemPrompt: [def?.body ?? '', system, browser?.prompt, desktop?.prompt, tab?.prompt].filter(Boolean).join('\n\n'),
              ...acpServersOf(guarded),
              ...(guarded && grokGuard ? { guard: grokGuard } : {}),
              requestTag: randomUUID()
            }
          )
        }
        // The agent file's body, then the turn's system text and browser prompt, as `systemPrompt`; ZumiBot's bridges and the
        // agent's own MCP servers ride `mcpServers` over ACP (ZUMIBOT_* env is resolved per server inside `startAcp` and stripped from the agent itself).
        // Always an env object, so the adapter never falls back to this process's own: the caller lays the run env under it.
        const acpRun = (own: { bin: string; launch: AcpLaunch; body: string }): RunHandle =>
          this.acp!.start(
            { ...turnOf(env), bin: own.bin, env: env ?? {} },
            {
              args: own.launch.args,
              systemPrompt: [own.body, system, browser?.prompt, desktop?.prompt, tab?.prompt].filter(Boolean).join('\n\n'),
              ...acpServersOf(false),
              // Agents number their requests from 0 in every process: a fresh tag per attempt keeps a card from answering another's.
              requestTag: randomUUID(),
              // A room never stores a hand pick, so `spec.model` is absent there and the member keeps its own model.
              ...(spec.model ? { model: spec.model } : {}),
              // Medium when the engine has effort. The runner sets `thought_level` only when the session advertises it.
              ...(spec.effort !== undefined ? { effort: spec.effort } : {}),
              // A room has no picker: noteAcpOffer ignores a group chat.
              onSessionOffer: (offer) => this.noteAcpOffer(chatId, offer),
              ...protocolBaseline
            }
          )
        // The turn's messages and the auth header, and nothing else of this machine: no env, no folder, no system text, no body.
        // The header's value is in `scrub` already. A thread save is queued like the items', so the next send reads it.
        const aguiRun = (own: { endpoint: string; launch: AguiLaunch; thread: AguiThread | null }): RunHandle =>
          this.agui!.start(turnOf(undefined), {
            endpoint: own.endpoint,
            headers: aguiHeaders(own.launch, own.launch.authKey === null ? undefined : keys.env[own.launch.authKey]),
            authKey: own.launch.authKey,
            messages: aguiInput!,
            thread: own.thread,
            onThread: spec.compact
              ? () => {}
              : (t) =>
                  later(() =>
                    this.d.agui!.thread.save(chatId, t).catch((err: unknown) => {
                      if (err instanceof Error && err.message.startsWith('Chat not found')) return
                      const code = (err as { code?: unknown } | null)?.code
                      console.error('remote agent thread not saved:', typeof code === 'string' ? code : 'error')
                    })
                  ),
            // A server's ids are its own: a fresh tag per attempt keeps a card from answering another attempt's.
            requestTag: randomUUID()
          })
        if (cancelOnPause && (this.pauseFlags.has(chatId) || (await this.d.store.get(chatId))?.pause !== undefined)) {
          slot.onPause?.()
          return { exitCode: null, signal: null, stderr: '', spawnError: null, result: null, stopped: true }
        }
        let handle: RunHandle
        switch (engine) {
          case 'claude':
            handle = claudeRun()
            break
          case 'codex':
            handle = codexRun('cached')
            break
          case 'agy':
            handle = agyRun()
            break
          case 'grok':
            handle = grokRun()
            break
          case 'acp':
            handle = acpRun(acpOwn!)
            break
          case 'ag-ui':
            handle = aguiRun(aguiOwn!)
            break
          case 'local':
            handle = localRun(localOwn!)
            break
          default:
            handle = assertNever(engine)
        }
        slot.handle = handle
        if (cancelOnPause && (capStopped || this.pauseFlags.has(chatId))) slot.onPause?.()
        writeUnsent(handle)
        let outcome = await handle.done
        slot.handle = null
        // Hooks codex did not trust ended their run before any thread, so nothing ran with the keys and no guard. Once more with
        // their trust asked afresh (a codex update may hash differently), then with none, so the user's turn still runs.
        for (const next of ['fresh', 'none'] as const) {
          if (!codexHooks || !outcome.hooksUntrusted || r.reason || outcome.stopped) break
          if (next === 'none') {
            console.error('codex hooks not confirmed: running without the vault guard, the pause hook or API keys')
            // A security downgrade the user should see, ahead of the reply it applies to: only what this run lost, never CLI text.
            if (!unguardedNoticed) {
              unguardedNoticed = true
              const member = spec.author === undefined ? {} : { member: displayName(ruleAgent()) }
              addNotice(
                'unguarded',
                unguardedNoticeText({ vault: codexVault !== null, keys: keyEnv !== undefined, pause: codexPause !== null, ...member })
              )
              saveAndPush(false)
            }
          }
          handle = codexRun(next)
          slot.handle = handle
          outcome = await handle.done
          slot.handle = null
        }
        // The same on Grok: it ended before any prompt. Once more without the guard, the keys and what uses them; a Compact runs no
        // tools only because of its guard, so it fails instead.
        if (grokGuard && outcome.hooksUntrusted && !spec.compact && !r.reason && !outcome.stopped) {
          console.error('grok hooks not confirmed: running without the vault guard or API keys')
          if (!unguardedNoticed) {
            unguardedNoticed = true
            const member = spec.author === undefined ? {} : { member: displayName(ruleAgent()) }
            addNotice('unguarded', unguardedNoticeText({ engine, vault: true, keys: keyEnv !== undefined, pause: false, ...member }))
            saveAndPush(false)
          }
          handle = grokRun(false)
          slot.handle = handle
          outcome = await handle.done
          slot.handle = null
        }
        flushDeltas()
        await costReport
        // Steers this run never read go back to the front of the tray, before the turn ends and the queue looks at it.
        if (unreadSteers.size > 0) {
          const back = [...unreadSteers.keys()]
          unreadSteers.clear()
          unsentSteers.clear()
          await giveBack(back)
        }
        // A Codex prompt goes out only on a thread: a run that ended before one (an untrusted guard, a Stop during its check) read no note.
        let promptReached: boolean
        switch (engine) {
          case 'claude':
          case 'local':
            promptReached = true
            break
          case 'codex':
            promptReached = attemptSession !== null && !outcome.hooksUntrusted
            break
          case 'agy':
            promptReached = attemptSession !== null
            break
          case 'grok':
            promptReached = attemptSession !== null && !outcome.hooksUntrusted
            break
          // An ACP prompt goes out only on a session: one that ended before (a failed start, a Stop) read nothing.
          case 'acp':
            promptReached = attemptSession !== null
            break
          // A remote run starts with RUN_STARTED: one that ended before (refused, cut, a Stop) took nothing in.
          case 'ag-ui':
            promptReached = attemptSession !== null
            break
          default:
            promptReached = assertNever(engine)
        }
        if (!outcome.spawnError && promptReached) todoSpawned = true
        // Only the Claude CLI's logs can be searched for a cost; a Codex thread is never estimated.
        if (!costSeen && engine === 'claude') {
          try {
            this.d.onRunWithoutCost?.(chatId, attemptSession ?? attemptResume, ruleAgent())
          } catch (err) {
            console.error('onRunWithoutCost failed', err)
          }
        }
        endPending()
        await pending
        flushPartial()
        return outcome
      } finally {
        // In finally: an attempt that throws must not leave its estimate counted for good.
        try {
          this.d.spend?.ended(spendKey)
        } catch (err) {
          console.error('spend cap end failed', err)
        }
        clearSideLive()
        // Revokes the capability and aborts a call still open, which stops the asked agent.
        ask?.dispose()
        screen?.dispose()
        tab?.dispose()
        input?.dispose()
        todo?.dispose()
        vault?.dispose()
        automation?.dispose()
        proc?.dispose()
        recall?.dispose()
        memory?.dispose()
        miniApp?.dispose()
        mem0?.dispose()
        // Ends a vault approval still waiting (Stop, the turn over): the card must not stay pending.
        unregisterVault?.()
        vaultOpen.value = false
        closeVaultCards(turnId)
        // The screen turn's own dispose unregistered its callback; a look it aborted is closed here as interrupted.
        screenOpen.value = false
        closeScreenCards(turnId)
        tabOpen.value = false
        closeTabCards(turnId)
        inputOpen.value = false
        closeInputCards(turnId)
        // Both, even when one fails: no capability may outlive its attempt. The container too (its proxies, a leftover container).
        const disposed = await Promise.allSettled([browser?.dispose(), desktop?.dispose(), container?.dispose()])
        slot.disposeBrowser = null
        slot.disposeDesktop = null
        const failed = disposed.find((d): d is PromiseRejectedResult => d.status === 'rejected')
        if (failed) throw failed.reason
      }
    }

    let ok = false
    let stopped = false
    // The name the CLI is spawned with: a rename mid-turn must not change what end() reports.
    const spawnedName = spec.agentName
    let memoryBegun = false
    const live = { spec, ref }
    this.liveTurns.add(live)
    r.slots.add(slot)
    let memoryNote = ''
    let memoryIndexed = false // the turn was given the agent's index, so its attempts get the memory tools
    if (this.d.dispatch && !spec.compact) {
      // Single chats have no turn id: any id groups this reply's dispatches.
      dispatched = this.d.dispatch.begin(chatId, {
        turn: spec.turnId ?? randomUUID(),
        ...(spec.author === undefined ? {} : { member: spec.author })
      })
    }
    costCall('start', (t) => t.start(chatId, costAgent))
    timeCall('start', (t) =>
      t.start(chatId, costAgent, {
        chars:
          typeof spec.prompt === 'string'
            ? spec.prompt.length
            : spec.prompt.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0),
        attach: typeof spec.prompt !== 'string' && spec.prompt.some((p) => p.type !== 'text')
      })
    )
    let turnTimer: ReturnType<typeof setTimeout> | undefined
    try {
      if (embedRefusal !== null) throw new Error(embedRefusal)
      if (embed) {
        turnTimer = setTimeout(() => {
          embedTimedOut = true
          slot.handle?.stop()
        }, embed.turnMs)
        turnTimer.unref()
      }
      // The `memory` cap: a run without it repairs no index and reads no memory note. Claude's CLI reads the index and writes the
      // files itself; any other engine is told the index and gets ZumiBot's memory tools, but never on a guest's message.
      if (this.d.memory && !spec.compact && caps.memory) {
        memoryBegun = true
        try {
          const m = await this.d.memory.begin(spawnedName)
          if (m) {
            memoryDir = m.dir
            memoryIndexed = engine !== 'claude' && !guestTurn
            memoryNote = engine === 'claude' ? m.note : memoryIndexed ? memorySystem(m.index, m.note) : ''
          }
        } catch (err) {
          console.error('memory begin failed', err instanceof Error ? err.message : err)
        }
      }
      // Before the meta is read: a re-added folder may change nothing in it, but the CLI must find the folder. A throw lands in
      // this try's catch below, so it ends the turn as an error item, like a spawnError does.
      const folderNotice = await this.d.ensureFolder?.(chatId)
      if (folderNotice) {
        addNotice('worktree', folderNotice)
        saveAndPush(false)
      }
      const meta = await store.get(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`)
      const runDir = embed ? embed.folder : meta.cwd
      if (this.d.audit && !spec.compact) {
        const runKind: AuditRunKind = meta.workflow
          ? 'workflow'
          : spec.asked || meta.asked
            ? 'asked'
            : spec.author !== undefined
              ? 'room'
              : spec.auto
                ? 'routine'
                : 'chat'
        try {
          tap = this.d.audit.tap(
            {
              chatId,
              engine,
              runKind,
              mode: spec.permissionMode ?? this.d.permissionMode,
              turnId: spec.turnId ?? turnMessage,
              isolation: this.d.isolation?.levelOf(ruleAgent()) ?? 'off',
              ...(meta.workflow
                ? { workflow: { id: meta.workflow.workflowId, runId: meta.workflow.runId, stepId: meta.workflow.stepId } }
                : {})
            },
            { agent: ruleAgent, scrub: () => scrub, fillRow: fillRowInput }
          )
        } catch (err) {
          console.error('audit tap not made:', err instanceof Error ? err.name : 'error')
        }
      }
      const { snapshots, readFile } = this.d
      if (snapshots && readFile && caps.files && !spec.compact) {
        // A copy still being written when the chat is deleted must not recreate its folder (it may hold secrets).
        const guarded: typeof snapshots = {
          read: (id, copy) => snapshots.read(id, copy),
          put: async (id, text) => {
            if (!(await store.get(id))) throw new Error('Chat is gone')
            return snapshots.put(id, text)
          }
        }
        tracker = new FileTracker({
          cwd: meta.cwd,
          chatId,
          snapshots: guarded,
          now,
          items: () => ref.get(),
          readFile,
          // Only a fixed reason and the error code: fs errors carry copy paths, and file text must never reach a log.
          log: (_msg, err) => {
            const code = (err as { code?: unknown } | null)?.code
            console.error('file change not recorded:', chatId, typeof code === 'string' ? code : 'error')
          }
        })
      }
      let bin: string | null
      let missing = '' // the error when there is no bin
      switch (engine) {
        case 'claude':
          bin = await this.claude.locate()
          missing = notFoundText(engine, '')
          break
        case 'local':
          bin = (await this.local?.locate()) ?? null
          missing = notFoundText(engine, '')
          break
        case 'codex':
          bin = (await this.codex?.locate()) ?? null
          missing = notFoundText(engine, '')
          break
        case 'agy':
          bin = (await this.agy?.locate()) ?? null
          missing = notFoundText(engine, '')
          break
        case 'grok':
          bin = (await this.grok?.locate()) ?? null
          missing = notFoundText(engine, '')
          break
        // The launch is checked here (an untrusted one is never located), and again by each attempt, which spawns what it read.
        case 'acp': {
          const l = await this.acpLaunch(spec.agentName)
          bin = 'error' in l ? null : l.bin
          if ('error' in l) missing = l.error
          break
        }
        // The endpoint stands for the binary. Checked here, so a refused turn never reaches the reseed that drops the session.
        case 'ag-ui': {
          const l = await aguiCheck()
          bin = 'error' in l ? null : l.endpoint
          if ('error' in l) missing = l.error
          break
        }
        default:
          bin = assertNever(engine)
      }
      if (!bin) {
        addError(missing)
      } else {
        // A remote turn's message is marked, and saved, before its first request: the end stamp waits for the turn's end, so
        // a hard crash would leave this engine's rows under a message that says nothing of whose they are (foreignHistory).
        const own = ref.get().findIndex((i) => i.type === 'user' && i.id === turnMessage)
        const message = ref.get()[own]
        if (!spec.compact && engine === 'ag-ui' && message?.type === 'user' && message.engine !== 'ag-ui') {
          ref.set(ref.get().map((i, at) => (at === own ? { ...message, engine: 'ag-ui' as const } : i)))
          saveAndPush(false)
          await pending
        }
        const style = (await this.d.houseStyle?.()) ? HOUSE_STYLE : ''
        // Fixed text, last so the earlier parts keep their order; side runs (sideBase) inherit it. The list's state goes in the note.
        // The ask roster after it: it changes only when the agents do.
        const asks = askable ? await this.askRoster(spawnedName) : ''
        // Per turn, so an Agent Studio change applies from the next message; a failed read only costs the turn its recall.
        recallScope =
          this.d.recallTurns && caps.bridges && !guestTurn && !emulatedCompact
            ? await this.d.recallTurns.scopeOf(spawnedName).catch(() => null)
            : null
        // The bridge paragraphs only with the bridges (a remote agent gets none of either).
        // A visitor's run is told its spec's one paragraph: the house style, bridges and notes belong to the owner's chats.
        const system = embed
          ? embed.appendSystemPrompt
          : emulatedCompact
            ? [spec.systemPrompt ?? '', spec.handoff ? chatHandoffSection(spec.handoff) : '', style].filter(Boolean).join('\n\n')
            : [
                spec.systemPrompt ?? '',
                spec.handoff ? chatHandoffSection(spec.handoff) : '',
                style,
                memoryNote,
                this.d.todoTurns && todos ? TODO_SYSTEM : '',
                this.d.vaultTurns && caps.bridges && !guestTurn ? VAULT_SYSTEM : '',
                this.d.processTurns && caps.processes && caps.bridges && isolationOf() === 'off' && !guestTurn ? PROCESS_SYSTEM : '',
                recallScope !== null ? recallSystem(recallScope) : '',
                ...(caps.remote || engine === 'local'
                  ? []
                  : [RUN_SYSTEM, ...(isVoiceAssistant(spec.agentName) ? [] : [MINIAPP_SYSTEM, WHITEBOARD_SYSTEM])]),
                asks,
                screenable ? SCREEN_SYSTEM : '',
                inputable() ? INPUT_SYSTEM : ''
              ]
                .filter(Boolean)
                .join('\n\n')
        // The list's state after the message, for the CLI only (never an item). Compact gets none: /compact is the whole message.
        // Not without the bridges (remote): the note names the to-do tools, which such a run does not have. A proof turn gets
        // none either: the note asks for a review summary, and the card already has the work's own.
        const withTodoNote = async (content: UserContent, force: boolean): Promise<UserContent> => {
          if (!this.d.todos || spec.compact || spec.proof !== undefined || !todos || isVoiceAssistant(spec.agentName)) return content
          todoReadRev = undefined // a reseed's read replaces the first attempt's
          try {
            const note = await this.d.todos.note(chatId, ruleAgent(), { force, asked: spec.todoAsked === true })
            todoReadRev = note.rev
            return note.text === null ? content : withTrailingText(content, note.text)
          } catch (err) {
            // Only the code: an fs error names the data folder. The message goes as it would without to-dos.
            const code = (err as { code?: unknown } | null)?.code
            console.error('to-do note not added:', chatId, typeof code === 'string' ? code : 'error')
            return content
          }
        }
        // Session gone (or never cut-able): a fresh session seeded from the visible history, with the notice that says why
        // (none when the agent resumes no session at all: every turn reseeds, so it is no news).
        const reseed = async (notice: NoticeKind | null): Promise<RunOutcome> => {
          if (notice !== null) addNotice(notice)
          saveAndPush(true)
          await pending
          wantedSession = null
          if (savedSession !== null) await saveSession(null)
          // A seeded session has never seen the list, so it gets the whole note. A remote agent's attempt sends the turn's
          // messages, which hold the history already, so no seed is built for it.
          return attempt(bin, runDir, null, await withTodoNote(aguiInput !== null ? spec.prompt : spec.seedPrompt(history), true), system)
        }
        const resumeId = spec.reseed ? null : spec.sessionId
        // A cut run (Edit, Resend, a version switch) resumes a session from before the hidden turns, while `seen` is
        // already past the news their notes gave: it gets the whole note, as a new session does.
        // Only a plain resume continues the turn a stop cut short, so only it hears what the stop killed, last.
        const firstPrompt = async () => {
          const content = await withTodoNote(spec.prompt, spec.sessionId === null || spec.resumeAt !== undefined)
          return resumeId !== null && spec.resumeAt === undefined ? withLostNote(content) : content
        }
        let outcome = spec.reseed
          ? // Only the planned reseed can be a fresh start or a compacted start (silent); one after a missing session is an expiry, where that is news.
            await reseed(spec.compactedStart ? null : spec.freshStart ? 'fresh' : RESEED_IS_NEWS[engine] ? 'expired' : null)
          : await attempt(bin, runDir, resumeId, await firstPrompt(), system, spec.resumeAt)
        // A cut run is judged by its error text alone: a result that merely looks empty never means "missing", and a
        // failed cut is never retried as a plain --resume (that would write into the version being kept).
        // Codex says so itself (thread/resume found no thread); Claude's own wording is never read off a Codex run.
        // A cut the CLI refused because it would discard more than the turn it declared reseeds the same way: the refusal is
        // deterministic, so the cut is never sent again, and a fresh session from the visible items is the recovery path.
        const sessionGone = (o: RunOutcome): boolean => {
          switch (engine) {
            case 'claude':
            case 'local':
              return isMissingSession(resumeId !== null, spec.resumeAt === undefined ? o.result : null, o.stderr) || isCutRefused(o.stderr)
            case 'codex':
              return o.missingSession === true
            case 'agy':
              return o.missingSession === true
            case 'grok':
              return o.missingSession === true
            // A failed resume or load (or an agent that resumes none) says so itself: one reseed, as Codex's.
            case 'acp':
              return o.missingSession === true
            // A remote thread is never gone: every run sends the whole history, so there is nothing a reseed would add.
            case 'ag-ui':
              return false
            default:
              return assertNever(engine)
          }
        }
        if (!spec.reseed && !spec.compact && !r.reason && !outcome.stopped && forkIgnored === undefined && sessionGone(outcome)) {
          outcome = await reseed(outcome.noResume ? null : 'expired')
        }
        if (forkIgnored !== undefined) {
          addError(FORK_IGNORED_TEXT[engine](forkIgnored ?? undefined))
        } else if (capStopped && !r.reason) {
          // The pause's own end, not the user's Stop: it reads as a reply that ended, and finishPause adds the Paused notice.
          ok = true
        } else if (embedTimedOut && outcome.stopped && !r.reason) {
          addError(EMBED_COPY.timeout)
        } else if (embed && r.embedCap && r.reason === 'stopped') {
          // A reply that finished before the stop landed is kept (the runner marks `stopped` for a stop in the gap between the result
          // and the process exit too): the cap copy would replace a good answer.
          if (!outcome.result || outcome.result.isError) addError(EMBED_COPY.cap)
          else ok = true
        } else if (embed && r.reason === 'stopped' && outcome.result && !outcome.result.isError) {
          // The owner's Stop (or jump-in) landed after the reply was complete: the visitor keeps the answer, with no Stop notice to hide it.
          ok = true
        } else if (r.reason || outcome.stopped) {
          stopped = true
          addNotice(r.reason ?? 'stopped')
        } else if (outcome.spawnError) addError(outcome.spawnError)
        else if (!outcome.result || outcome.result.isError) {
          addError(
            // Fixed text for a Local run: the CLI's own may quote the server, or the chat.
            engine === 'local'
              ? LOCAL_TEXT.failed
              : outcome.stderr.trim() || `${ENGINE_LABEL[engine]} exited with code ${outcome.exitCode ?? outcome.signal}`,
            limitResets === undefined || spec.proof
              ? undefined
              : {
                  resetsAt: limitResets,
                  ...(spec.author === undefined ? {} : { agent: spec.author }),
                  // A compact the limit stopped is no work of the turn's: the chat must not continue by itself for it.
                  ...(spec.compact ? { compact: true as const } : {})
                }
          )
        } else if (emulatedCompact) {
          if (texts.join('\n\n').trim() === '') {
            addError(COMPACT_EMPTY)
          } else {
            ok = true
            saveContext({ used: null, window, at: now() })
          }
        } else {
          ok = true
          // If a turn after compaction succeeded without reporting new token counts (e.g. AG-UI or a window-less ACP agent),
          // clear the old compacted marker so the meter does not stay stuck on "Compacted".
          if (!spec.compact && context === null && spec.hadCompactedContext && spec.clearContext) {
            later(() => spec.clearContext!())
          }
        }
      }
    } catch (e) {
      addError(errorText(e))
    } finally {
      timeCall('end', (t) => t.end(chatId, costAgent, { ok, stopped }))
      clearTimeout(turnTimer)
      clearSideLive()
      if (sideBase) sideBase.active = false
      this.liveTurns.delete(live)
      slot.handle = null
      r.slots.delete(slot)
      // Steers taken after the last run ended, or for a turn that never started one, have nothing left to read them.
      steersClosed = true
      steerAckStop.abort()
      steerAcks.clear()
      if (unreadSteers.size > 0) {
        const back = [...unreadSteers.keys()]
        unreadSteers.clear()
        unsentSteers.clear()
        await giveBack(back)
      }
      endPending()
      await pending
      // Each finish step runs even if an earlier one fails; the first real error is rethrown.
      const errors: unknown[] = []
      const wanted = wantedSession
      if (wanted !== undefined && savedSession !== wanted) await finishStep(errors, () => spec.saveSession(wanted))
      const touch: MemoryTouch = { saved: 0, updated: 0 }
      for (const k of memoryTouched.values()) touch[k]++
      if (lastWork !== null && touch.saved + touch.updated > 0) {
        const id = lastWork
        ref.set(ref.get().map((i) => (i.id === id && (i.type === 'assistant' || i.type === 'tool') ? { ...i, memory: touch } : i)))
      }
      // What the turn did to the list goes on the same item, and settle points the turn's to-dos at it: one reply for both.
      const todoService = this.d.todos
      const todoList = spec.compact ? undefined : todoService
      const work = lastWork
      // The list is bookkeeping: its failure (an fs error, a malformed file) must not fail a reply the agent finished,
      // or the turn would lose its end stamp and onTurnEnd, and a room would halt. Never pushed to `errors`.
      const todoStep = async (fn: () => Promise<unknown> | unknown): Promise<void> => {
        try {
          await fn()
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('Chat not found')) return
          // Only the code: an fs error names the data folder, and item text must never reach a log.
          const code = (err as { code?: unknown } | null)?.code
          console.error('to-do list not updated:', chatId, typeof code === 'string' ? code : 'error')
        }
      }
      if (todoList) {
        await todoStep(() => {
          const t = todoList.touch(todoKey)
          if (t?.asked && t.asked.length > 0) cardAsked = true
          if (t && work !== null)
            ref.set(ref.get().map((i) => (i.id === work && (i.type === 'assistant' || i.type === 'tool') ? { ...i, todos: t } : i)))
        })
      }
      // What the turn did to the pinned apps, on the same item. Always taken, so a turn with no item leaves no record behind.
      const apps = this.d.miniAppTurns?.takeTouch?.(todoKey) ?? null
      if (apps && work !== null)
        ref.set(ref.get().map((i) => (i.id === work && (i.type === 'assistant' || i.type === 'tool') ? { ...i, miniApps: apps } : i)))
      await finishStep(errors, () => store.saveItems(chatId, [...ref.get()]))
      await finishStep(errors, () => pushItems(true))
      // What a Stop (or shutdown) killed, read before end() marks it: what ran when the stop was asked for and never came
      // back done, and what started while the CLI wound down and still runs. Only the agent's own subagents: a nested one
      // is part of its parent's work. Never a pause end (the wrap-up or the cap): nothing was running to kill there.
      const killed =
        stopped && dispatched
          ? dispatched
              .entries()
              .filter((d) => d.parent === null && (atStop.has(d.id) ? d.status !== 'done' : d.status === 'running'))
              .map((d) => d.description)
          : []
      // After the items are saved, so the Agent rows the panel's list checks against are on disk. Never throws.
      if (dispatched && this.d.dispatch) {
        dispatched.end(stopped ? 'stopped' : 'interrupted')
        await this.d.dispatch.finish(chatId, dispatched)
      }
      // After every attempt: what never came back is written as interrupted (a stop) or with no result.
      tap?.end(stopped)
      // A compact records nothing (it has no dispatch record); a cut compact may still retry its clear.
      if (killed.length > 0) await saveLost(killed)
      // A reply that ended on its own has had the note: a clear that failed when it started is tried once more.
      else if (ok && lostStored) await saveLost(null)
      if (ok && movedStored) await clearMoved()
      if (todoList) {
        await todoStep(() => todoList.settle(chatId, todoKey, work))
        // Seen as the note read it, not as it is now: a change made while the reply ran is still news next turn.
        const readRev = todoReadRev
        if (todoSpawned && readRev !== undefined) await todoStep(() => todoList.markSeen(chatId, ruleAgent(), readRev))
      }
      // After every attempt's bridge is disposed, so no new call can add to the record. One already in flight may still
      // finish: its change stays on the list, only outside this reply's touch.
      if (todoService) await todoStep(() => todoService.endTurn(todoKey))
      // The same: once every attempt's ask bridge is gone, the turn's ask counts can go.
      if (askable) {
        try {
          this.d.askEnd?.(todoKey)
        } catch {
          console.error('ask turn end failed')
        }
      }
      if (memoryBegun) {
        try {
          this.d.memory?.end(spawnedName, touch.saved + touch.updated > 0)
        } catch (err) {
          console.error('memory end failed', err instanceof Error ? err.message : err)
        }
      }
      // Before the rethrow, which skips onTurnEnd: the turn's card must not stay running.
      costCall('end', (t) => t.end(chatId, costAgent))
      if (errors.length > 0) throw errors[0]
    }
    // A fork-ignored run never ends a version: its session is the one it was meant to leave alone.
    const end: SessionCut | null =
      typeof wantedSession === 'string' && tip !== null && forkIgnored === undefined
        ? { session: wantedSession, at: tip, ...engineField(engine) }
        : null
    // Where this turn's prompt landed, so a later cut before it can declare the turn it discards. Claude only (Codex names its
    // own turns) and never a Compact, whose prompt is no message of the user's. Written with the end stamp and only with it:
    // the two go in one items write, and a turn that recorded no end is no cut point either, so its prompt declares nothing.
    const sent: SessionCut | null =
      end !== null && engine === 'claude' && !spec.compact ? { session: end.session, at: attemptPrompt } : null
    if (!spec.compact) {
      try {
        this.d.onTurnEnd?.({
          chatId,
          agent: spec.author ?? spec.agentName,
          ...(spec.proof ? { proof: true as const } : {}),
          outcome: stopped ? 'stopped' : ok ? 'ok' : 'error',
          reply: texts.join('\n\n'),
          ...(spec.asked ? { asked: true as const } : {}),
          ...(spec.workflow ? { workflow: true as const } : {}),
          ...(spec.council ? { council: true as const } : {}),
          ...(cardAsked ? { cardQuestions: true as const } : {})
        })
      } catch {
        /* a signal for notifications must not change the turn */
      }
    }
    return { text: texts.join('\n\n'), ok, stopped, end, ...(sent ? { sent } : {}) }
  }
}

/** The host a WebFetch call names, lower-cased; null when its url is missing or not http(s). */
function hostOfFetch(input: unknown): string | null {
  const url = (input as { url?: unknown } | null)?.url
  if (typeof url !== 'string') return null
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase() : null
  } catch {
    return null
  }
}
