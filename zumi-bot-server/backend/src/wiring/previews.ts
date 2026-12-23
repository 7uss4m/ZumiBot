import { locateTunnel, openTunnel } from '../core/previews/tunnel'
import { randomBytes } from 'node:crypto'
import { PreviewService } from '../core/previews/previewService'
import { scanPorts } from '../core/previews/portScan'
import type { AuditService } from '../core/audit/auditService'
import type { WiringContext } from './context'

export async function wirePreviews(
  ctx: WiringContext,
  needs: { pgidOf(id: string): number | null; untilOf(id: string): number | null; audit: Pick<AuditService, 'record'> }
) {
  const origin = ctx.config.origin || `http://127.0.0.1:${ctx.config.port}`
  const u = new URL(origin)
  const config = ctx.config.preview
  const tunnelMode = config.mode === 'direct' || config.mode === 'off'
  let binary = tunnelMode ? await locateTunnel() : null
  let lookedAt = Date.now()
  // Look again at most every 10 s, in the background: a list is sync, and the next one shows a newly installed cloudflared.
  const tunnelAvailable = (): boolean => {
    if (tunnelMode && Date.now() - lookedAt > 10_000) {
      lookedAt = Date.now()
      locateTunnel().then(
        (b) => void (binary = b),
        () => undefined
      )
    }
    return binary !== null
  }
  const service = new PreviewService({
    tunnelAvailable,
    openTunnel: (port, signal, onExit) =>
      openTunnel(port, { signal, onExit, locate: async () => binary ?? (binary = await locateTunnel()) }),
    ...config,
    origin,
    ownPort: ctx.config.port,
    scan: scanPorts,
    pgidOf: needs.pgidOf,
    untilOf: needs.untilOf,
    sessionValid: ctx.sessionValid,
    push: (chatId) => ctx.broadcast({ event: 'previews:changed', payload: { chatId } }),
    audit: (r) => {
      void needs.audit
        .record({
          ts: ctx.now(),
          durationMs: null,
          chatId: r.chatId,
          itemId: null,
          turnId: null,
          agent: '',
          subagent: null,
          parentToolUseId: null,
          engine: 'claude',
          runKind: 'chat',
          mode: 'user',
          isolation: 'off',
          tool: r.kind,
          input: { previewId: r.previewId, chatId: r.chatId },
          inputCut: null,
          decision: { kind: 'runByUser' },
          outcome: 'ok',
          error: null
        })
        .catch(() => console.error('preview audit record not written'))
    },
    now: ctx.now,
    random: randomBytes,
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms)
      timer.unref()
      return timer
    },
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout)
  })
  ctx.undo.push('previews', async () => service.shutdown())
  return {
    service,
    cfg: {
      domain: config.mode === 'subdomain' ? config.domain : null,
      slots: config.mode === 'port' ? config.slots : [],
      originHost: u.hostname,
      originPort: u.port ? Number(u.port) : null
    },
    secure: u.protocol === 'https:'
  }
}
