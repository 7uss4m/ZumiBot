import { isPrivateChat } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import type { UsageService } from '../core/usage/usageService'
import type { NotifyService } from '../core/notify/notifyService'
import type { AuditEngine } from '@zumibot/shared/audit'
import type { Scrub } from '../core/audit/auditRedact'
import type { AuditService } from '../core/audit/auditService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { IsolationService } from '../core/isolation/isolationService'
import { MiniAppAgentService } from '../core/miniapps/miniAppAgentService'
import { MiniAppBridge } from '../core/miniapps/miniAppBridge'
import { serveMiniAppIpc } from '../core/miniapps/miniAppIpc'
import { MiniAppRefreshService } from '../core/miniapps/miniAppRefresh'
import { buildShareDoc, reactRuntimeReader } from '../core/miniapps/miniAppShareDoc'
import { runShareReview } from '../core/miniapps/miniAppShareReview'
import { MiniAppShareService } from '../core/miniapps/miniAppShareService'
import { MiniAppShareStore } from '../core/miniapps/miniAppShareStore'
import { MiniAppStore, type MiniAppStoreLike } from '../core/miniapps/miniAppStore'
import type { createClaudeLocator } from '../core/chat/claudeLocator'
import type { createRunEnv } from '../core/chat/shellEnv'
import type { RoutineEditing } from '../core/routines/routineEditing'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ChatStore } from '../core/store/chatStore'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { WiringContext } from './context'

const SWEEP_MS = 60 * 60_000

export interface MiniAppToolsNeeds {
  chats: ChatStore
  // Hub apps (docs/architecture/hub.md): the store everything uses, given this server's own; and a change hook the
  // paired servers' long-polls wake on.
  wrapStore?: (local: MiniAppStore) => MiniAppStoreLike
  onChange?: () => void
  audit: Pick<AuditService, 'record'>
  notify: Pick<NotifyService, 'miniAppShare'>
  usage: Pick<UsageService, 'recordMiniAppShare'>
  claude: Pick<ReturnType<typeof createClaudeLocator>, 'locate'>
  runEnv: Pick<ReturnType<typeof createRunEnv>, 'ready' | 'env'>
  permissionMode: string
}

/** Store, broadcasters, and `zumibot_miniapps` MCP IPC server wired before `ChatService`. */
export async function wireMiniAppTools(
  ctx: Pick<WiringContext, 'config' | 'dataDir' | 'broadcast' | 'now' | 'undo' | 'bridgeHttp'>,
  needs: MiniAppToolsNeeds
) {
  const localMiniAppStore = new MiniAppStore(ctx.dataDir, ctx.now, randomUUID)
  const miniAppStore: MiniAppStoreLike = needs.wrapStore ? needs.wrapStore(localMiniAppStore) : localMiniAppStore
  const miniAppsChanged = (): void => {
    ctx.broadcast({ event: 'miniapps:changed', payload: {} })
    needs.onChange?.()
  }
  const miniAppDataChanged = (payload: { id: string; updatedAt: number | null }): void => {
    ctx.broadcast({ event: 'miniapps:dataChanged', payload })
    needs.onChange?.()
  }
  const miniAppAgentService = new MiniAppAgentService({
    apps: miniAppStore,
    chats: needs.chats,
    miniAppsChanged,
    miniAppDataChanged
  })
  const miniAppIpc = await serveMiniAppIpc({ service: miniAppAgentService, http: ctx.bridgeHttp })
  ctx.undo.push('miniAppIpc', () => miniAppIpc.close())
  // Share links (docs/superpowers/specs/2026-12-14-mini-app-share-design.md). Built here, before any agent can write, so
  // every code or data change on every path reaches it through the store's listener. Reads go through the hub's store when
  // Apps is on the hub; change events are this server's own store's (on the hub itself, that is where every app lives).
  const shareStore = new MiniAppShareStore(ctx.dataDir, { now: ctx.now, log: (l) => console.error(l) })
  await shareStore.load()
  const sweep = (): void => {
    shareStore.sweep().catch(() => console.error('miniapp shares: sweep failed'))
  }
  sweep()
  const sweepTimer = setInterval(sweep, SWEEP_MS)
  sweepTimer.unref()
  ctx.undo.push('miniAppShares', async () => clearInterval(sweepTimer))
  const reactRuntime = reactRuntimeReader(ctx.config.webDir)
  const miniAppShare = new MiniAppShareService({
    store: shareStore,
    apps: miniAppStore,
    cwd: ctx.dataDir,
    review: async (input, signal, meta) => {
      const bin = await needs.claude.locate()
      if (!bin) return { error: 'Claude was not found, so the AI review could not run.' }
      await needs.runEnv.ready()
      return (
        (await runShareReview(input, {
          // Without a source chat, this is an imported app document.
          source: meta.chatId && isPrivateChat(await needs.chats.get(meta.chatId)) ? 'private' : 'open',
          bin,
          cwd: ctx.dataDir,
          env: needs.runEnv.env(),
          signal,
          // Usage and the spend caps see the review like any other AI call.
          onCost: (c, id) => needs.usage.recordMiniAppShare(meta.chatId ?? `miniapp:${meta.appId}`, c, id, Date.now())
        })) ?? { error: 'The review did not finish.' }
      )
    },
    buildDoc: (app, theme, nonce) => buildShareDoc(app, theme, { reactRuntime, nonce }),
    audit: needs.audit,
    notify: (title, body) => needs.notify.miniAppShare({ title, body, tag: 'miniapp-share' }),
    changed: (appId) => ctx.broadcast({ event: 'miniapps:sharesChanged', payload: { appId } }),
    now: ctx.now,
    permissionMode: needs.permissionMode
  })
  localMiniAppStore.onChange((c) => miniAppShare.onAppChange(c))
  return {
    miniAppStore,
    localMiniAppStore,
    miniAppAgentService,
    miniAppIpc,
    miniAppsChanged,
    miniAppDataChanged,
    miniAppShare,
    miniAppShareStore: shareStore
  }
}

export interface MiniAppsNeeds {
  miniAppStore: MiniAppStoreLike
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
