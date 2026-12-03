import { randomUUID } from 'node:crypto'
import { newScratchFolder } from '../core/chat/scratchFolder'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentStore } from '../core/agents/agentStore'
import { capEngines } from '../core/caps/capEngines'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { ChatService } from '../core/chat/chatService'
import type { CommandResolver } from '../core/chat/commandResolver'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { createJev } from '../core/jev/jev'
import type { NotifyService } from '../core/notify/notifyService'
import { RoutineRunner } from '../core/routines/routineRunner'
import { RoutineStore } from '../core/routines/routineStore'
import { createScheduler } from '../core/routines/scheduler'
import type { ChatStore } from '../core/store/chatStore'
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
  // Late: built after the runner, and itself asks the runner about a routine run's spend.
  spendCaps: () => SpendCaps
}

/** The routine runner and its schedule (docs/architecture/routines.md), and the spend-cap engine check routines and workflows share. */
export function wireRoutineRunner(ctx: Pick<WiringContext, 'config' | 'home'>, needs: RoutineRunnerNeeds) {
  const { config, home } = ctx
  const { agents, chats, chatService, routineStore, tasks, commands, jev, notify, placeRoom, routinesChanged, spendCaps } = needs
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
    capEngines: capEngineCheck
  })
  const scheduler = createScheduler({
    store: routineStore,
    runner,
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return { clear: () => clearTimeout(t) }
    },
    onError: (err) => console.error('routine scheduler failed:', err instanceof Error ? err.message : err)
  })
  return { capEngineCheck, runner, scheduler }
}
