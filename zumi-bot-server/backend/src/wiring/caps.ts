import type { AutopilotService } from '../core/autopilot/autopilotService'
import { join } from 'node:path'
import type { AgentStore } from '../core/agents/agentStore'
import { CapStore, SPEND_CAPS_FILE } from '../core/caps/capStore'
import { SpendCaps } from '../core/caps/spendCaps'
import type { ChatService } from '../core/chat/chatService'
import type { EmbedService } from '../core/embeds/embedService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { NightShift } from '../core/nightShift/nightShift'
import type { NotifyService } from '../core/notify/notifyService'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { UsageService } from '../core/usage/usageService'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { WiringContext } from './context'

/** The spend caps the user set (docs/architecture/spend-caps.md), loaded before any run is priced against them. */
export async function wireCapStore(ctx: Pick<WiringContext, 'dataDir'>) {
  const capStore = new CapStore(join(ctx.dataDir, SPEND_CAPS_FILE))
  await capStore.load()
  return { capStore }
}

export interface SpendCapsNeeds {
  agents: AgentStore
  chats: ChatStore
  settings: SettingsStore
  capStore: CapStore
  chatService: ChatService
  tasks: TaskQueue
  usage: UsageService
  routineStore: RoutineStore
  runner: RoutineRunner
  workflowStore: WorkflowStore
  workflowRunner: WorkflowRunner
  notify: NotifyService
  // Late: built right after, and itself asks the caps what a shift has spent.
  nightShift: () => NightShift
  // Autopilot (autopilot.md): built earlier, read late like Night Shift.
  autopilot: () => Pick<AutopilotService, 'capRefOf' | 'capHit' | 'raise'>
  // A website visitor's turn is judged by its embed's own caps, never an agent's (website-embed.md).
  embeds: Pick<EmbedService, 'onSpend'>
}

/** Spend caps (docs/architecture/spend-caps.md): each agent's, routine's, workflow's and shift's daily limit, judged after every priced turn. */
export function wireSpendCaps(ctx: Pick<WiringContext, 'broadcast'>, needs: SpendCapsNeeds) {
  const {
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
    nightShift
  } = needs
  // The day a cap resets and the hours a shift runs in: the user's zone, else this machine's.
  const capsTimeZone = async (): Promise<string> => (await settings.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const spendCaps = new SpendCaps({
    store: capStore,
    chats,
    isRunning: (id) => chatService.isRunning(id),
    pause: (id, cap) => tasks.pause(id, cap),
    resume: (id) => tasks.resumePaused(id),
    agents: () => agents.list(),
    agentSpend: (agent, from, skip) => usage.agentSpend(agent, from, skip),
    chatsSpend: (ids, from, skip) => usage.chatsSpend(ids, from, skip),
    shifts: {
      refOf: (id) => nightShift().refOf(id),
      isShiftMessage: (chatId, messageId) => nightShift().isShiftMessage(chatId, messageId),
      capHit: (shiftId, spentUsd) => nightShift().capHit(shiftId, spentUsd),
      raise: (shiftId, limitUsd) => nightShift().raise(shiftId, limitUsd)
    },
    autopilot: {
      refOf: (id) => needs.autopilot().capRefOf(id),
      capHit: (runId, spentUsd) => needs.autopilot().capHit(runId, spentUsd),
      raise: (runId, limitUsd) => needs.autopilot().raise(runId, limitUsd)
    },
    embeds: { onSpend: (chatId, usd) => needs.embeds.onSpend(chatId, usd) },
    timeZone: capsTimeZone,
    workflows: {
      get: (id) => workflowStore.get(id),
      getRun: (runId) => workflowStore.getRun(runId),
      checkCap: (runId) => workflowRunner.checkCap(runId),
      continueCap: (runId) => workflowRunner.continueCap(runId),
      runsIn: (chatId) => workflowRunner.runsIn(chatId)
    },
    routines: {
      get: (id) => routineStore.get(id),
      getRun: (routineId, runId) => routineStore.getRun(routineId, runId),
      runsIn: (chatId) => runner.runsIn(chatId),
      capMark: (routineId, runId, mark) => runner.capMark(routineId, runId, mark)
    },
    notify: (n) => notify.spendCap(n),
    changed: () => ctx.broadcast({ event: 'usage:changed', payload: { chatId: null } }),
    now: () => Date.now()
  })
  return { capsTimeZone, spendCaps }
}
