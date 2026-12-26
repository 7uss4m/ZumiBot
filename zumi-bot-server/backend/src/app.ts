import { chatSource } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { folderOfRule } from '@zumibot/shared/allowRules'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { groupKey } from '@zumibot/shared/sidebarLayout'
import type { ChatMeta } from '@zumibot/shared/types'
import type { PeersView } from '@zumibot/shared/peers'
import type { Workflow } from '@zumibot/shared/workflows'
import type { PreviewService } from './core/previews/previewService'
import { AuthStore } from './auth/authStore'
import { createGate, isSecureOrigin } from './auth/guard'
import { createLimiter } from './auth/rateLimit'
import { type Config } from './config'
import { controlPath, serveControl } from './control'
import { OLD_BUILT_IN_NAMES, migrateOldBuiltIn } from './core/agents/oldBuiltIn'
import { ChatService } from './core/chat/chatService'
import type { CommandResolver } from './core/chat/commandResolver'
import { mergeInlineJson, runClaude } from './core/chat/claudeRunner'
import { runCodex } from './core/codex/codexRunner'
import { LiveVoiceService } from './core/liveVoice/liveVoiceService'
import { resolveBrowserRuntime } from './core/browser/browserRuntime'
import { createMem0Turn } from './core/memory/mem0Turn'
import { SemanticRecallService } from './core/memory/semanticRecall'
import { codexPauseHook, codexVaultHooks } from './core/codex/codexHooks'
import { engineCaps, chatEngine } from '@zumibot/shared/engine'
import { TaskQueue } from './core/chat/taskQueue'
import { ackMessage, runAck } from './core/chat/acknowledge'
import { runRoute } from './core/todos/commentRouting'
import type { RunCost } from './core/usage/runCost'
import { claudeUsageOf, listClaudeProfiles, readSavedClaudeDir, saveClaudeProfile } from './core/claudeAccount'
import { AgyUsageTracker, withAgyUsage } from './core/agy/agyAccount'
import { codexReadingsOnly, withCodexUsage } from './core/codex/codexAccount'
import { SpendCaps } from './core/caps/spendCaps'
import { NightShift } from './core/nightShift/nightShift'
import type { BoardWork } from './rpc/handlers'
import { RoutineRunner } from './core/routines/routineRunner'
import { LimitResumes } from './core/chat/limitResumes'
import { routineEditing } from './core/routines/routineEditing'
import { workflowEditing } from './core/workflows/workflowEditing'
import { stepRuleSaver } from './core/workflows/stepRuleSave'
import { WorkflowRunner } from './core/workflows/workflowRunner'
import { checkMailbox } from './core/workflows/mailWatchers'
import { connectImap } from './core/workflows/mailClient'
import { WorkflowEventDispatcher } from './core/workflows/workflowEvents'
import { replyEvent } from './core/workflows/workflowEventSources'
import type { WorkflowEvent } from '@zumibot/shared/workflowEvents'
import { createVoiceLimiter } from './http/voice'
import { capNote, effectiveLimit } from '@zumibot/shared/memory'
import { isNewReportEntry } from '@zumibot/shared/inbox'
import { cardQuestionChats } from './core/notify/quietSummary'
import { attemptTurnEnded } from './core/attempts/attemptSets'
import { vaultEnvOf } from './core/vault/vaultEnv'
import { acpRecord, aguiRecord } from './core/acp/launchTrust'
import { startAgui } from './core/agui/aguiRunner'
import { createAguiTest } from './core/agui/aguiTest'
import { acpLocate } from './core/acp/acpLocator'
import { createAcpTest } from './core/acp/acpTest'
import { startAcp, type AcpRunOptions } from './core/acp/acpRunner'
import { createReadOnlySandbox } from './core/acp/readOnlySandbox'
import { scrubbedHandoffs } from './core/vault/scrubBridges'
import { grokGuards } from './core/grok/grokGuard'
import { vaultGuardSettings } from './core/vault/vaultGuard'
import { startConnectors } from './core/connectors/connectorsService'
import { connectorsGuardSettings } from './core/connectors/connectorsGuard'
import { askRoster } from './core/asks/askPrompt'
import { trashPath } from './core/trash'
import { restoreFile, type RestoreDeps } from './core/files/restoreFile'
import { previewRevert, revertFiles } from './core/files/revertFiles'
import { ensureDataDir } from './dataDir'
import { aguiAllowLocal, claudeSdkEngineOn, devEnv } from './devEnv'
import { createAppServer } from './http/server'
import { acquireDataLock } from './lock'
import { migrateFromDesktop } from './migrate'
import { createHandlers } from './rpc/handlers'
import type { PanelHub } from './rpc/panelHub'
import { createHub, type Hub } from './rpc/hub'
import { guardEmbedChats, guardEmbedConn } from './rpc/embedGuard'
import { isEmbedChat } from './core/embeds/embedChats'
import { createNotifyHandlers } from './rpc/handlers/notifyHandlers'
import { loginDir } from './http/loginDir'
import { sweepStaleIpcDirs } from './core/ipc/staleIpcDirs'
import { createUndo } from './wiring/undo'
import { serveBridgeHttp } from './core/ipc/bridgeHttp'
import { serveMem0Http } from './core/memory/mem0Http'
import type { WiringContext } from './wiring/context'
import { resolveFileHook, resolveHook, wireIsolation } from './wiring/isolation'
import { wireEmbeds } from './wiring/embeds'
import { wireAudit } from './wiring/audit'
import { wireEngineProbes, wireRunEnv } from './wiring/engines'
import { wireJev } from './wiring/jev'
import { createAgyJudge } from './core/agy/autoJudge'
import { runAutoCheck, withinCheckTime } from './core/agy/autoCheck'
import { wireLocal } from './wiring/local'
import { wireLineage } from './wiring/lineage'
import { wireSearch } from './wiring/search'
import { wireShares } from './wiring/shares'
import { wireInvites } from './wiring/invites'
import { sendGuestText, takesPickImages } from './rpc/handlers/chatsHandlers'
import type { TurnCost } from '@zumibot/shared/missionControl'
import { wireSettings, wireStores } from './wiring/stores'
import { wireUsage } from './wiring/usage'
import { scrubOfVault, wireVault, wireVaultApprovals, wireVaultIpc } from './wiring/vault'
import { GOING_AWAY } from './wiring/context'
import { wireNightShiftStore } from './wiring/nightShift'
import { wireCapStore } from './wiring/caps'
import { wireRoutineStore } from './wiring/routines'
import { wireWorkflowStores } from './wiring/workflows'
import { wireAttachments } from './wiring/attachments'
import { wirePicks } from './wiring/picks'
import { disallowedToolsOf, wireChatRuntime } from './wiring/chatRuntime'
import { wireBrowsers } from './wiring/browsers'
import { wireDesktops } from './wiring/desktops'
import { wireNotify } from './wiring/notify'
import { wireReminders } from './wiring/reminders'
import { wireConflictRadar, wireWorktrees } from './wiring/github'
import { wireRoutineEvents } from './wiring/routines'
import { wireWorkflowEvents } from './wiring/workflows'
import { wireMemory } from './wiring/memory'
import { wireTodos } from './wiring/todos'
import { wirePreviews } from './wiring/previews'
import { createPreviewsHandlers } from './rpc/handlers/previewsHandlers'
import { wireProcesses } from './wiring/processes'
import { terminalRunEvent } from './core/terminals/terminalRun'
import { wireGoals } from './wiring/goals'
import { wireProof } from './wiring/proof'
import { wireAutopilot } from './wiring/autopilot'
import { wireTerminals, type TerminalsNeeds } from './wiring/terminals'
import { wireRecall } from './wiring/recall'
import { wireReplyOptions } from './wiring/replyOptions'
import { wireCatchUp } from './wiring/catchUp'
import { wireWelcome } from './wiring/welcome'
import { wireRewrite } from './wiring/rewrite'
import { wireCommit } from './wiring/commit'
import { wireTour } from './wiring/tour'
import { wireChatTitles } from './wiring/chatTitles'
import { wireCoach } from './wiring/coach'
import { wireRatings } from './wiring/ratings'
import { wireTwin } from './wiring/twin'
import { wireWrapped } from './wiring/wrapped'
import { wireWhiteboard } from './wiring/whiteboard'
import { wireAsks } from './wiring/asks'
import { wireTeleport } from './wiring/teleport'
import { wirePeers } from './wiring/peers'
import { wireHubEarly, wireHubLate } from './wiring/hub'
import { hubRoutedHandlers } from './core/hub/hubBoard'
import { hubRoutineHandlers, mergedRoutines } from './core/hub/hubRoutinesLocal'
import { hubWorkflowHandlers, mergedWorkflows } from './core/hub/hubWorkflowsLocal'
import { hubNightHandlers } from './core/hub/hubNightShiftLocal'
import { hubAppBridge, hubAppRefresh, hubAppStore } from './core/hub/hubMiniAppsLocal'
import { newScratchFolder } from './core/chat/scratchFolder'
import { peerAssignee, routinePeer } from '@zumibot/shared/hub'
import { wireWebPick } from './wiring/webPick'
import type { TeleportOwner } from './core/teleport/owner'
import type { TeleportService } from './core/teleport/teleportService'
import type { PeerStore } from './core/peers/peerStore'
import { wireScreen } from './wiring/screen'
import { wireWebTab } from './wiring/webTab'
import { wireTerminalInput } from './wiring/terminalInput'
import { wireAutomationIpc } from './wiring/automations'
import { wireAppEvents } from './wiring/events'
import { wireExtensions } from './wiring/extensions'
import { wireAutoskill } from './wiring/autoskill'
import { wireBackup } from './wiring/backup'
import { applyPendingRestore } from './core/backup/applyRestore'
import { wireDiagnostics } from './wiring/diagnostics'
import { wireAccount } from './wiring/account'
import { wireAgents } from './wiring/agents'
import { wireHooks } from './wiring/hooks'
import { wireUpdate } from './wiring/update'
import { wireChannels } from './wiring/channels'
import { wirePacks } from './wiring/packs'
import { wireEditing } from './wiring/editing'
import { wireWorkflowTriggers } from './wiring/workflowTriggers'
import { late } from './wiring/late'
import { wireNightShift } from './wiring/nightShift'
import { wireRemembering, type WiredRemembering } from './wiring/remembering'
import { wireSpendCaps } from './wiring/caps'
import { wireWorkflowRunner } from './wiring/workflows'
import { wireRoutineRunner, wireWatches } from './wiring/routines'
import { ListSections } from './core/store/listSections'
import type { WatchService } from './core/routines/watchService'
import { wireLimitsAndLater } from './wiring/chatQueue'
import { wirePullRequests } from './wiring/github'
import { wireTaskQueue } from './wiring/chatQueue'
import { wireKeepWarm } from './wiring/keepWarm'
import { wireSide } from './wiring/side'
import { wireRooms } from './wiring/rooms'
import { wireVoice } from './wiring/voice'
import { wireMiniApps, wireMiniAppTools } from './wiring/miniapps'
import { replyRoots } from './core/media/mediaFiles'

// A backstop: `serve` runs startSetupServer first, which serves the browser wizard instead of failing.
export const NEEDS_AUTH = 'Not set up yet. Open /setup in a browser, or run "zumibot-server set-password" and "zumibot-server setup-2fa".'
const DRAFT_MAX_AGE_MS = 24 * 60 * 60_000

export interface RunningServer {
  // Synchronous, for a forced exit: removes the lock file if it is ours.
  releaseLock(): void
  port: number
  origin: string
  close(): Promise<void>
}

