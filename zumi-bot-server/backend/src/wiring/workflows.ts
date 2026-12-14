import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { groupKey } from '@zumibot/shared/sidebarLayout'
import type { ChatPush } from '@zumibot/shared/types'
import type { WorkflowEvent } from '@zumibot/shared/workflowEvents'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentStore } from '../core/agents/agentStore'
import type { createBrowserApplication } from '../core/browser/browserApplication'
import { capEngines } from '../core/caps/capEngines'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { ChatService } from '../core/chat/chatService'
import type { CommandResolver } from '../core/chat/commandResolver'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { createJev } from '../core/jev/jev'
import type { NotifyService } from '../core/notify/notifyService'
import type { ProcessService } from '../core/processes/processService'
import type { ChatStore } from '../core/store/chatStore'
import type { SidebarStore } from '../core/store/sidebarStore'
import type { UsageService } from '../core/usage/usageService'
import { scrubBrowserResult } from '../core/vault/scrub'
import type { VaultStore } from '../core/vault/vaultStore'
import { BareCalls } from '../core/workflows/bareCalls'
import type { FileWatchers } from '../core/workflows/fileWatchers'
import type { MailWatchers } from '../core/workflows/mailWatchers'
import { inboxEvent } from '../core/workflows/workflowEventSources'
import { copyRunFiles } from '../core/workflows/workflowFiles'
import { WorkflowMessages } from '../core/workflows/workflowMessages'
import { newScratchFolder } from '../core/chat/scratchFolder'
import { copyRoom, newRoom } from '../core/workflows/workflowRooms'
import { WorkflowRunner } from '../core/workflows/workflowRunner'
import { WorkflowStore } from '../core/workflows/workflowStore'
import { endWatchOnGoal } from '../core/routines/watchService'
import { testWaitScale } from '../devEnv'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface WorkflowStoreNeeds {
  // Fire and forget, and a no-op until the event dispatcher is built (no workflow runs before then).
  fireEvent(e: WorkflowEvent | null): void
}

/** The workflows' definitions and runs, and the Inbox's messages (docs/architecture/workflows.md, inbox.md). */
export function wireWorkflowStores(ctx: Pick<WiringContext, 'dataDir'>, needs: WorkflowStoreNeeds) {
  const workflowStore = new WorkflowStore(ctx.dataDir)
  const workflowMessages = new WorkflowMessages(ctx.dataDir, Date.now, (m) => needs.fireEvent(inboxEvent(m)))
  return { workflowStore, workflowMessages }
}

/**
 * Every tab's workflows list and Inbox, and the folder watches and mail polls each workflow change re-syncs. The watches
 * are built after the runner and switched on only after recovery, so they sit in slots here until then.
 */
export function wireWorkflowEvents(
  ctx: Pick<WiringContext, 'broadcast'>,
  needs: { workflowStore: WorkflowStore; hubWorkflowsOn?: () => boolean }
) {
  const { workflowStore } = needs
  let fileWatchers: FileWatchers | undefined
  let mailWatchers: MailWatchers | undefined
  let watching = false
  const syncWatchers = (): void => {
    if (!watching) return
    void workflowStore.list().then(
      (list) => {
        if (watching) {
          // While the hub has this server's workflows, only its own watches' run here (docs/architecture/hub.md).
          const own = needs.hubWorkflowsOn?.() ? list.filter((w) => w.watch !== undefined) : list
          fileWatchers?.sync(own)
          mailWatchers?.sync(own)
        }
      },
      (err) => console.error('reading workflows failed:', err instanceof Error ? err.message : err)
    )
  }
  // Summaries only: a visit's input and output go to the one tab that asks (workflows:getRun), never to every tab.
  const workflowsChanged = (): void => {
    void workflowStore.snapshot().then(
      (payload) => ctx.broadcast({ event: 'workflows:changed', payload }),
      (err) => console.error('reading workflows failed:', err instanceof Error ? err.message : err)
    )
    syncWatchers()
  }
  const stopWatchers = (): void => {
    watching = false
    fileWatchers?.stop()
    mailWatchers?.stop()
  }
  // An empty payload: message text never rides an event, the tab asks inbox:messages.
  const inboxChanged = (): void => ctx.broadcast({ event: 'inbox:changed', payload: {} })
  return {
    syncWatchers,
    workflowsChanged,
    stopWatchers,
    inboxChanged,
    setWatchers: (file: FileWatchers, mail: MailWatchers) => {
      fileWatchers = file
      mailWatchers = mail
    },
    // After recovery: from here on a workflow change (or this first sync) starts the watches and polls it asks for.
    startWatching: () => {
      watching = true
      syncWatchers()
    }
  }
}

export interface WorkflowRunnerNeeds {
  agents: AgentStore
  chats: ChatStore
  chatService: ChatService
  sidebar: SidebarStore
  workflowStore: WorkflowStore
  workflowMessages: WorkflowMessages
  tasks: TaskQueue
  commands: CommandResolver
  processes: ProcessService
  browsers: Awaited<ReturnType<typeof createBrowserApplication>>
  vault: VaultStore
  jev: ReturnType<typeof createJev>
  notify: NotifyService
  usage: UsageService
  claude: ClaudeLocator
  runEnv: RunEnv
  push: (p: ChatPush) => void
  placeRoom: (chatId: string, sectionId: string) => Promise<void>
  inboxChanged: () => void
  workflowsChanged: () => void
  capEngineCheck: ReturnType<typeof capEngines>
  // Late: built after the runner, and itself asks the runner to check and continue a run's cap.
  spendCaps: () => SpendCaps
  // Hub workflows (docs/architecture/hub.md): the paired server a `name@label` step agent runs on, a wake for its long
  // poll, and the agents paired servers offer (for the checks).
  peerOf?: (agent: string) => string | null
  peerWaiting?: () => void
  peerAgents?: () => Promise<string[]>
}

