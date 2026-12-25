import { randomUUID } from 'node:crypto'
import { newScratchFolder } from '../core/chat/scratchFolder'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { SectionList } from '@zumibot/shared/sidebarLayout'
import type { AgentStore } from '../core/agents/agentStore'
import { capEngines } from '../core/caps/capEngines'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { SideQuestions } from '../core/btw/sideQuestions'
import type { ChatService } from '../core/chat/chatService'
import type { CommandResolver } from '../core/chat/commandResolver'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { createJev } from '../core/jev/jev'
import type { NotifyService } from '../core/notify/notifyService'
import { RoutineRunner, type RoutineRunnerDeps } from '../core/routines/routineRunner'
import { RoutineStore } from '../core/routines/routineStore'
import { createScheduler } from '../core/routines/scheduler'
import { WatchService } from '../core/routines/watchService'
import type { SettingsStore } from '../core/store/settingsStore'
import type { ChatStore } from '../core/store/chatStore'
import type { Engine } from '@zumibot/shared/engine'
import type { Routine } from '@zumibot/shared/routines'
import type { Workflow } from '@zumibot/shared/workflows'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { IsolationService } from '../core/isolation/isolationService'
import type { WiringContext } from './context'

/** The routines' definitions and runs (docs/architecture/routines.md). */
export function wireRoutineStore(ctx: Pick<WiringContext, 'dataDir'>) {
  return { routineStore: new RoutineStore(ctx.dataDir) }
}

/** Every tab's routines list, sent again whole after each change. */
export function wireRoutineEvents(ctx: Pick<WiringContext, 'broadcast'>, needs: { routineStore: RoutineStore }) {
  const routinesChanged = (): void => {
    void needs.routineStore.snapshot().then(
      (payload) => ctx.broadcast({ event: 'routines:changed', payload }),
      (err) => console.error('reading routines failed:', err instanceof Error ? err.message : err)
    )
  }
  return { routinesChanged }
}

export interface RoutineRunnerNeeds {
  agents: AgentStore
  chats: ChatStore
  chatService: ChatService
  routineStore: RoutineStore
  tasks: TaskQueue
  commands: CommandResolver
  jev: ReturnType<typeof createJev>
  notify: NotifyService
  placeRoom: (chatId: string, sectionId: string) => Promise<void>
  routinesChanged: () => void
  // A quiet routine's check runs as a side run (docs/architecture/routines.md).
  side: Pick<SideQuestions, 'probe'>
  // Late: built after the runner, and itself asks the runner about a routine run's spend.
  spendCaps: () => SpendCaps
  // Hub routines (docs/architecture/hub.md): whether this server's routines live on its hub (then only its own watches
  // are scheduled here), and the label of the paired server a routine of this hub runs on.
  hubRoutinesOn?: () => boolean
  peerOf?: (r: Routine) => string | null
  peerWaiting?: () => void
  // Late: built after the runner, and its delivery gate calls back into runner.postHeld.
  remembered?: () => NonNullable<RoutineRunnerDeps['remembered']>
}

/** The routine runner and its schedule (docs/architecture/routines.md), and the spend-cap engine check routines and workflows share. */
export function wireRoutineRunner(ctx: Pick<WiringContext, 'config' | 'home'>, needs: RoutineRunnerNeeds) {
  const { config, home } = ctx
  const { agents, chats, chatService, routineStore, tasks, commands, jev, notify, placeRoom, routinesChanged, side, spendCaps } = needs
  // Whether a routine's or workflow's spend cap can hold for its agents' engines: at save, and again where a run starts.
  const capEngineCheck = capEngines({ agents: () => agents.list(), chats })
  const runner = new RoutineRunner({
    store: routineStore,
    chats,
    tasks,
    commands,
    agents: () => agents.list(),
    // True for group rooms too: GroupService claims its chat through ChatService.
    isRunning: (id) => chatService.isRunning(id),
    builtInCwd: (n) => (n === ZUMI_BOT_NAME ? config.agentsDir : null),
    freshFolder: () => newScratchFolder(home),
    changed: routinesChanged,
    now: () => Date.now(),
    newId: () => randomUUID(),
    condition: (c, call) => jev.webhookCondition(c, call),
    onFailed: (e) => notify.routineFailed(e),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    placeRoom,
    capGate: (names) => spendCaps().gate(names),
    capEngines: capEngineCheck,
    probe: (chatId, agent, message, o) => side.probe(chatId, agent, message, o),
    ...(needs.remembered
      ? {
          remembered: {
            enabled: () => needs.remembered!().enabled(),
            overBudget: () => needs.remembered!().overBudget(),
            spent: (usd) => needs.remembered!().spent(usd),
            found: (f) => needs.remembered!().found(f)
          }
        }
      : {}),
    returnToClaude: (chatId) => chatService.returnToClaude(chatId),
    ...(needs.peerOf ? { peerOf: needs.peerOf } : {}),
    ...(needs.peerWaiting ? { peerWaiting: needs.peerWaiting } : {})
  })
  // A hub routine's copy is never scheduled here; while the hub has the routines, only this server's own watches are.
  const scheduled = (r: Routine): boolean => !r.fromHub && (r.watch !== undefined || !needs.hubRoutinesOn?.())
  const scheduler = createScheduler({
    store: {
      list: async () => (await routineStore.list()).filter(scheduled),
      update: (id, fn) => routineStore.update(id, fn)
    },
    runner,
    onEnded: (r) => runner.ended(r),
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return { clear: () => clearTimeout(t) }
    },
    onError: (err) => console.error('routine scheduler failed:', err instanceof Error ? err.message : err)
  })
  return { capEngineCheck, runner, scheduler }
}

export interface WatchNeeds {
  chats: ChatStore
  routineStore: RoutineStore
  workflowStore: WorkflowStore
  settings: Pick<SettingsStore, 'timeZone'>
  isolation: Pick<IsolationService, 'levelOf'>
  engineOf: (agent: string) => Promise<Engine>
  scheduler: Pick<ReturnType<typeof createScheduler>, 'rearm'>
  routinesChanged: () => void
  workflowsChanged: () => void
  problems: (w: Workflow) => Promise<string[]>
  removeRoutine: (id: string) => Promise<void>
  removeWorkflow: (id: string) => Promise<void>
  rearmWorkflows: () => Promise<void>
  replaced: (list: SectionList, from: string, to: string) => Promise<void>
}

/** The agents' watch tools (docs/architecture/routines.md): quiet routines, or workflows with follow-up steps, made for the calling chat. */
export function wireWatches(needs: WatchNeeds) {
  return new WatchService({
    store: needs.routineStore,
    workflows: needs.workflowStore,
    chats: needs.chats,
    problems: needs.problems,
    removeRoutine: needs.removeRoutine,
    removeWorkflow: needs.removeWorkflow,
    rearmWorkflows: needs.rearmWorkflows,
    replaced: needs.replaced,
    workflowsChanged: needs.workflowsChanged,
    engineOf: needs.engineOf,
    isolationOf: (agent) => needs.isolation.levelOf(agent),
    // The user's zone, else the server's.
    timeZone: async () => (await needs.settings.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: () => Date.now(),
    newId: () => randomUUID(),
    rearm: () => needs.scheduler.rearm(),
    changed: needs.routinesChanged
  })
}
