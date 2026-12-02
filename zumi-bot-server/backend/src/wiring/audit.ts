import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { AuditLog } from '../core/audit/auditLog'
import { AuditService } from '../core/audit/auditService'
import type { DispatchService } from '../core/dispatch/dispatchService'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageStore } from '../core/usage/usageStore'
import { XrayService } from '../core/xray/xrayService'
import type { WiringContext } from './context'

export interface AuditNeeds {
  chats: ChatStore
  dispatch: DispatchService
  usageStore: UsageStore
  projectsDir: string
  // Late, and allowed to be missing: the routine runner is built much later; a record written before then names no routine.
  runner: () => Pick<RoutineRunner, 'routineOfChat'> | undefined
}

/** The audit log and its service (docs/architecture/governance.md), and Turn X-ray, which reads the log. */
export async function wireAudit(ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'now' | 'undo'>, needs: AuditNeeds) {
  const { dataDir } = ctx
  // The audit log: one record per tool call of every run. Never synced; `machine` names this install, so exports from two
  // machines join by id.
  const auditDir = join(dataDir, 'audit')
  let auditPushTimer: NodeJS.Timeout | null = null
  const auditLog = new AuditLog({
    dir: auditDir,
    machine: createHash('sha256').update(`${hostname()}\n${dataDir}`).digest('hex').slice(0, 8),
    now: () => ctx.now(),
    // At most once a second: an open Audit page only offers to load what is new.
    onAppend: () => {
      auditPushTimer ??= setTimeout(() => {
        auditPushTimer = null
        ctx.broadcast({ event: 'audit:changed', payload: {} })
      }, 1000)
    }
  })
  // A log that can't start counts every later write as a failure (shown on the page); it never stops the server.
  try {
    await auditLog.start()
  } catch (err) {
    console.error('audit log not started:', (err as { code?: unknown } | null)?.code ?? 'error')
  }
  ctx.undo.push('audit', async () => {
    if (auditPushTimer) clearTimeout(auditPushTimer)
    await auditLog.flush()
  })
  const audit = new AuditService({
    machine: auditLog.status().machine,
    now: () => ctx.now(),
    newId: () => randomUUID(),
    write: (r) => {
      void auditLog.append(r)
    },
    routineOf: (chatId) => needs.runner()?.routineOfChat(chatId) ?? null
  })
  // Turn X-ray: put together on each ask from the stores above and the CLI's session logs; it keeps nothing.
  const xray = new XrayService({
    chats: needs.chats,
    dispatch: needs.dispatch,
    audit: { each: (f) => auditLog.each(f) },
    usage: needs.usageStore,
    projectsDir: needs.projectsDir,
    now: () => ctx.now()
  })
  return { auditDir, auditLog, audit, xray }
}