/** Wires every service together and listens on 127.0.0.1 (a reverse proxy is the only way in from outside). */
export async function startServer(
  input: Config,
  // restart: Local mode's update asks the process to stop so the desktop shell starts it again (cli.ts wires it).
  // relaunch: a restore asks the same in every mode; a server's supervisor (systemd, Docker, launchd) starts it again.
  // onCleanup: a test hook, told each cleanup's label as close() or a failed start runs it.
  // ptySpawn: a test hook, a fake pty in place of node-pty for the terminals.
  io: {
    out?(line: string): void
    restart?(): void
    relaunch?(): void
    onCleanup?(label: string): void
    ptySpawn?: TerminalsNeeds['spawn']
  } = {}
): Promise<RunningServer> {
  const out = io.out ?? ((l: string) => console.log(l))
  // A copy: the gate reads config.origin on every call, and local mode learns its port only after listening.
  const config: Config = { ...input }
  const { dataDir } = config
  const auth = new AuthStore(dataDir, Date.now)

  if (config.mode === 'vps') {
    const set = await auth.configured()
    if (!set.password || !set.totp) throw new Error(NEEDS_AUTH)
  }

  await ensureDataDir(dataDir)
  const releaseLock = await acquireDataLock(dataDir)
  // An unconfirmed browser or desktop cleanup keeps the lock: their processes may still use the data dir.
  let browserCleanupFailed = false
  let desktopCleanupFailed = false
  const undo = createUndo(io.onCleanup)
  undo.push('lock', async () => {
    if (!browserCleanupFailed && !desktopCleanupFailed) await releaseLock()
  })
  const unwind = (): Promise<void> => undo.unwind()

  try {
    // A SIGKILLed or crashed server never ran close(), so its IPC and container run folders stay in /tmp; never throws.
    const sweptIpcDirs = await sweepStaleIpcDirs()
    if (sweptIpcDirs) out(`removed ${sweptIpcDirs} socket folders left by a server that did not shut down`)

    const home = process.env['HOME'] || homedir()
    const savedProfile = readSavedClaudeDir(dataDir, home)
    if (savedProfile.set) {
      if (savedProfile.dir) process.env['CLAUDE_CONFIG_DIR'] = savedProfile.dir
      else delete process.env['CLAUDE_CONFIG_DIR']
    }
    // The user's Claude Code config folder and the vault key's folder: one value each for every service below.
    const claudeDir = process.env['CLAUDE_CONFIG_DIR'] || join(home, '.claude')
    // A restore waiting from before the restart goes in now, under the lock and before any store reads its file.
    await applyPendingRestore({ dataDir, claudeDir, now: () => Date.now(), out })

    if (config.mode === 'local' && config.migrateFrom) {
      const copied = await migrateFromDesktop(config.migrateFrom, dataDir)
      if (copied.length) out(`migrated from the desktop app: ${copied.join(', ')}`)
    }

    const keyDir = dirname(resolve(config.vaultKeyFile))
    // Before every bridge's IPC, which registers its route here. Closed late in the unwind, after the runs and the IPCs.
    const bridgeHttp = await serveBridgeHttp()
    undo.push('bridgeHttp', () => bridgeHttp.close())
    // Mem0 has no IPC of its own: its route holds each Claude turn's config under the turn's token.
    const mem0Http = serveMem0Http(bridgeHttp)
    // Declared here so ctx's sends can name it; assigned once the handlers exist (createHub, near the end).
    let hub: Hub
    let panelHub: PanelHub | null = null
    const ctx: WiringContext = {
      config,
      dataDir,
      home,
      claudeDir,
      keyDir,
      out,
      broadcast: (e) => {
        hub.broadcast(e)
        panelHub?.broadcast(e)
      },
      sendTo: (connId, e) => hub.sendTo(connId, e),
      now: () => Date.now(),
      sessionValid: config.mode === 'vps' ? (k) => auth.checkSessionKey(k) : async () => true,
      cleanupFailed: {
        browser: () => {
          browserCleanupFailed = true
        },
        desktop: () => {
          desktopCleanupFailed = true
        }
      },
      undo,
      bridgeHttp
    }
    const { agents, chats } = wireStores(ctx)
    // Filled by wireInvites (built after the chat store and the feed it needs); a cost event before that counts for no invite.
    const inviteCost = late<(c: TurnCost) => void>('inviteCost')
    const { projectsDir, costBaseline, usageStore, usage, dispatch, turnCosts, turnTimes } = wireUsage(ctx, {
      chats,
      workflowStore: () => workflowStore,
      turnCost: (c) => inviteCost.peek()?.(c),
      embeds: () => embeds.get().store
    })
    const { auditDir, auditLog, audit, xray } = await wireAudit(ctx, {
      chats,
      dispatch,
      usageStore,
      projectsDir,
      runner: () => runner
    })
    const { search } = wireSearch({ chats, usage, dispatch })
    const { settings, sidebar, approvals, launchTrust } = await wireSettings(ctx)
    let peers: PeerStore | undefined // built after the vault, which scrubs its tokens through this
    const { vault, channelStore, channelTokens, connectorStore } = await wireVault(ctx, { peerSecrets: () => peers?.secrets() ?? [] })
    const { jevStore, jevClient, jev } = wireJev(ctx)
    const { voiceStore, transcriber, cleaner, speaker } = wireVoice(ctx)
    const { claude, runEnv } = wireRunEnv({ settings })
    const { localStore, localServer, local } = wireLocal(ctx, { claude, runEnv, agents })
    const { isolation, endContainers } = await wireIsolation(ctx, { runEnv, claude, chats, auditDir })
    const liveVoice = new LiveVoiceService({
      dataDir,
      agentsDir: config.agentsDir,
      origin: () => config.origin,
      secret: () => config.localSecret,
      onChange: (state) => hub?.broadcast({ event: 'liveVoice:state', payload: state }),
      log: (line) => console.error(line)
    })
    const { thinkingProbe, dropsTurnProbe, codexLocate, codexInfo, agyLocate, agyInfo, ollamaInfo, grokLocate, grokInfo } =
      wireEngineProbes({ runEnv, ollamaUrl: () => liveVoice.getSettings().ollamaUrl })
    const agyUsage = new AgyUsageTracker(agyLocate)
    // What every engine's guard keeps agents off: the vault's key and file, and the audit log.
    const guardPaths = { keyFile: config.vaultKeyFile, vaultFile: join(dataDir, 'vault.json'), home, auditDir }
    const grokHooks = grokGuards(
      join(dataDir, 'grok-guard'),
      { ...guardPaths, connectorsFile: join(dataDir, 'connectors.json') },
      resolveHook('grokPathHookEntry')
    )
    let tasks: TaskQueue // ChatService's onIdle needs it, and it needs ChatService
    let runner: RoutineRunner // the same for ChatService's onIdle and push
    let watches: WatchService | undefined // the todo bridge's watch tools need the scheduler, built after it
    let workflowRunner: WorkflowRunner // the same: its Agent steps follow their chats through onIdle and push
    // Built after the runner, but the sources it listens to (replies, to-dos, Inbox) are built before it and may fire
    // in between, so they reach it through this, which is undefined until then (nothing is lost: no workflow runs yet).
    const eventDispatcher = late<WorkflowEventDispatcher>('eventDispatcher')
    // Fire and forget: a workflow event never changes the turn, to-do or message that caused it.
    const fireEvent = (e: WorkflowEvent | null): void => {
      if (e) void eventDispatcher.peek()?.emit(e)
    }
    const fireChatEvent = (chatId: string, build: (meta: ChatMeta | null) => WorkflowEvent | null): void => {
      if (!eventDispatcher.peek()) return
      // A chat a run's step waits on (a Chat step posts into the user's own chat): its replies and to-dos are the run's, so
      // they start nothing, or a reply workflow posting back into it would loop. Read now: the step settles right after.
      if (workflowRunner.runsIn(chatId).length > 0) return
      void chats.get(chatId).then(
        (m) => fireEvent(build(m)),
        () => undefined
      )
    }
    // Late: ChatService asks for a visitor's run spec each turn; the embeds need the finished ChatService (wireEmbeds, below).
    const embeds = late<Awaited<ReturnType<typeof wireEmbeds>>>('embeds')
    // Late: ChatService saves a Room step's rule through workflowEditing, built after the runner.
    const stepRuleSave = late<ReturnType<typeof stepRuleSaver>>('stepRuleSave')
    let limits: LimitResumes // the same for ChatService's onIdle and the task queue's onNewTurn
    let askCommands: Pick<CommandResolver, 'forSend'> | undefined // ChatService's asks read it; it is built after the task queue
    // A run's new room goes first in its section: a routine's room and a Room step's copy.
    const placeRoom = async (chatId: string, sectionId: string): Promise<void> => {
      const layout = await sidebar.placeFirst(sectionId, groupKey(chatId))
      if (layout) sidebarChanged(layout)
    }
    let spendCaps: SpendCaps // ChatService prices turns into it, and it pauses chats through the task queue
    let nightShift: NightShift // SpendCaps asks it about a shift's chats, ChatService tells it of a turn's end: both closures, built below
    let remembering: WiredRemembering // built after editing/Night Shift; ChatService.onTurnEnd and RoutineRunner reach it by closure
    let boardWork: BoardWork | null = null // handed over by createHandlers, once the board's services exist
    const { nightShiftStore } = await wireNightShiftStore(ctx)
    const { capStore } = await wireCapStore(ctx)
    const { routineStore } = wireRoutineStore(ctx)
    const { workflowStore, workflowMessages } = wireWorkflowStores(ctx, { fireEvent })
    const { feed, files, snapshots } = wireAttachments(ctx)
    const { browserShots, picks } = wirePicks(ctx, {
      chats,
      files,
      feed,
      vault,
      browser: () => browsers.manager,
      chatService: () => chatService
    })
    const { tmp, pauseHooks, readFile } = wireChatRuntime(ctx)
    const { vaultApprovals } = wireVaultApprovals(ctx)
    const { recordings, recordingsChanged, recordingFollows, browsers, closeBrowsers, browserHub } = await wireBrowsers(ctx, {
      agents,
      chats,
      feed,
      files,
      browserShots,
      picks,
      vault,
      vaultApprovals
    })
    const { desktops, closeDesktops, desktopHub } = await wireDesktops(ctx, { agents, chats, feed })
    // Before notify: its push hands every chat push to the guest hub. ChatService, the queue and push come later, by closure.
    const {
      inviteStore,
      guestHub,
      invites,
      turnCost: inviteTurnCost,
      chatCapped: guestCapped,
      guestRefusal,
      chatRemoved: invitesChatRemoved,
      agentGone: invitesAgentGone,
      agents: inviteAgents
    } = await wireInvites(ctx, {
      chats,
      agents,
      feed,
      stopChat: async (id) => chatService.stop(id),
      sendGuestText: (chatId, text, guest) => sendGuestText({ chats, tasks, picks }, chatId, text, guest),
      answerQuestions: async (chatId, requestId, answers, agent) => chatService.answerQuestions(chatId, requestId, answers, agent),
      answerPlan: async (chatId, requestId, approve, feedback, agent) =>
        chatService.answerPlan(chatId, requestId, approve, feedback, agent),
      push: (p) => push(p)
    })
    inviteCost.set(inviteTurnCost)
    const {
      notifyStore,
      quietStore,
      quietTimer,
      presence,
      notify,
      push,
      onPush,
      reads,
      setNotifyTargets,
      setTodoPush,
      setChannelPush,
      setInShift,
      setTimeZone,
      setQuietSources
    } = wireNotify(ctx, {
      chats,
      routineStore,
      feed,
      runner: () => runner,
      workflowRunner: () => workflowRunner,
      guestPush: (p) => guestHub.publishChat(p)
    })
    // After notify: a due reminder is delivered through it. Loads the file now; its timer starts at recover().
    const { reminders } = await wireReminders(ctx, { notify, chats })
    const exportSource = {
      get: (id: string) => chats.get(id),
      loadItems: (id: string) => chats.loadItems(id),
      timeZone: () => settings.timeZone()
    }
    const { shares, shareStore } = await wireShares(ctx, { exports: exportSource })
    const { git, worktrees } = wireWorktrees({ runEnv, chats, push })
    const { gitChanges, conflictRadar, stop: stopConflictRadar } = wireConflictRadar(ctx, { chats, git, feed, onPush })
    const lineage = wireLineage(ctx, { chats, git, changes: gitChanges, snapshots, usage: usageStore })
    // Before processes: a deleted chat's removal listener ends its shells too.
    const { terminals, terminalSwitch, terminalConnHandlers } = await wireTerminals(ctx, {
      chats,
      worktrees,
      runEnv,
      push,
      hub: () => hub,
      // Called only by a terminal:run, after the processes wiring below has run.
      engineOf: (agent) => engineOf(agent),
      spawn: io.ptySpawn
    })
    const routineEvents = wireRoutineEvents(ctx, { routineStore })
    const {
      syncWatchers,
      workflowsChanged: localWorkflowsChanged,
      stopWatchers,
      inboxChanged: localInboxChanged,
      setWatchers,
      startWatching
    } = wireWorkflowEvents(ctx, {
      workflowStore,
      // Read late: the hub's client is made just below.
      hubWorkflowsOn: () => hubEarly.client.workflowsOn()
    })
    const { memoryStore, memoryTurns, memoryChanged, autoMemoryOff, memoryNote, memorySideSystem, memoryIpc } = await wireMemory(ctx, {
      agents
    })
    const scrubOf = scrubOfVault(vault)
    // The hub (docs/architecture/hub.md): its client and the paired servers' chat links come before the board; the owner
    // and the worker once the handlers exist (wireHubLate, below).
    const hubEarly = wireHubEarly()
    // On a hub, an Inbox change (a Night Shift report) also wakes the paired servers' long-polls.
    const inboxChanged = (): void => {
      localInboxChanged()
      hubLate?.owner.changed()
    }
    let hubLate: ReturnType<typeof wireHubLate> | null = null
    // Every tab's routines list: the hub's with this server's own watches while the hub has the routines, else this
    // server's. Each change also wakes the paired servers' long-polls and reports the hub's runs that ran here.
    const routinesChanged = (): void => {
      hubLate?.owner.changed()
      hubLate?.runs.sync()
      if (!hubEarly.client.routinesOn()) return routineEvents.routinesChanged()
      void mergedRoutines(hubEarly.client, routineStore).then(
        (payload) => ctx.broadcast({ event: 'routines:changed', payload }),
        () => undefined
      )
    }
    // The same for the workflows: the hub's with this server's own watches' while the hub has them. Each change also wakes
    // the paired servers' long-polls (a step job may wait for one of them).
    const workflowsChanged = (): void => {
      hubLate?.owner.changed()
      if (!hubEarly.client.workflowsOn()) return localWorkflowsChanged()
      syncWatchers()
      void mergedWorkflows(hubEarly.client, workflowStore).then(
        (payload) => ctx.broadcast({ event: 'workflows:changed', payload }),
        () => undefined
      )
    }
    const hubOwnerOf = () => {
      if (!hubLate) throw new Error('hub not ready')
      return hubLate.owner
    }
    // Filled by wireTwin, below: a task agent's questions reach the twin once it exists.
    let twinBoard: Awaited<ReturnType<typeof wireTwin>>['twinBoard'] | null = null
    // Filled by wireProof, once the check loop and the goals exist.
    let proofLate: ReturnType<typeof wireProof>['proof'] | null = null
    const {
      todos,
      routed: routedTodos,
      todoIpc,
      sweepCards
    } = await wireTodos(ctx, {
      twinBoard: () => twinBoard,
      cardsChanged: () => void proofLate?.cardsChanged().catch(() => console.error('proof clean-up failed')),
      chats,
      files,
      tmp,
      nightShiftStore,
      fireChatEvent,
      scrubOf,
      setTodoPush: (fn) =>
        setTodoPush((p) => {
          fn(p)
          proofLate?.chatPush(p)
        }),
      reminders,
      timeZone: async () => (await settings.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      watches: () => {
        if (!watches) throw new Error('Watches unavailable')
        return watches
      },
      links: hubEarly.links,
      boardChanged: () => hubEarly.boardChanged(),
      hubClient: hubEarly.client,
      alsoPush: (p) => hubLate?.worker.chatPush(p)
    })
    // Filled once Autopilot is built, below; read by the check loop's settled hook.
    let autopilotLate: { checkSettled(chatId: string): void } | null = null
    let previewsLate: PreviewService | null = null
    const { wakes, permissionMode, engineOf, processes, processIpc, runEnded, checks, pgidOf, untilOf } = await wireProcesses(ctx, {
      agents,
      chats,
      audit,
      isolation,
      runEnv,
      search,
      terminals,
      turnCosts,
      turnTimes,
      scrubOf,
      push,
      goals: () => goals,
      // A check lost at the restart ends while processes load, before Autopilot exists: its recover() covers those cards.
      autopilot: () => autopilotLate ?? { checkSettled: () => undefined },
      checkEnded: (chatId, how, rerun) =>
        void proofLate?.checkEnded(chatId, how, rerun).catch(() => console.error('proof after a check failed')),
      tasks: () => tasks,
      chatService: () => chatService,
      spendCaps: () => spendCaps,
      previews: () => previewsLate
    })
    const previews = await wirePreviews(ctx, { pgidOf, untilOf, audit })
    previewsLate = previews.service
    terminals.onRunEnd((e) => runEnded(terminalRunEvent(e, scrubOf(e.agent))))
    const { goals } = wireGoals({ chats, push, tasks: () => tasks })
    const { proof, proofStore, proofBrowserTurns } = wireProof(ctx, {
      todos,
      chats,
      files,
      git,
      checks,
      processes,
      pgidOf,
      engineOf,
      runEnv,
      browsers,
      tasks: () => tasks,
      chatService: () => chatService
    })
    proofLate = proof
    const { autopilot } = await wireAutopilot(ctx, {
      chats,
      agents,
      push,
      git,
      worktrees,
      checks,
      pullRequests: () => pullRequests,
      spendCaps: () => spendCaps,
      claude,
      runEnv,
      usage,
      todos,
      timeZone: () => settings.timeZone(),
      tasks: () => tasks,
      chatService: () => chatService
    })
    autopilotLate = autopilot
    const { vaultIpc } = await wireVaultIpc(ctx, { vault })
    const { recallScopeOf, recallIpc } = await wireRecall(ctx, { agents, search, chats })
    // While the hub holds the Apps, every app read and write goes there (docs/architecture/hub.md).
    const {
      miniAppStore,
      localMiniAppStore,
      miniAppAgentService,
      miniAppIpc,
      miniAppsChanged,
      miniAppDataChanged,
      miniAppShare,
      miniAppShareStore
    } = await wireMiniAppTools(ctx, {
      chats,
      audit,
      notify,
      usage,
      claude,
      runEnv,
      permissionMode,
      wrapStore: (local) => hubAppStore(local, hubEarly.client),
      onChange: () => hubLate?.owner.changed()
    })
    const { replyOptions } = wireReplyOptions(ctx, {
      chats,
      settings,
      claude,
      runEnv,
      usage,
      push,
      chatService: () => chatService
    })
    const { chatTitles } = wireChatTitles(ctx, { chats, settings, claude, runEnv, usage, push })
    const { catchUps } = wireCatchUp(ctx, { chats, claude, runEnv, usage })
    const { rewrites } = wireRewrite(ctx, { chats, agents, claude, runEnv, usage })
    const { tours } = wireTour(ctx, { chats, feed, gitChanges, vault, claude, runEnv, usage })
    const { gitStaging, commitMessages } = wireCommit(ctx, { chats, feed, git, gitChanges, vault, claude, runEnv, usage })
    const { ratingStore, ratingService } = wireRatings(ctx, { chats })
    const twinWired = await wireTwin(ctx, {
      chats,
      ratings: ratingStore,
      claude,
      runEnv,
      usage,
      notify,
      timeZone: () => caps.capsTimeZone()
    })
    const { twin, chatTwin, reporter: twinReporter } = twinWired
    twinBoard = twinWired.twinBoard
    const { wrapped } = wireWrapped(ctx, { usage, ratingStore, nightShiftStore })
    const { whiteboard } = wireWhiteboard(ctx, { chats })
    const { coachStore, coachChanged, coachActions, agentCoach } = wireCoach(ctx, {
      agents,
      chats,
      memoryStore,
      claude,
      runEnv,
      usage,
      ratings: ratingStore,
      chatService: () => chatService
    })
    const { autoskill } = wireAutoskill(ctx, {
      chats,
      settings,
      claude,
      runEnv,
      usage,
      // Late: extensions is built further down; only a sweep asks, minutes after start.
      skillNames: async () => (await extensions.userSkills()).map((s) => s.name)
    })
    // Built further down, with the queue; a peer's call finds none until its records are read back.
    let teleport: TeleportService | undefined
    let teleportOwner: TeleportOwner | undefined
    // Before the asks service: it takes the owner side's hooks from here. The asks reach it back through a getter.
    const wiredPeers = await wirePeers(ctx, {
      // The hub's routes answer through the owner, built once the handlers exist; a call before that is a 500.
      hub: {
        owner: {
          info: (p) => hubOwnerOf().info(p),
          call: (b) => hubOwnerOf().call(b),
          agent: (p, b) => hubOwnerOf().agent(p, b),
          tasks: (p) => hubOwnerOf().tasks(p),
          report: (p, r) => hubOwnerOf().report(p, r),
          ack: (p, ids) => hubOwnerOf().ack(p, ids),
          changes: (since, wait, signal, label) => hubOwnerOf().changes(since, wait, signal, label),
          assignees: (p) => hubOwnerOf().assignees(p)
        },
        files,
        routines: {
          call: (p, b) => hubOwnerOf() && hubLate!.routines.call(p, b),
          jobs: (p) => hubOwnerOf() && hubLate!.routines.jobs(p),
          take: (p, rid, id) => hubOwnerOf() && hubLate!.routines.take(p, rid, id),
          report: (p, rep) => hubOwnerOf() && hubLate!.routines.report(p, rep)
        },
        workflows: {
          call: (p, b) => hubOwnerOf() && hubLate!.workflows.call(p, b),
          jobs: (p) => hubOwnerOf() && hubLate!.workflows.jobs(p),
          take: (p, runId, slotId) => hubOwnerOf() && hubLate!.workflows.take(p, runId, slotId),
          report: (p, rep) => hubOwnerOf() && hubLate!.workflows.report(p, rep)
        },
        miniapps: { call: (p, b) => hubOwnerOf() && hubLate!.miniapps.call(p, b) },
        nightshift: { call: (p, b) => hubOwnerOf() && hubLate!.nightshift.call(p, b) }
      },
      vault,
      agents,
      audit,
      isolation,
      engineOf,
      permissionMode,
      asks: () => asks,
      teleport: () => (teleport?.ready ? (teleportOwner ?? null) : null)
    })
    peers = wiredPeers.peers
    hubEarly.bindPeers(wiredPeers.peers)
    const { asks, askIpc, askRosterOf, peerReplies } = await wireAsks(ctx, {
      agents,
      chats,
      push,
      scrubOf,
      chatService: () => chatService,
      side: () => side,
      peerOwner: wiredPeers.peerOwner,
      peers: () => ({ store: wiredPeers.peers, client: wiredPeers.client })
    })
    const { screens } = await wireScreen(ctx)
    const { tabs } = await wireWebTab(ctx, { send: (id, e) => panelHub?.sendTo(id, e) ?? false, secrets: () => vault.secrets() })
    const { inputs } = await wireTerminalInput(ctx)
    const { automationIpc, setAutomations } = await wireAutomationIpc(ctx)
    const { sidebarChanged, sectionsChanged, voiceChanged, approvalsChanged } = wireAppEvents(ctx, { vault })
    const listSections = new ListSections(dataDir, sectionsChanged)
    const disallowedToolsFor = disallowedToolsOf(config.agentsDir)
    // Every run of an ACP-based agent: the run env under the run's own, and a read-only disk for a run that may change nothing.
    const readOnlySandbox = createReadOnlySandbox({
      platform: process.platform,
      path: () => runEnv.env().PATH ?? '',
      place: { home, protect: [dataDir, config.agentsDir], keyDir },
      entry: () => resolveHook('containerEntry'),
      hosts: config.sideHosts
    })
    const acpRun = (o: AcpRunOptions) => startAcp({ ...o, env: { ...runEnv.env(), ...o.env }, readOnlySandbox })
    const { agentRunConfig, agentOwnMcp, extensions, connectors } = wireExtensions(ctx, {
      agents,
      connectorStore,
      vault,
      claude,
      runEnv,
      codexLocate
    })
    const { diagnostics } = wireDiagnostics(ctx, { claude, codexLocate, runEnv, extensions })
    const { account, codexUsage, codexEnvs } = wireAccount(ctx, { runEnv })
    // The second Claude adapter, behind its dev hook: its own chunk, imported only when the hook is on, so neither the
    // packaged build nor a normal server loads the SDK. It is given this service's caps and locate, the run env and the same
    // usage interception `run` below does, so only the spawn differs (see docs/architecture/engines.md).
    const claudeSdk = claudeSdkEngineOn() ? (await import('./core/engines/claudeSdkEngine')).claudeSdkEngine : null
    // On stdout, not stderr: the e2e suites treat anything a server writes to stderr as a failure, and this is a dev hook's
    // own announcement, not a fault.
    if (claudeSdk) out('ZUMIBOT_CLAUDE_SDK=1: Claude turns run through the Agent SDK adapter')
    const chatService = new ChatService({
      twin: chatTwin,
      engineOf,
      codexSkill: (folder, agent, name) => extensions.codexSkill(folder, agent, name),
      // The CLI path asks each binary whether it takes the flag; the SDK path needs no probe, since its option is typed and
      // the SDK's own version pins the Claude Code version that has it.
      dropsTurn: claudeSdk ? async () => true : dropsTurnProbe,
      ...(claudeSdk
        ? {
            claudeEngine: (base) =>
              claudeSdk({
                ...base,
                env: () => runEnv.env(),
                intercept: (e, pass) => {
                  if (e.kind === 'rateLimit') {
                    const u = claudeUsageOf(e)
                    if (u) void account.record(u)
                  } else pass(e)
                }
              })
          }
        : {}),
      ensureFolder: (id) => worktrees.ensureChat(id, { forTurn: true }),
      // ACP agents: the file's launch per attempt, run only as confirmed (launch trust), its command found on the run env's
      // PATH, and the run env under the run's own (the runner strips every ZUMIBOT_* name).
      acp: {
        definitionOf: (agent) => agents.acpOf(agent),
        trust: (agent, launch) => launchTrust.check(agent, acpRecord(launch)),
        locate: async (command) => {
          await runEnv.ready()
          return acpLocate(command, runEnv.env())
        },
        run: acpRun
      },
      // Remote (AG-UI) agents: the file's endpoint per attempt, run only as confirmed (launch trust), with the dev hook read
      // through devEnv (so production never allows a local address), and the thread kept beside the chat.
      agui: {
        definitionOf: (agent) => agents.aguiOf(agent),
        trust: (agent, launch) => launchTrust.check(agent, aguiRecord(launch)),
        allowLocal: aguiAllowLocal(),
        run: (o) => startAgui(o),
        thread: { load: (id) => chats.loadAgui(id), save: (id, t) => chats.saveAgui(id, t) }
      },
      codex: {
        locate: codexLocate,
        run: (o) => runCodex(codexEnvs(codexReadingsOnly(o, codexUsage))),
        definitionOf: (agent) => agents.definitionOf(agent)
      },
      agy: {
        locate: agyLocate,
        run: acpRun,
        definitionOf: (agent) => agents.definitionOf(agent)
      },
      grok: {
        guards: grokHooks,
        locate: grokLocate,
        run: acpRun,
        definitionOf: (agent) => agents.definitionOf(agent)
      },
      local,
      store: chats,
      files,
      snapshots,
      tmp,
      ...(pauseHooks ? { pauseHook: pauseHooks.claude, codexPauseHook: pauseHooks.codex } : {}),
      // Behind the same deny rules: the vault key and vault.json, the audit log, and now connectors.json (only the two RPCs write the switches).
      vaultGuard: mergeInlineJson(
        [vaultGuardSettings(guardPaths), connectorsGuardSettings(join(dataDir, 'connectors.json'))],
        '--settings'
      ),
      // The same paths as Codex hooks; a Codex agent's API keys ride only beside them.
      codexVaultHooks: codexVaultHooks(guardPaths),
      audit,
      isolation,
      readFile,
      // The interactive-shell PATH is resolved with the first locate a chat needs, never at startup.
      locate: async () => {
        const bin = await claude.locate()
        if (bin) await runEnv.ready()
        return bin
      },
      // Usage readings go to the account (the rail's Usage popover), never to the chat.
      run: (o) =>
        runClaude({
          ...o,
          env: { ...runEnv.env(), ...o.env },
          onEvent: (e) => {
            if (e.kind === 'rateLimit') {
              const u = claudeUsageOf(e)
              if (u) void account.record(u)
            } else o.onEvent(e)
          }
        }),
      push,
      onTurnEnd: (e) => {
        // Proof is not a reply the user awaits: skip reads, attempts, notes and chat events as well as reply automation.
        if (e.proof) {
          void proof.turnEnded(e)
          return
        }
        notify.turnEnded(e)
        void reads.turnEnded(e)
        conflictRadar.turnEnded(e.chatId)
        const moved = todos.turnEnded(e)
        hubLate?.worker.turnEnded(e)
        attemptTurnEnded({ store: chats, push }, e)
        // A goal's nudge owns the agent's next turn: the check waits for the goal to end, so one turn gets one message.
        // Autopilot reads the goal this turn left, so it goes after the goal loop has written it.
        void goals
          .turnEnded(e)
          .then(async (owned) => {
            // Before the check starts: a proof waits for its end, and a quick check can end at once.
            await proof.workEnded(e, owned).catch(() => console.error('proof after a turn failed'))
            if (!owned) checks.turnEnded(e)
            return autopilot.turnEnded(e)
          })
          .catch((err) => console.error('autopilot turn end failed:', err instanceof Error ? err.message : 'error'))
        // After the card has moved: the PR step wants it In review.
        void moved
          .then(() => nightShift.turnEnded(e))
          .catch((err) => console.error('night shift turn end failed:', err instanceof Error ? err.message : 'error'))
        // A throw here must not keep the chat event below from firing.
        try {
          remembering.noteTaker.turnEnded(e)
        } catch {
          console.error('remembering turn end failed:', e.chatId)
        }
        fireChatEvent(e.chatId, (meta) => replyEvent(e, meta, false))
      },
      memory: {
        begin: async (agent) => {
          memoryTurns.started(agent)
          const summary = (await agents.list()).find((a) => a.name === agent)
          if (summary?.memory !== 'user' || (await autoMemoryOff())) return null
          await memoryStore.repairIndex(agent)
          return {
            dir: memoryStore.dirOf(agent),
            note: capNote(await memoryStore.count(agent), effectiveLimit(summary.memoryLimit)),
            index: await memoryStore.index(agent)
          }
        },
        tools: (owner) => memoryIpc.createMemoryTurn(owner),
        end: (agent, touched) => {
          memoryTurns.ended(agent)
          if (touched) memoryChanged(agent)
        }
      },
      now: () => Date.now(),
      newId: () => randomUUID(),
      permissionMode,
      disallowedToolsFor,
      questionGate: (chatId, input) => autopilot.questionGate(chatId, input),
      toolGate: (chatId, tool, input) => autopilot.toolGate(chatId, tool, input),
      houseStyle: async () => (await settings.get()).houseStyle,
      thinkingDisplay: thinkingProbe,
      // A handoff's reason is the agent's own text over a bridge: scrubbed with its grants before the card is stored.
      browserTurns: scrubbedHandoffs(proofBrowserTurns, scrubOf),
      desktopTurns: scrubbedHandoffs(desktops.turns, scrubOf),
      // The board's turn hooks: the hub's while it holds the board.
      todos: routedTodos,
      dispatch,
      todoTurns: { create: (owner) => todoIpc.createTodoTurn(owner) },
      vaultTurns: { create: (owner) => vaultIpc.createVaultTurn(owner) },
      vaultApprovals,
      vaultEnv: (agent) => vaultEnvOf(vault.grantedTo(agent)),
      vaultItemName: (id, agent) => vault.itemNameFor(id, agent),
      askTurns: { create: (owner) => askIpc.createAskTurn(owner) },
      askRoster: askRosterOf,
      askEnd: (turn) => asks.endTurn(turn),
      screenTurns: screens.turns,
      tabTurns: tabs.turns,
      screenStopChat: (chatId) => screens.requests.stopChat(chatId),
      ...(inputs ? { inputTurns: inputs.turns, inputStopChat: (chatId: string) => inputs.requests.stopChat(chatId) } : {}),
      automationTurns: { create: (owner, o) => automationIpc.createAutomationTurn(owner, o) },
      processTurns: { create: (owner) => processIpc.createProcessTurn(owner) },
      miniAppTurns: {
        create: (owner) => miniAppIpc.createMiniAppTurn(owner),
        ownedAppIds: (chatId, agent) => miniAppAgentService.ownedAppIds(chatId, agent),
        takeTouch: (turn) => miniAppAgentService.takeTouch(turn)
      },
      recallTurns: { create: (owner) => recallIpc.createRecallTurn(owner), scopeOf: recallScopeOf },
      semanticRecall: new SemanticRecallService(() => liveVoice.getMemoryRuntimeConfig()),
      voiceEffort: () => liveVoice.getSettings().brainEffort,
      mem0Turns: { create: (agent) => createMem0Turn(resolveBrowserRuntime(), liveVoice.getMemoryRuntimeConfig(), agent, mem0Http) },
      onRunCost: (e) => {
        usage.recordRun(e)
        workflowRunner.chatCost(e.chatId, e.cost.totalUsd) // an Agent step's turn: its run shows what it cost
        runner.chatCost(e.chatId, e.cost.totalUsd) // a routine run's turn: its spend cap counts it
        hubLate?.steps.chatCost(e.chatId, e.cost.totalUsd) // a hub workflow step's turn run here: its run on the hub shows it
        // Once stored, the agent's day is judged again: the request that crossed its cap may have been the turn's last.
        void usage.flushed().then(() => spendCaps.settled(e.chatId, e.agent))
      },
      acpCostBaseline: (chatId, agent, sessionId) => usage.acpCostBaseline(chatId, agent, sessionId),
      costBaseline,
      onContext: (chatId, agent, c) => keepWarm.note(chatId, agent, c.used, c.at ?? Date.now()),
      compactWindow: async (agent) => (await agents.list()).find((a) => a.name === agent)?.autoCompactWindow ?? null,
      acknowledge: async ({ chatId, agent, user, lastReply, todos, signal, earlier }) => {
        if (!(await settings.get()).ackLine) return null // Settings: "Quick first line" off
        const message = ackMessage(user)
        if (message === '') return null
        const before = earlier ? ackMessage(earlier) : '' // a steer: what the running reply is already on
        const bin = await claude.locate()
        if (!bin) return null
        await runEnv.ready()
        const description = (await agents.list()).find((a) => a.name === agent)?.description ?? ''
        // No tools and no session: the home folder is only where the call starts.
        return runAck({
          source: chatSource(await chats.get(chatId)),
          bin,
          cwd: home,
          env: runEnv.env(),
          input: { agent, description, message, lastReply, todos, ...(before !== '' ? { earlier: before } : {}) },
          signal,
          onCost: (c, id) => usage.recordModerator(chatId, c, id, Date.now())
        })
      },
      agentRunConfig: (agent) => agentRunConfig(agent),
      agentOwnMcp: (agent) => agentOwnMcp(agent),
      // A website visitor's turn runs on this alone (website-embed.md); a plain chat never asks.
      embedRun: (chatId) => embeds.get().embedRun(chatId),
      connectorRemembers: (id) => connectorStore.remembers(id),
      agentModel: async (agent) => (await agents.list()).find((a) => a.name === agent)?.model ?? null,
      // No built-in: another agent's words are not the user typing into the chat.
      askCommand: async (chatId, text) => askCommands?.forSend(chatId, text, undefined, { builtins: false }),
      onRunWithoutCost: (chatId, sessionId, agent) => usage.refreshSession(chatId, agent, sessionId),
      spend: { live: (e) => spendCaps.liveSpend(e), ended: (attempt) => spendCaps.ended(attempt) },
      turnCost: turnCosts,
      turnTimes,
      onIdle: (id) => {
        // Read before chatIdle settles them: a routine run's turn follows its own limit policy, and a workflow step waits
        // out its limit itself, so the chat's own wait must leave both alone (else two continues go in).
        const owned = new Set([...runner.messagesOf(id), ...workflowRunner.messagesOf(id)])
        // Before the queue moves on: only the tabs of the replies that just ended go.
        tabs.offers.idle(id)
        tasks.idle(id)
        runner.chatIdle(id)
        workflowRunner.chatIdle(id)
        limits.idle(id, owned)
        spendCaps.chatIdle(id)
        // Last: a wake-up queues behind whatever the queue, routines and limit waits just did with the idle chat.
        wakes.idle(id)
        // After everything that may start a new run: the reader skips a chat that is running again.
        void replyOptions.idle(id)
        // Names a chat still on its first-message title; it starts no run, so its place here is free.
        void chatTitles.idle(id)
        // Last of all: the after-shots race the next message instead of holding it back.
        picks.idle(id)
      },
      picks,
      agyJudge: createAgyJudge({
        home,
        check: (chatId, call, signal) =>
          withinCheckTime(signal, async (live) => {
            const bin = await claude.locate()
            if (!bin || live.aborted) return null
            await runEnv.ready()
            if (live.aborted) return null
            // No tools and no session: the home folder is only where the call starts.
            return runAutoCheck({
              source: chatSource(await chats.get(chatId)),
              bin,
              cwd: home,
              env: runEnv.env(),
              call,
              signal: live,
              onCost: (c, id) => usage.recordModerator(chatId, c, id, Date.now())
            })
          })
      }),
      approvalRisk: async (chatId, r) => {
        const meta = await chats.get(chatId)
        return meta ? jev.approvalRisk({ ...r, cwd: meta.cwd }) : null
      },
      // A Room step's "Allow for this step": fire and forget; a failure logs its code only, never the rule or chat text.
      onStepRule: (chatId, rule) =>
        void stepRuleSave
          .get()(chatId, rule)
          .catch((err) =>
            console.error(
              'saving step rule failed',
              typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code : 'error'
            )
          ),
      agentRules: {
        has: (a, k) => approvals.has(a, k),
        cli: (a) => approvals.cliRules(a),
        // Awaited: the user's Allow is stored before the continue message goes out.
        addCli: async (a, rule) => {
          const toolName = folderOfRule(rule) !== null ? 'Read' : 'Bash'
          await approvals.add(a, { key: JSON.stringify(['cli', rule]), toolName, command: null, cli: rule })
          approvalsChanged(a)
        },
        // Memory is already updated; the write and the broadcast must not hold up the reply.
        add: (a, r) =>
          void approvals.add(a, r).then(
            () => approvalsChanged(a),
            (err) => console.error('saving approval failed:', err)
          )
      }
    })
    // After ChatService (it sends a visitor's message and stops its turn) and Usage, before the spend caps and the agents sync.
    const wiredEmbeds = await wireEmbeds(ctx, {
      chats: chatService,
      store: chats,
      usage,
      notify,
      reads,
      settings,
      vault,
      agents,
      onPush,
      push,
      fileHook: resolveFileHook
    })
    embeds.set(wiredEmbeds)
    const { council, groupService } = wireRooms({
      agents,
      chats,
      chatService,
      files,
      picks,
      engineOf,
      claude,
      runEnv,
      worktrees,
      usage,
      jev,
      notify,
      reads,
      push,
      fireChatEvent,
      disallowedToolsFor,
      workflowRunner: () => workflowRunner
    })
    const { side } = wireSide(ctx, {
      agents,
      chats,
      settings,
      chatService,
      groupService,
      files,
      tmp,
      desktops,
      inputs,
      audit,
      isolation,
      usage,
      costBaseline,
      claude,
      runEnv,
      codexLocate,
      codexEnvs,
      codexUsage,
      agyLocate,
      grokLocate,
      acpRun,
      grokSideGuard: grokHooks?.side ?? null,
      acpLaunchTrust: (agent, launch) => launchTrust.check(agent, acpRecord(launch)),
      vaultEnv: (agent) => vaultEnvOf(vault.grantedTo(agent)),
      thinkingProbe,
      worktrees,
      engineOf,
      agentRunConfig,
      memoryNote,
      memorySideSystem,
      askRosterOf,
      scrubOf,
      disallowedToolsFor,
      permissionMode
    })
    const { keepWarm, summaries } = wireKeepWarm(ctx, {
      agents,
      chats,
      settings,
      chatService,
      side,
      push,
      claude,
      runEnv,
      worktrees,
      usage
    })
    const queue = wireTaskQueue({
      chats,
      chatService,
      groupService,
      files,
      push,
      limits: () => limits,
      runner: () => runner,
      workflowRunner: () => workflowRunner,
      spendCaps: () => spendCaps,
      guestCapped,
      guestRefusal
    })
    tasks = queue.tasks
    const moving = wireTeleport(ctx, {
      chats,
      tasks,
      agents,
      files,
      git,
      worktrees,
      processes,
      terminals,
      extensions,
      vault,
      peers: wiredPeers.peers,
      client: wiredPeers.client,
      audit,
      isolation,
      runEnv,
      locate: { claude: claude.locate, codex: codexLocate, agy: agyLocate, grok: grokLocate },
      account: () => account.account(),
      permissionMode,
      push,
      sideAtRest: (id) => side.atRest(id),
      reload: (id) => {
        side.reload(id)
        dispatch.reload(id)
      }
    })
    teleport = moving.teleport
    teleportOwner = moving.teleportOwner
    const { ghLocator, pullRequests, prWatcher } = await wirePullRequests({ chats, git, todos, tasks, push, nightShift: () => nightShift })
    const waits = wireLimitsAndLater({ agents, chats, chatService, extensions, tasks, push })
    limits = waits.limits
    const { commands, laterSends } = waits
    askCommands = commands
    const routines = wireRoutineRunner(ctx, {
      agents,
      chats,
      chatService,
      routineStore,
      tasks,
      commands,
      jev,
      notify,
      placeRoom,
      routinesChanged,
      side,
      spendCaps: () => spendCaps,
      remembered: () => remembering.runnerDep,
      hubRoutinesOn: () => hubEarly.client.routinesOn(),
      peerOf: (r) => routinePeer(r),
      peerWaiting: () => hubLate?.owner.changed()
    })
    runner = routines.runner
    const { capEngineCheck, scheduler } = routines
    // The editing services and the workflow scheduler are built further down; a watch call only comes once the server listens.
    watches = wireWatches({
      chats,
      routineStore,
      workflowStore,
      settings,
      isolation,
      engineOf,
      scheduler,
      routinesChanged,
      workflowsChanged,
      problems: async (w) => (await workflowRunner.problems(w)).map((x) => x.text),
      removeRoutine: (id) => routineEdit.remove(id),
      removeWorkflow: (id) => workflowEdit.remove(id),
      rearmWorkflows: () => workflowScheduler.rearm(),
      replaced: (list, from, to) => listSections.replaced(list, from, to)
    })
    const workflows = wireWorkflowRunner(ctx, {
      agents,
      chats,
      chatService,
      sidebar,
      workflowStore,
      workflowMessages,
      tasks,
      commands,
      processes,
      browsers,
      vault,
      jev,
      notify,
      usage,
      claude,
      runEnv,
      push,
      placeRoom,
      inboxChanged,
      workflowsChanged,
      capEngineCheck,
      spendCaps: () => spendCaps,
      peerOf: (agent) => peerAssignee(agent)?.label ?? null,
      peerWaiting: () => hubLate?.owner.changed(),
      peerAgents: () => (hubLate ? hubLate.offered() : Promise.resolve([]))
    })
    workflowRunner = workflows.workflowRunner
    const { bare, isDir, mailAccount } = workflows
    const caps = wireSpendCaps(ctx, {
      agents,
      chats,
      settings,
      capStore,
      chatService,
      tasks,
      usage,
      routineStore,
      runner,
      workflowStore,
      workflowRunner,
      notify,
      nightShift: () => nightShift,
      autopilot: () => autopilot,
      embeds: wiredEmbeds.service
    })
    spendCaps = caps.spendCaps
    const { capsTimeZone } = caps
    setTimeZone(capsTimeZone)
    const shift = wireNightShift(ctx, {
      agents,
      chats,
      chatService,
      todos,
      tasks,
      spendCaps,
      nightShiftStore,
      notify,
      pullRequests,
      prWatcher,
      vault,
      capsTimeZone,
      inboxChanged,
      setInShift,
      boardWork: () => boardWork,
      handlers: () => handlers,
      autopilot,
      paused: () => hubEarly.client.boardOn(),
      alsoChanged: () => hubLate?.owner.changed()
    })
    nightShift = shift.nightShift
    setQuietSources({
      cardQuestions: async () => cardQuestionChats((await todos.list(null)).items),
      // Still new in the Inbox: a report the user already opened or archived is not news.
      reports: async (since) => {
        const { seenAt } = await workflowMessages.list()
        return shift.nightShift.reportsFiledSince(since).filter((r) => isNewReportEntry(r, seenAt))
      },
      shiftChats: async (since) => shift.nightShift.chatsOfShiftsFiledSince(since),
      shiftReport: shift.shiftReport
    })
    // After Night Shift: the card names its reports. Reads every store only when the user comes back.
    const { welcome } = await wireWelcome(ctx, {
      chats,
      settings,
      usage,
      notify,
      routineStore,
      workflowStore,
      todos,
      nightShift: shift.nightShift
    })
    // Before the server listens: recovery runs after listen (and after usage.start()), so until it is done a webhook,
    // Run, Approve, Retry or Stop waits rather than racing the runs it recovers. recover() and stop() open the gate.
    workflowRunner.holdUntilRecovered()
    const { workflowScheduler } = wireWorkflowTriggers(ctx, {
      chats,
      workflowStore,
      workflowRunner,
      mailAccount,
      eventDispatcher,
      setWatchers,
      hubWorkflowsOn: () => hubEarly.client.workflowsOn()
    })
    const { hooks } = wireHooks({ routineStore, runner, workflowStore, workflowRunner })
    const { routineHistory, workflowHistory, renameAgent, sync } = wireAgents(ctx, {
      agents,
      chats,
      miniAppStore,
      approvals,
      launchTrust,
      connectorStore,
      vault,
      recordings,
      recordingFollows,
      channelStore,
      peers: wiredPeers.peers,
      memoryTurns,
      side,
      groupService,
      council,
      chatService,
      dispatch,
      browsers,
      desktops,
      processes,
      usage,
      spendCaps,
      feed,
      settings,
      coachStore,
      coachChanged,
      agentCoach,
      ratingStore,
      turnTimes,
      twin,
      sidebar,
      sidebarChanged,
      routineStore,
      routinesChanged,
      workflowStore,
      workflowsChanged,
      invites: { agentGone: invitesAgentGone, agents: inviteAgents },
      embeds: wiredEmbeds.agentHooks
    })

    try {
      await chats.recoverInterrupted()
    } catch (err) {
      console.error('recovering interrupted chats failed:', err)
    }
    try {
      await files.clearStaged() // staged files never survive a restart
    } catch (err) {
      console.error('clearing staged attachments failed:', err)
    }
    // Each step alone: one failing (a corrupt file, say) must not keep the server down. Messages only, never contents.
    const step = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
      try {
        await fn()
      } catch (err) {
        console.error(`${what} failed:`, err instanceof Error ? err.message : err)
      }
    }
    const { routineEdit, workflowEdit, automations } = wireEditing(ctx, {
      agents,
      chats,
      settings,
      vault,
      extensions,
      recordings,
      routineStore,
      workflowStore,
      workflowRunner,
      scheduler,
      workflowScheduler,
      routinesChanged,
      workflowsChanged,
      routineHistory,
      workflowHistory,
      capEngineCheck,
      stepRuleSave,
      setAutomations
    })
    // Loaded before the hub serves (remembering.json); started after listen alongside Night Shift and quiet-hours.
    remembering = await wireRemembering(ctx, {
      chats,
      approvals,
      routineStore,
      routineEdit,
      watches,
      runner,
      quietStore,
      timeZone: capsTimeZone,
      usage,
      claude,
      runEnv,
      engineOf,
      isolationOf: (agent) => isolation.levelOf(agent),
      nightShiftStore,
      nightShift
    })
    const { update } = wireUpdate(ctx, {
      busy: () => chatService.runningCount() + side.runningCount(),
      restart: io.restart
    })
    const { restore, backupRoutes } = wireBackup(ctx, {
      busy: () => chatService.runningCount() + side.runningCount(),
      relaunch: io.relaunch
    })
    const { channels } = wireChannels(ctx, {
      agents,
      chats,
      settings,
      reminders,
      channelStore,
      channelTokens,
      tasks,
      chatService,
      todos,
      files,
      snapshots,
      vault,
      voiceStore,
      transcriber,
      cleaner,
      claude,
      runEnv,
      usage,
      commands,
      isDir,
      push,
      handlers: () => handlers,
      setChannelPush,
      setNotifyTargets
    })
    const { packs } = wirePacks(ctx, { agents, chats, vault, routineStore, workflowStore, routineEdit, workflowEdit })
    const { miniAppBridge: localMiniAppBridge, miniAppRefresh: localMiniAppRefresh } = wireMiniApps(ctx, {
      miniAppStore,
      miniAppAgentService,
      chats,
      tasks,
      workflowStore,
      workflowRunner,
      routineStore,
      routineEdit,
      routineRunner: runner,
      defaultTimeZone: async () => (await settings.timeZone()) ?? 'UTC',
      miniAppsChanged,
      sideAsk: (chatId, prompt, o) => side.ephemeralAsk(chatId, prompt, o),
      audit,
      isolation,
      engineOf,
      permissionMode,
      scrubOf
    })
    // The bridge and refresh schedule of an app on the hub: what needs its chat runs where the chat is.
    const miniAppBridge = hubAppBridge(localMiniAppBridge, {
      client: hubEarly.client,
      store: miniAppStore,
      chats,
      relay: () => (hubLate ? (peer, method, arg) => hubLate!.miniapps.relay(peer, method, arg) : null)
    })
    const miniAppRefresh = localMiniAppRefresh
      ? hubAppRefresh(localMiniAppRefresh, { client: hubEarly.client, store: miniAppStore, chats, engineOf })
      : undefined
    if (miniAppRefresh) miniAppAgentService.attachRefresh(miniAppRefresh)
    const restoreDeps: RestoreDeps = {
      chat: (id) => chats.get(id),
      items: (id) => chats.loadItems(id),
      snapshots,
      home,
      ...(process.env['CLAUDE_CONFIG_DIR'] ? { claudeDir: process.env['CLAUDE_CONFIG_DIR'] } : {}),
      readFile,
      trash: (p) => trashPath(p, home, () => new Date()),
      claim: (id) => {
        const r = chatService.claim(id)
        return { release: () => chatService.release(id, r) }
      },
      record: async (id, notice) => {
        const next = await chats.appendItem(id, notice)
        push({ chatId: id, kind: 'items', items: next, clearStreaming: false })
      },
      // The code only: the path is the user's, and an error message can carry it.
      log: (msg, err) => console.error(`${msg}: ${(err as NodeJS.ErrnoException | undefined)?.code ?? 'error'}`)
    }
    const webPick = wireWebPick(ctx, { chats, picks, secrets: () => vault.secrets() })
    const handlers = createHandlers({
      webPick: { store: webPick.store, origin: () => config.origin },
      embeds: wiredEmbeds.admin,
      human: wiredEmbeds.human,
      embedQueue: wiredEmbeds.service,
      picks,
      side,
      turnCosts,
      turnTimes,
      spendCaps,
      nightShift,
      boardWork: (w) => (boardWork = w),
      peerAgent: async (a) => (hubLate ? hubLate.peerAgent(a) : null),
      hubAssignees: async () => (hubLate ? hubLate.assignees() : []),
      agents,
      browsers,
      desktops,
      chats,
      settings,
      sidebar,
      listSections,
      sidebarChanged,
      suggestedRepliesChanged: (on) => ctx.broadcast({ event: 'app:suggestedReplies', payload: { on } }),
      uiPrefsChanged: (payload) => ctx.broadcast({ event: 'app:uiPrefs', payload }),
      chatTitles,
      approvals,
      approvalsChanged,
      launchTrust,
      // agents:save checks a remote agent's endpoint as a run would, under the same dev hook.
      aguiEndpoint: { allowLocal: aguiAllowLocal() },
      // Agent Studio's Test: the run's own reads (file, launch trust, PATH, run env, granted keys), so it tests what a run would start.
      acpTest: createAcpTest({
        definitionOf: (agent) => agents.acpOf(agent),
        trust: (agent, launch) => launchTrust.check(agent, acpRecord(launch)),
        locate: async (command) => {
          await runEnv.ready()
          return acpLocate(command, runEnv.env())
        },
        env: async () => {
          await runEnv.ready()
          return runEnv.env()
        },
        vaultEnv: (agent) => vaultEnvOf(vault.grantedTo(agent)),
        caps: () => engineCaps('acp')
      }),
      // Agent Studio's Test of a remote agent: the run's own file read and launch trust, then a connection that sends nothing.
      aguiTest: createAguiTest({
        definitionOf: (agent) => agents.aguiOf(agent),
        trust: (agent, launch) => launchTrust.check(agent, aguiRecord(launch)),
        allowLocal: aguiAllowLocal(),
        keyNames: (agent) => Object.keys(vaultEnvOf(vault.grantedTo(agent)).env),
        caps: () => engineCaps('ag-ui')
      }),
      memory: { store: memoryStore, turns: memoryTurns, autoMemoryOff },
      memoryChanged,
      todos,
      proof,
      dispatch,
      processes,
      checks,
      goals,
      terminals,
      search,
      routineStore,
      runner,
      scheduler,
      hookUrl: (id) => `${config.origin}/hooks/${encodeURIComponent(id)}`,
      routinesChanged,
      routineEditing: routineEdit,
      routineHistory,
      workflowHistory,
      workflowStore,
      workflowRunner,
      workflowScheduler,
      workflowsChanged,
      workflowEditing: workflowEdit,
      inbox: workflowMessages,
      inboxChanged,
      recordings,
      recordingsChanged,
      coach: {
        list: () => coachActions.list(),
        apply: (...a) => coachActions.apply(...a),
        applyMany: (items) => coachActions.applyMany(items),
        dismiss: (id) => coachActions.dismiss(id),
        dismissMany: (ids) => coachActions.dismissMany(ids),
        undo: (id) => coachActions.undo(id),
        renameAgent: (from, to) => coachStore.renameAgent(from, to),
        reviewWeek: () => agentCoach.reviewDownThisWeek(),
        weekDownCount: () => agentCoach.weekDownCount()
      },
      coachChanged,
      autoskill: {
        list: () => autoskill.list(),
        accept: (id) => autoskill.accept(id),
        dismiss: (id) => autoskill.dismiss(id)
      },
      ratings: {
        list: (c) => ratingService.list(c),
        set: (...a) => ratingService.set(...a),
        renameAgent: (f, t) => ratingStore.renameAgent(f, t)
      },
      twin,
      whiteboard,
      reminders,
      remembering: remembering.admin,
      autopilot,
      shares,
      invites,
      inviteOrigin: () => config.origin,
      chatService,
      groupService,
      councilService: council,
      tasks,
      summaries,
      commands,
      push,
      reads,
      catchUps,
      welcome,
      rewrites,
      limits,
      later: laterSends,
      chatRemoved: (id) => {
        // First, in its own try: a guest's socket must close even if a later step throws. Caught inside too; the log names the chat only.
        try {
          invitesChatRemoved(id)
        } catch {
          console.error('revoking invites of a deleted chat failed:', id)
        }
        notify.chatRemoved(id)
        // A deleted chat's links go with it. Caught: the log names the chat only.
        shares.revokeChat(id).catch(() => console.error('revoking share links of a deleted chat failed:', id))
        remembering.forgetChat(id).catch(() => console.error('forgetting remembered state of a deleted chat failed:', id))
        whiteboard.remove(id).catch(() => console.error('removing whiteboard of a deleted chat failed:', id))
      },
      attachments: files,
      snapshots,
      restoreFile: (chatId, path, fromId, toId) => restoreFile(restoreDeps, chatId, path, fromId, toId),
      previewRevert: (chatId, fromItemId) => previewRevert(restoreDeps, chatId, fromItemId),
      revertFiles: (chatId, fromItemId, paths) => revertFiles(restoreDeps, chatId, fromItemId, paths),
      browserShots,
      tmp,
      feed,
      claude: { status: claude.locate, setPath: claude.setPath },
      codexInfo,
      agyInfo,
      ollamaInfo,
      grokInfo,
      liveVoice,
      account: async () => withAgyUsage(withCodexUsage(await account.account(), codexUsage.latest()), await agyUsage.get()),
      claudeProfiles: () => listClaudeProfiles(home, claudeDir),
      switchClaudeProfile: async (id) => {
        const nextDir = await saveClaudeProfile(dataDir, home, id)
        if (nextDir) process.env['CLAUDE_CONFIG_DIR'] = nextDir
        else delete process.env['CLAUDE_CONFIG_DIR']
        if (!io.relaunch) return { restarted: false }
        setTimeout(() => io.relaunch?.(), 150).unref?.()
        return { restarted: true }
      },
      // A card comment's addressees and the line for each, from one Haiku call made before the comment is stored.
      routeComment: async (input) => {
        const bin = await claude.locate()
        if (!bin) return null
        await runEnv.ready()
        let spent: { cost: RunCost; id: string | null; at: number } | null = null
        // No tools and no session: the home folder is only where the call starts.
        const asks = await runRoute({
          source: 'open', // Board comments contain no chat transcript.
          bin,
          cwd: home,
          env: runEnv.env(),
          input,
          signal: new AbortController().signal,
          onCost: (cost, id) => {
            spent = { cost, id, at: Date.now() }
          }
        })
        if (asks === null) return null
        return {
          asks,
          // Usage counts by chat; the call ran before there was one, so it is put on the first chat the comment asks.
          record: (chatId) => {
            if (spent) usage.recordModerator(chatId, spent.cost, spent.id, spent.at)
          }
        }
      },
      usage,
      wrapped,
      worktrees,
      gitChanges,
      gitStaging,
      commitMessages,
      tours,
      conflictRadar,
      github: { state: () => ghLocator.state(), prs: pullRequests, watcher: prWatcher },
      builtInCwd: (n) => (n === ZUMI_BOT_NAME ? config.agentsDir : null),
      home,
      mode: config.mode,
      testPickFolder: devEnv('ZUMIBOT_TEST_PICK_FOLDER') ?? null,
      local: { store: localStore, check: () => localServer.check() },
      jev: { store: jevStore, check: () => jevClient.check(), suggestAgent: (text, list) => jev.suggestAgent(text, list) },
      voice: { store: voiceStore, check: () => transcriber.check() },
      voiceChanged,
      vault,
      update,
      restore,
      diagnostics,
      vaultApprovals,
      screenRequests: screens.requests,
      tabRequests: tabs.requests,
      ...(inputs ? { inputRequests: inputs.requests } : {}),
      checkMail: (t) => checkMailbox({ connect: connectImap, account: mailAccount }, t),
      extensions,
      connectors,
      audit: auditLog,
      packs,
      miniAppStore,
      miniAppBridge,
      miniAppShare,
      ...(miniAppRefresh ? { miniAppRefresh } : {}),
      miniAppsChanged,
      miniAppDataChanged,
      xray,
      lineage,
      isolation,
      channels: { services: channels, store: channelStore },
      peerReplies,
      teleport: moving.teleport,
      peers: wiredPeers.peers,
      peerAdmin: {
        store: wiredPeers.peers,
        client: wiredPeers.client,
        origin: () => config.origin,
        changed: (view) => hub.broadcast({ event: 'peers:changed', payload: view }),
        hub: {
          store: {
            hub: () => wiredPeers.peers.hub(),
            setHub: async (h) => {
              const ok = await wiredPeers.peers.setHub(h)
              hubLate?.hubMoved()
              // The routines move too: this server's scheduler stops or starts its own, every tab refetches.
              await scheduler.rearm()
              await workflowScheduler.rearm()
              routinesChanged()
              workflowsChanged()
              miniAppsChanged()
              hub.broadcast({ event: 'nightShift:changed', payload: {} })
              inboxChanged()
              return ok
            }
          },
          check: (id) => hubEarly.client.check(id),
          retry: async () => {
            const was = hubEarly.client.status().state
            const now = await hubEarly.client.check()
            // Coming back reloads by itself; one that was fine all along may still have missed a load.
            if (now === 'ok' && was === 'ok') hubLate?.reload()
          },
          status: () => hubEarly.client.status(),
          served: () => hubEarly.client.served()
        },
        inboundRenamed: (from, to) => todos.renamePeerLabel(from, to)
      }
    })
    // The owner side the peer routes answer with, and the worker that pulls cards given to this server's agents.
    hubLate = wireHubLate(ctx, {
      early: hubEarly,
      peers: wiredPeers.peers,
      todos,
      handlers,
      agents: () => agents.list(),
      folderOf: async (agent) => ((await handlers['app:folderStart']!(agent)) as { path: string | null }).path,
      isFolder: async (p) => (await stat(p).catch(() => null))?.isDirectory() === true,
      place: (agent, dir) => {
        if (!boardWork) return Promise.reject(new Error('Not ready'))
        return boardWork.place(agent, dir)
      },
      chats,
      files,
      submit: (chatId, text, staged) => tasks.submit(chatId, text, staged),
      running: (chatId) => chatService.isRunning(chatId),
      stop: (chatId) => chatService.stop(chatId),
      push,
      bootId: wiredPeers.bootId,
      routineStore,
      runner,
      routinesChanged,
      workflowStore,
      workflowRunner,
      workflowsChanged,
      submitStep: (chatId, text, messageId) => tasks.submit(chatId, text, [], undefined, messageId),
      freshFolder: () => newScratchFolder(ctx.home),
      newId: () => randomUUID(),
      miniAppStore: localMiniAppStore,
      appStore: miniAppStore,
      appBridge: localMiniAppBridge,
      nightShift: () => nightShift ?? null,
      inboxChanged,
      miniAppsChanged,
      miniAppDataChanged
    })
    // The state moved (unreachable, back, revoked): Settings › Peers shows it.
    hubEarly.onState(() => {
      void handlers['peers:list']!()
        .then((view) => hub.broadcast({ event: 'peers:changed', payload: view as PeersView }))
        .catch(() => undefined)
    })
    // While the hub holds the board, the board's methods go there; a remote agent's start folder is the hub's suggestion.
    const hubHandlers = hubNightHandlers(
      hubWorkflowHandlers(
        hubRoutineHandlers(hubRoutedHandlers(handlers, { client: hubEarly.client, files }), {
          client: hubEarly.client,
          store: routineStore
        }),
        { client: hubEarly.client, store: workflowStore }
      ),
      { client: hubEarly.client }
    )
    const folderStart = handlers['app:folderStart']!
    hubHandlers['app:folderStart'] = async (name) => {
      if (typeof name === 'string' && name.includes('@') && hubLate) {
        const hit = (await hubLate.assignees()).find((a) => a.name === name)
        if (hit) return { fixed: false, path: hit.folder }
      }
      return folderStart(name)
    }
    // vps: a sign-out elsewhere closes the socket at the next ping. local: the secret never expires.
    const notifyHandlers = createNotifyHandlers({
      store: notifyStore,
      quiet: quietStore,
      presence,
      notify,
      mode: config.mode,
      testOrigin: devEnv('ZUMIBOT_TEST_PUSH_ORIGIN') ?? null,
      now: () => Date.now()
    })
    // The owner-only guard: a website visitor's chat refuses every method but a short list (rpc/embedGuard.ts). Async on purpose: the
    // chat store's own index answers, so there is no second set of embed ids to keep in step with creates, deletes and restores.
    const isEmbed = async (chatId: string): Promise<boolean> => isEmbedChat(await chats.get(chatId))
    const owners = guardEmbedChats(hubHandlers, isEmbed, wiredEmbeds.human)
    hub = createHub(owners, {
      isValid: config.mode === 'vps' ? (k) => auth.checkSessionKey(k) : async () => true,
      connHandlers: guardEmbedConn(
        {
          ...notifyHandlers,
          ...terminalConnHandlers,
          ...createPreviewsHandlers({
            service: previews.service,
            chat: (id) => chats.get(id),
            previewChat: (id) => previews.service.chatOf(id)
          })
        },
        isEmbed
      ),
      onDisconnect: (id) => {
        presence.drop(id)
        terminals.dropConnection(id)
      }
    })
    undo.push('hub', async () => hub.dispose())
    panelHub = webPick.openHub({
      handlers: owners,
      connHandlers: guardEmbedConn(notifyHandlers, isEmbed),
      chat: (id) => chats.get(id),
      lastFolders: async () => (await settings.get()).lastFolderByAgent,
      onDisconnect: (id) => {
        presence.drop(id)
        tabs.dropConnection(id)
      },
      tabs: {
        offer: (chatId, messageId, tab) => tabs.offers.offer(chatId, messageId, tab),
        drop: (chatId, messageId) => tabs.offers.drop(chatId, messageId),
        result: (conn, id, result) => tabs.requests.result(conn, id, result),
        ended: (conn, key, code) => tabs.requests.ended(conn, key, code)
      }
    })
    // One stop sequence for close() and for a start that fails from here on, so both stop the same things in the same order.
    // Run once: unwind's call after close() waits on the same promise instead of stopping everything twice.
    let stopping: Promise<void> | null = null
    const stopRuns = (): Promise<void> =>
      (stopping ??= (async () => {
        hub.drain() // before stopAll, which waits on the kill grace: a send in that window would never be stopped
        guestHub.drain() // the same for a guest's send
        panelHub?.drain() // and for the side panel's
        terminals.endAll('shutdown') // after the hub drains: no open can start a shell this would miss
        await Promise.all([channels.telegram.stop(), channels.slack.stop()]).catch(() => undefined) // no channel message starts a turn while the runs stop
        browserHub.drain()
        desktopHub.drain()
        scheduler.stop() // no new routine run while the chats stop
        workflowScheduler.stop() // nor a workflow run
        stopWatchers() // nor a file change or a new mail starting one
        runner.stop() // nor a usage-limit wait resuming; recover() arms it again at the next start
        limits.stop() // the same for a chat's own wait
        nightShift.stop() // no new card starts while the chats stop; start() recovers an open shift
        autopilot.stop() // planner calls end; recover() hands their runs to the user at the next start
        laterSends.stop() // and for a /later message; recover() arms them again
        reminders.stop() // and for a reminder; recover() arms them again
        quietTimer.stop() // and for the quiet-hours summary; start() checks again
        twinReporter.stop() // and for the twin's report; start() checks again
        remembering.stop() // delivery gate and note-taker timers/calls stop; gate.stop() runs only at shutdown
        // No Wait or limit timer fires and no step result is written from here on; the runs stay as stored for recover().
        workflowRunner.stop()
        bare.stopAll() // after stop(): a call killed before it would be written as a failed visit and reported
        proof.stop() // no new recording; one that ends now says the server restarted
        tasks.shutdown() // before stopAll: the runs it stops must not start queued tasks
        asks.close() // before stopAll too: an ask made while runs end is refused, not started
        wiredPeers.registry.close() // a peer's ask stops and its held poll answers, so the server can close
        replyOptions.close() // its Haiku calls are child processes; none may outlive the server
        catchUps.close() // the same for its catch-up calls
        rewrites.close() // and the composer's rewrites
        tours.close() // and the diff tours
        commitMessages.close() // and the commit messages
        chatTitles.close() // the same for its naming calls
        agentCoach.close() // the same for its check
        autoskill.close() // and Autoskill's sweep
        summaries.stopAll() // a summary call is a child process; it must not outlive the server
        keepWarm.stop() // before side.stopAll: no new ping may start while the running ones stop
        prWatcher.stopAll() // its timers only read GitHub, but none may outlive the server
        stopConflictRadar() // stops debounce and 60 s poll timers before shutdown
        // Abort requestUserAction and process commands alongside stopping CLIs, so neither
        // waits behind a viewer's manual drain or a long-lived browser or desktop tool request.
        // With the runs: a waiting vault card ends interrupted and is saved before the server goes. The extensions page's probes and
        // CLI writes end too, an edit's restore of the old server waited for.
        await Promise.allSettled([
          chatService.stopAll(),
          side.stopAll(),
          closeBrowsers(),
          closeDesktops(),
          vaultApprovals.close(),
          connectors.stop(),
          moving.teleport.stop(), // a move on its way ends where its record says; the next start goes on from there
          extensions.stop(),
          liveVoice.stop()
        ])
        await proof.shutdown() // the clips of the runs that just stopped, while the board can still be written
        await endContainers()
      })())
    undo.push('stopRuns', stopRuns)
    // The old built-in agent's chats, approvals and routines move to Zumi Bot. After the hub exists (the rename
    // broadcasts), before any run can start, and before sync.start(), whose removal pass would drop the old approvals.
    const movedOldBuiltIn: string[] = []
    await step('moving the old built-in agent to Zumi Bot', async () => {
      for (const old of OLD_BUILT_IN_NAMES) {
        const moved = await migrateOldBuiltIn(
          {
            agentsDir: config.agentsDir,
            chats: () => chats.list(),
            approvals: () => approvals.agents(),
            routines: () => routineStore.list(),
            rename: renameAgent,
            trash: (p) => trashPath(p, home, () => new Date())
          },
          old
        )
        if (moved) movedOldBuiltIn.push(old)
      }
    })
    // After the hub exists (recovery broadcasts) and before tasks.resume(): recovery keeps only runs whose message still
    // waits as a task, and resume sends those.
    await step('recovering routine runs', () => runner.recover())
    // A chat the usage limit stopped before the restart still continues at its reset (or now, when that passed). A
    // paused chat's wait sends nothing: it is dropped when it comes due.
    await step('recovering usage limit waits', () => limits.recover())
    // Chats on their way to or from another server when the last run ended: locked until this says otherwise.
    await step('recovering moved chats', () => moving.teleport.recover())
    // A /later whose time passed while the server was off goes now.
    await step('recovering /later messages', () => laterSends.recover())
    // Folders of chats deleted while the server was off (or of a copied-in data dir). Only the count is logged.
    await step('sweeping chat temp folders', async () => {
      const removed = await tmp.sweep((await chats.list()).map((c) => c.id))
      if (removed > 0) out(`swept ${removed} chat temp folder${removed === 1 ? '' : 's'}`)
    })

    const gate = createGate({
      config,
      auth,
      limiter: createLimiter({ now: Date.now }),
      hub: () => hub,
      browserHub: () => browserHub,
      desktopHub: () => desktopHub,
      sessionEnded: (k) => {
        notify.sessionEnded(k)
        previews.service.sessionEnded(k)
      },
      log: (line) => console.error(line),
      loginDir: loginDir()
    })
    const server = createAppServer({
      previews,
      gate,
      hub,
      browserHub,
      desktopHub,
      browserFiles: browsers.files,
      attachments: files,
      snapshots,
      pickShots: picks,
      webDir: config.webDir,
      hooks,
      peer: wiredPeers.peerHandler,
      hubCardFile: (id) => hubLate?.cardFile(id) ?? null,
      webPick: webPick.handler,
      panel: {
        access: webPick.access,
        hub: () => panelHub!,
        webDir: config.webDir,
        originOk: (req) => gate.originOk(req, { upgrade: true }),
        limiter: createLimiter({ now: Date.now }),
        secure: () => isSecureOrigin(config.origin)
      },
      // Both modes: Local answers 404 itself, so a visitor's request never reaches the sign-in gate's page.
      embed: wiredEmbeds.handler,
      sessionKey: gate.sessionKey,
      voice: {
        // A Local agent's chat is private from its first message on, and this may be the words of that message.
        chat: async (id) => {
          const meta = await chats.get(id)
          return meta && chatEngine(meta, await agents.list()) === 'local' ? { private: true } : meta
        },
        on: async () => (await voiceStore.status()).on,
        transcriber,
        limiter: createVoiceLimiter(),
        clean: () => voiceStore.clean(),
        cleaner
      },
      // Its own limiter: a long reply being read must not block dictation, and plays are billed per character.
      speech: {
        chat: (id) => chats.get(id),
        settings: () => voiceStore.speech(),
        speaker,
        limiter: createVoiceLimiter({ concurrent: 2, perMinute: 20 })
      },
      exports: exportSource,
      shares: { page: (token) => shareStore.page(token) },
      miniAppShares: {
        doc: (token) => miniAppShareStore.doc(token),
        title: (token) => miniAppShareStore.find(token)?.title ?? null,
        known: (token) => miniAppShareStore.find(token) !== null,
        data: (token) => miniAppShare.shareData(token)
      },
      // The guest cookie and socket: their own routes before the gate. Origin in upgrade mode (a GET with no Origin must not pass).
      guests: {
        invite: (token) => inviteStore.byToken(token),
        hub: guestHub,
        webDir: config.webDir,
        originOk: (req) => gate.originOk(req, { upgrade: true }),
        limiter: createLimiter({ now: Date.now }),
        secure: isSecureOrigin(config.origin)
      },
      audit: { each: (f) => auditLog.each(f) },
      packs,
      backup: backupRoutes,
      screen: screens.requests,
      media: {
        rootsOf: async (id) => {
          const meta = await chats.get(id)
          return meta ? replyRoots(meta, home) : null
        },
        home: home
      },
      proofs: { file: (todoId, proofId, name) => proofStore.file(todoId, proofId, name) }
    })
    undo.push('server', async () => {
      hub.drain()
      guestHub.drain()
      panelHub?.drain()
      browserHub.drain()
      desktopHub.drain()
      if (server.listening) server.close()
      hub.closeAll(GOING_AWAY)
      guestHub.closeAll(GOING_AWAY)
      panelHub?.closeAll(GOING_AWAY)
      browserHub.closeAll(GOING_AWAY)
      desktopHub.closeAll(GOING_AWAY)
      server.closeAllConnections()
    })

    // Read once before the sync's removal pass: remembered() answers from the last read.
    await step('reading Agent Coach suggestions', () => coachStore.read())
    await sync.start()
    agentCoach.start()
    // Before the lock goes: a later startup failure must not leave the first-sweep timer to spawn a Haiku call.
    undo.push('agentCoach', async () => agentCoach.close())
    autoskill.start()
    undo.push('autoskill', async () => autoskill.close())
    try {
      // An agent file changed on disk: its cached loadouts go too (their key holds the file's text, this only frees them sooner).
      const unwatch = agents.watch(() => {
        extensions.forget()
        void sync.changed()
      })
      undo.push('agentsWatch', async () => unwatch())
    } catch (err) {
      console.error('watching the agents folder failed:', err)
    }
    // A skill, command or plugin added outside the app (a copied folder, `claude plugin install`) reaches the `/` menu without
    // a restart. extensions.stop() ends the watch.
    void extensions
      .watchConfig()
      .catch((err: unknown) => console.error('watching the Claude Code config failed:', err instanceof Error ? err.message : err))

    try {
      const stopMemory = memoryStore.watch(memoryChanged)
      undo.push('memoryWatch', async () => stopMemory())
    } catch (err) {
      console.error('watching the memory folder failed:', err instanceof Error ? err.message : err)
    }

    // Processes are not replies: deploy and sync read `busy` as running replies, and a dev server may run for hours.
    undo.push(
      'control',
      await serveControl(controlPath(dataDir), {
        busy: () => chatService.runningCount() + side.runningCount(),
        processes: () => processes.runningCount(),
        terminals: () => terminals.runningCount(),
        awake: () => nightShift.awake()
      })
    )

    await step('starting the updater', () => update.start())

    // 127.0.0.1 only and not configurable: the proxy (or the desktop) is the one way in.
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const port = (server.address() as AddressInfo).port
    // Reads every chat file, so not before listening; it reads through the store's queue, and stops before the lock goes.
    search.start()
    undo.push('search', () => search.stop())
    // The first-start switch-over (keeps what agents had on); a run waits for it at most 10 s (`ready`), then nothing is denied (`offFor` is empty), as before connectors.
    // A failed write is logged by class only. stopRuns stops and awaits it before the lock goes.
    // Then the names of the catalog servers the home folder holds, once the switch-over settles either way.
    void startConnectors(connectors, (code) => console.error('connectors switch-over failed:', code))
    if (config.mode === 'local') config.origin = `http://127.0.0.1:${port}`
    let closing: Promise<void> | null = null
    const close = (): Promise<void> =>
      (closing ??= (async () => {
        server.close() // no new connections; the open ones are cut below
        await stopRuns()
        hub.closeAll(GOING_AWAY)
        guestHub.closeAll(GOING_AWAY)
        panelHub?.closeAll(GOING_AWAY)
        browserHub.closeAll(GOING_AWAY)
        desktopHub.closeAll(GOING_AWAY)
        server.closeAllConnections()
        await unwind()
        if (browserCleanupFailed) throw new Error('Browser cleanup could not be confirmed; data lock retained')
        if (desktopCleanupFailed) throw new Error('Desktop cleanup could not be confirmed; data lock retained')
      })())

    // Before tasks.resume(): a resumed turn's cost must not append before load() has seen the file's tail.
    await step('starting usage', () => usage.start())
    // The usage records load only in start(), so the old built-in agent's costs move after its other data.
    for (const old of movedOldBuiltIn) {
      await step("moving the old built-in agent's usage", () => usage.renameAgent(old, ZUMI_BOT_NAME))
    }
    // Its estimate runs in the background and saves into the data dir: done before the lock (first in undo) is released.
    undo.push('usage', () => usage.stop())
    // Before tasks.resume(): a proof that was still queued must not be sent.
    await step('recovering proofs', () => proof.start())
    // Workflow runs as routine runs above (after recoverInterrupted, before tasks.resume(): an Agent step whose message
    // still waits is followed again, and resume sends it), but after usage.start(): the LLM and Condition calls it asks
    // again record their cost, which must not append before load() has seen the file's tail.
    await step('recovering workflow runs', () => workflowRunner.recover())

    try {
      // Last of the steps that can start runs: one failing after it would unwind without stopping them (the routine
      // steps below are caught). Sends that come in meanwhile queue behind the held tasks. After recovery, so no chat
      // still looks running.
      await tasks.resume()
    } catch (err) {
      console.error('resuming queued messages failed:', err)
    }
    // After tasks.resume(): a card whose message still waits is resumed, so no slot looks free that is not. Caught like it.
    await nightShift.start().catch((err) => console.error('starting Night Shift failed:', err))
    // After recovery and resume: a restart's cut reply is told, and a channel message still queued streams back.
    await step('starting channels', async () => {
      await channels.telegram.start()
      await channels.slack.start()
    })
    // First: a reminder on a card removed or finished while the server was off (or before this sweep existed) is closed here,
    // so the recovery below does not fire it.
    await step('closing reminders of gone cards', () => sweepCards.run())
    // A reminder due while the server was off fires now, marked late. After the channel adapters start: recovery notifies,
    // and a notice sent before they exist is lost (firedAt is already written, so it is never retried).
    await step('recovering reminders', () => reminders.recover())
    // After interrupted chats are recovered: a spec writer a restart cut off hands its spec to the user.
    await step('recovering autopilot runs', () => autopilot.recover())
    // After the channels start and caps' zone is set: a summary missed while the server was off goes out now, once.
    await step('starting the quiet-hours summary', () => quietTimer.start())
    // The same for the twin's report.
    await step("starting the twin's report", () => twinReporter.start())
    await step('starting remembered threads', () => remembering.start())
    await step('dropping stale webhook drafts', () => routineStore.dropStaleDrafts(Date.now() - DRAFT_MAX_AGE_MS))
    await step('dropping stale workflow webhook drafts', () => workflowStore.hooks.dropStaleDrafts(Date.now() - DRAFT_MAX_AGE_MS))
    await step('starting the routine scheduler', () => scheduler.start())
    await step('starting the workflow scheduler', () => workflowScheduler.start())
    if ((process.env['ZUMIBOT_VOICE_AUTOSTART'] === '1' || liveVoice.getSettings().autoStart) && config.mode === 'local') {
      void liveVoice.start().catch((err: unknown) => console.error('live voice autostart failed:', err))
    }
    startWatching()

    out(`LISTENING ${port}`)
    return { port, origin: config.origin, close, releaseLock: releaseLock.sync }
  } catch (err) {
    await unwind()
    throw err
  }
}
