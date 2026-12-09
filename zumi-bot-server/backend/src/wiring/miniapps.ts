import { randomUUID } from 'node:crypto'
import type { AuditEngine } from '@zumibot/shared/audit'
import type { Scrub } from '../core/audit/auditRedact'
import type { AuditService } from '../core/audit/auditService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { IsolationService } from '../core/isolation/isolationService'
import { MiniAppAgentService } from '../core/miniapps/miniAppAgentService'
import { MiniAppBridge } from '../core/miniapps/miniAppBridge'
import { serveMiniAppIpc } from '../core/miniapps/miniAppIpc'
import { MiniAppRefreshService } from '../core/miniapps/miniAppRefresh'
import { MiniAppStore } from '../core/miniapps/miniAppStore'
import type { RoutineEditing } from '../core/routines/routineEditing'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ChatStore } from '../core/store/chatStore'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { WiringContext } from './context'

export interface MiniAppToolsNeeds {
  chats: ChatStore
}

/** Store, broadcasters, and `zumibot_miniapps` MCP IPC server wired before `ChatService`. */
export async function wireMiniAppTools(ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'now' | 'undo'>, needs: MiniAppToolsNeeds) {
  const miniAppStore = new MiniAppStore(ctx.dataDir, ctx.now, randomUUID)
  const miniAppsChanged = (): void => ctx.broadcast({ event: 'miniapps:changed', payload: {} })
  const miniAppDataChanged = (payload: { id: string; updatedAt: number | null }): void =>
    ctx.broadcast({ event: 'miniapps:dataChanged', payload })
  const miniAppAgentService = new MiniAppAgentService({
    apps: miniAppStore,
    chats: needs.chats,
    miniAppsChanged,
    miniAppDataChanged
  })
  const miniAppIpc = await serveMiniAppIpc({ service: miniAppAgentService })
  ctx.undo.push('miniAppIpc', () => miniAppIpc.close())
  return { miniAppStore, miniAppAgentService, miniAppIpc, miniAppsChanged, miniAppDataChanged }
}

export interface MiniAppsNeeds {
  miniAppStore: MiniAppStore
  miniAppAgentService?: Pick<MiniAppAgentService, 'attachRefresh'>
  chats: ChatStore
  tasks: TaskQueue
  workflowStore: WorkflowStore
  workflowRunner: WorkflowRunner
  routineStore?: RoutineStore
  routineEdit?: RoutineEditing
  routineRunner?: RoutineRunner
  defaultTimeZone?: () => Promise<string>
  miniAppsChanged?: () => void
  sideAsk?: (chatId: string, prompt: string, o?: { timeoutMs?: number; agent?: string }) => Promise<{ answer: string; agent: string }>
  audit: Pick<AuditService, 'record'>
  isolation: Pick<IsolationService, 'levelOf'>
  engineOf: (agent: string) => Promise<AuditEngine>
  permissionMode: string
  scrubOf: (agent: string) => Scrub
}

/** Pinned Mini-Apps bridge service (`readFile`, `sendPrompt`, `runWorkflow`, `ask`, refresh). */
export function wireMiniApps(ctx: Pick<WiringContext, 'home' | 'now'>, needs: MiniAppsNeeds) {
  const miniAppBridge = new MiniAppBridge({
    apps: needs.miniAppStore,
    chats: needs.chats,
    tasks: needs.tasks,
    workflows: needs.workflowStore,
    workflowRunner: needs.workflowRunner,
    ...(needs.sideAsk ? { sideAsk: needs.sideAsk } : {}),
    audit: needs.audit,
    home: ctx.home,
    now: ctx.now,
    newId: randomUUID,
    engineOf: needs.engineOf,
    isolationOf: (agent) => needs.isolation.levelOf(agent),
    permissionMode: needs.permissionMode,
    scrubOf: needs.scrubOf
  })
  const miniAppRefresh =
    needs.routineStore && needs.routineEdit && needs.routineRunner
      ? new MiniAppRefreshService({
          apps: needs.miniAppStore,
          chats: needs.chats,
          routineStore: needs.routineStore,
          routineEdit: needs.routineEdit,
          routineRunner: needs.routineRunner,
          defaultTimeZone: needs.defaultTimeZone ?? (async () => 'UTC'),
          miniAppsChanged: needs.miniAppsChanged ?? (() => {}),
          engineOf: needs.engineOf
        })
      : undefined
  if (miniAppRefresh) needs.miniAppAgentService?.attachRefresh(miniAppRefresh)
  return { miniAppBridge, miniAppRefresh }
}
