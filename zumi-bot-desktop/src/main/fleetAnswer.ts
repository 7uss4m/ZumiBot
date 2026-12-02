// Fleet view answer gate and broker. The gate decides whether a page may answer or open on another server; the broker
// forwards an allowed answer to the owning page and waits for its result. Pure and Electron-free: the wiring (view lookup,
// IPC, before-input-event) lives elsewhere. This is a security boundary, so every page-supplied value is re-checked here.
import { checkFleetAnswer, checkFleetKey, type FleetAnswerResult, type Json } from '@zumibot/shared/fleet'

export const ANSWER_TIMEOUT_MS = 15_000
export const INPUT_WINDOW_MS = 3_000
const ERROR_MAX = 200

/**
 * null: allowed. Shared by answer and open. The caller names the mode: a page must not pick it by leaving arguments out,
 * since IPC keeps `undefined`. An answer always validates key and answer; an open ignores them.
 * Sender first, so a page that may not act learns nothing about which servers exist.
 */
export function fleetRefusal(o: {
  kind: 'answer' | 'open'
  senderId: string
  homeId: string | null
  selectedId: string | null
  lastInputAt: number | null
  now: number
  serverId: unknown
  known: (id: string) => boolean
  key?: unknown
  answer?: unknown
}): string | null {
  if (o.homeId === null || o.senderId !== o.homeId || o.selectedId !== o.homeId) return 'Not allowed.'
  // A stamp from the future means the clock moved: refused, not trusted.
  if (o.lastInputAt === null || o.now - o.lastInputAt > INPUT_WINDOW_MS || o.now < o.lastInputAt) return 'Not allowed.'
  if (typeof o.serverId !== 'string' || o.serverId === o.senderId || !o.known(o.serverId)) return 'Unknown server.'
  // Real answers are objects, so a null result from checkFleetAnswer (refusal, or a bare JSON null) is invalid either way.
  // Anything but an open is checked as an answer: an unexpected kind fails closed.
  if (o.kind !== 'open' && (checkFleetKey(o.key) === null || checkFleetAnswer(o.answer) === null)) return 'Invalid answer.'
  return null
}

/** Last real user input (mouse or key) per view, kept by the shell from before-input-event and input-event. */
export function createInputClock(): {
  touch(viewId: string, at: number): void
  last(viewId: string): number | null
  forget(viewId: string): void
} {
  const at = new Map<string, number>()
  return {
    touch: (viewId, when) => void at.set(viewId, when),
    last: (viewId) => at.get(viewId) ?? null,
    forget: (viewId) => void at.delete(viewId)
  }
}

interface Pending {
  resolve(r: FleetAnswerResult): void
  timer: ReturnType<typeof setTimeout>
}

export function createAnswerBroker(d: {
  send(serverId: string, reqId: number, key: string, answer: Json): boolean // false: no live view to ask
  label(serverId: string): string
  timeoutMs?: number
}): {
  ask(serverId: string, key: string, answer: Json): Promise<FleetAnswerResult>
  settle(serverId: string, reqId: unknown, raw: unknown): void
  dropServer(serverId: string): void
} {
  const timeoutMs = d.timeoutMs ?? ANSWER_TIMEOUT_MS
  // Per server, so a page can only settle requests that went to it.
  const pending = new Map<string, Map<number, Pending>>()
  let next = 0

  const noAnswer = (serverId: string): FleetAnswerResult => {
    let label = serverId
    try {
      label = d.label(serverId)
    } catch {
      // A throwing label must not leave the promise unresolved.
    }
    return { ok: false, error: `No answer from ${label}` }
  }

  // Takes the entry out first: whatever fires second finds nothing, and no timer outlives its request.
  function finish(serverId: string, reqId: number, result: FleetAnswerResult | null): void {
    const forServer = pending.get(serverId)
    const p = forServer?.get(reqId)
    if (!forServer || !p) return
    forServer.delete(reqId)
    if (forServer.size === 0) pending.delete(serverId)
    clearTimeout(p.timer)
    p.resolve(result ?? noAnswer(serverId))
  }

  return {
    ask(serverId, key, answer) {
      return new Promise<FleetAnswerResult>((resolve) => {
        const reqId = ++next
        // Registered before send: a result may come back before send returns.
        const timer = setTimeout(() => finish(serverId, reqId, null), timeoutMs)
        let forServer = pending.get(serverId)
        if (!forServer) pending.set(serverId, (forServer = new Map()))
        forServer.set(reqId, { resolve, timer })
        let sent = false
        try {
          sent = d.send(serverId, reqId, key, answer)
        } catch {
          // The view died under us: same as no view.
        }
        if (!sent) finish(serverId, reqId, null)
      })
    },
    settle(serverId, reqId, raw) {
      if (typeof reqId !== 'number' || !pending.get(serverId)?.has(reqId)) return
      // The result is page data: only these two shapes pass, anything else is no answer.
      const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
      let result: FleetAnswerResult | null = null
      if (r?.ok === true) result = { ok: true }
      else if (r?.ok === false && typeof r.error === 'string') result = { ok: false, error: r.error.slice(0, ERROR_MAX) }
      finish(serverId, reqId, result)
    },
    dropServer(serverId) {
      for (const reqId of [...(pending.get(serverId)?.keys() ?? [])]) finish(serverId, reqId, null)
    }
  }
}