/** The workflow runner (docs/architecture/workflows.md, workflow-steps.md) and the bare LLM and Condition calls its steps make. */
export function wireWorkflowRunner(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home'>, needs: WorkflowRunnerNeeds) {
  const { config, dataDir } = ctx
  const {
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
    spendCaps
  } = needs
  // LLM and Condition steps: bare calls built like the moderator's, run in the data dir, never in an agent's folder.
  const bare = new BareCalls({
    bin: () => claude.locate(),
    env: async () => {
      await runEnv.ready()
      return runEnv.env()
    },
    cwd: dataDir
  })
  const freshFolder = (): Promise<string> => newScratchFolder(ctx.home)
  const isDir = (p: string): Promise<boolean> =>
    stat(p).then(
      (st) => st.isDirectory(),
      () => false
    )
  // A workflow's mail login, read per check: a login whose switch was turned off or that was deleted is a problem at once.
  const mailAccount = (id: string): { username: string; password: string } | null => vault.workflowLogin(id)
  const workflowRunner = new WorkflowRunner({
    store: workflowStore,
    commands,
    condition: (c, call) => jev.webhookCondition(c, call),
    bare,
    chats,
    tasks,
    stopChat: (id) => chatService.stop(id),
    isRunning: (id) => chatService.isRunning(id),
    pushMeta: (meta) => push({ chatId: meta.id, kind: 'meta', meta }),
    endProcesses: (chatId) => processes.endChat(chatId, 'archive'),
    agents: () => agents.list(),
    zumiBot: ZUMI_BOT_NAME,
    builtInCwd: (n) => (n === ZUMI_BOT_NAME ? config.agentsDir : null),
    freshFolder,
    dirExists: isDir,
    notify: {
      waiting: (o) => notify.workflowWaiting(o),
      cleared: (runId) => notify.workflowWaitingCleared(runId),
      failed: (o) => notify.workflowFailed(o),
      message: (o) => notify.workflowMessage(o)
    },
    messages: workflowMessages,
    inboxChanged,
    recordCost: (workflowId, cost, id) => usage.recordWorkflow(workflowId, cost, id, Date.now()),
    changed: workflowsChanged,
    ...(needs.peerOf ? { peerOf: needs.peerOf } : {}),
    ...(needs.peerWaiting ? { peerWaiting: needs.peerWaiting } : {}),
    ...(needs.peerAgents ? { peerAgents: needs.peerAgents } : {}),
    now: () => Date.now(),
    newId: () => randomUUID(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    waitScale: testWaitScale(),
    // Read per request, so a key whose switch was turned off or that was deleted stops being sent at once.
    // A Browser step replays in the agent's own browser. Its results are scrubbed by the manager; `scrub` is the belt for what the
    // step assembles (file names, the output as a whole).
    browser: {
      run: (owner, command, signal) => browsers.manager.run(owner, command, signal),
      profileOf: async (agent) => (await browsers.resolveTarget({ agent })).id,
      itemName: (id) => vault.get(id)?.name ?? null,
      downloadsSince: (owner, mark) => browsers.files.downloadsSince(owner.profileId, owner.chatId, mark),
      copyDownloads: (runId, files) => copyRunFiles(dataDir, runId, files),
      sleep: (ms, signal) =>
        new Promise<void>((resolve) => {
          if (signal.aborted) return resolve()
          const done = (): void => {
            clearTimeout(timer)
            signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, ms)
          signal.addEventListener('abort', done, { once: true })
        }),
      endTurn: (turnId) => browsers.manager.endTurn(turnId),
      reserve: (agent, key, ms) => browsers.manager.reserve(agent, key, ms),
      dropReservation: (key) => browsers.manager.dropReservation(key),
      handOver: (key, chatId) => browsers.manager.handOver(key, chatId),
      scrub: (text) => {
        const r = scrubBrowserResult({ ok: true, data: text }, vault.secrets())
        return r.ok && typeof r.data === 'string' ? r.data : ''
      }
    },
    vaultKey: (id) => vault.workflowKey(id),
    mailAccount,
    rooms: {
      copy: (t) => {
        const d = {
          store: chats,
          allowed: chatService,
          agents: () => agents.list(),
          zumiBot: ZUMI_BOT_NAME,
          sectionOf: (id: string) => sidebar.sectionOf(groupKey(id)),
          placeRoom,
          freshFolder,
          now: Date.now
        }
        return t.agents ? newRoom(d, { ...t, agents: t.agents }) : copyRoom(d, t)
      }
    },
    capEngines: capEngineCheck,
    // A watch workflow's goal met: switched off, so its follow-up steps run once (watchService.ts). Off needs no rearm.
    visitDone: (workflowId, visit) => {
      void endWatchOnGoal(workflowStore, workflowId, visit, Date.now()).then(
        (off) => {
          if (off) workflowsChanged()
        },
        (err) => console.error('ending a watch failed:', err instanceof Error ? err.message : err)
      )
    },
    caps: {
      context: (workflowId, runId) => spendCaps().context(workflowId, runId),
      held: (run, name) => spendCaps().held(run, name),
      // An agent whose cap was removed, or that was renamed or deleted since, has nothing to raise: the hold still lifts.
      allowMore: async (agent) => {
        await spendCaps()
          .allowMore(agent)
          .catch(() => undefined)
      }
    }
  })
  return { bare, isDir, mailAccount, workflowRunner }
}
