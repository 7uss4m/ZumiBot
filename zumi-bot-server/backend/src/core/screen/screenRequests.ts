import {
  screenImageInfo,
  type ScreenFrameMime,
  type ScreenRequest,
  type ScreenStatus,
  type ScreenSurfaceKind
} from '@zumibot/shared/screen'

export interface ScreenOwner {
  chatId: string
  turnId: string
  agent: () => string
}

export type ScreenFailure = 'denied' | 'stopped' | 'expired' | 'interrupted' | 'unavailable'

/** What the client says the frame is of; the name was sanitized by whoever hands it over. */
export interface ScreenFrameMeta {
  source?: string
  surface?: ScreenSurfaceKind
}

export type ScreenOutcome =
  | ({ ok: true; mime: ScreenFrameMime; data: Buffer; width: number; height: number } & ScreenFrameMeta)
  | { ok: false; status: ScreenFailure }

export interface ScreenTimers {
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
}

export interface ScreenRequestsDependencies {
  waitMs: number
  now: () => number
  newId: () => string
  timers?: ScreenTimers
}

type Pending = {
  request: ScreenRequest
  resolve: (outcome: ScreenOutcome) => void
  cleanup: () => void
  timer: ReturnType<typeof setTimeout>
  // The pending card must be stored before any final update, even when the end comes at once.
  published: Promise<void>
}

const realTimers: ScreenTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (timer) => clearTimeout(timer)
}

// The server's pending looks. A frame lives here only until the waiting tool call takes it: it is never put into a card.
export class ScreenRequests {
  private readonly pending = new Map<string, Pending>()
  private readonly callbacks = new Map<string, (request: ScreenRequest) => Promise<void>>()
  private readonly timers: ScreenTimers

  constructor(private readonly deps: ScreenRequestsDependencies) {
    this.timers = deps.timers ?? realTimers
  }

  registerTurn(turnId: string, onCard: (request: ScreenRequest) => Promise<void>): () => void {
    this.callbacks.set(turnId, onCard)
    return () => {
      if (this.callbacks.get(turnId) === onCard) this.callbacks.delete(turnId)
    }
  }

  private async publish(request: ScreenRequest): Promise<void> {
    await this.callbacks.get(request.turnId)?.({ ...request })
  }

  request(owner: ScreenOwner, reason: string, signal: AbortSignal): Promise<ScreenOutcome> {
    if (signal.aborted) return Promise.resolve({ ok: false, status: 'interrupted' })
    if ([...this.pending.values()].some((p) => p.request.turnId === owner.turnId))
      return Promise.resolve({ ok: false, status: 'unavailable' })
    const request: ScreenRequest = {
      id: this.deps.newId(),
      chatId: owner.chatId,
      turnId: owner.turnId,
      agent: owner.agent(),
      reason: reason.trim(),
      createdAt: this.deps.now(),
      status: 'pending'
    }
    return new Promise((resolve) => {
      const abort = () => this.finish(request.id, 'interrupted')
      signal.addEventListener('abort', abort, { once: true })
      const published = this.publish(request)
      const timer = this.timers.setTimeout(() => this.finish(request.id, 'expired'), this.deps.waitMs)
      this.pending.set(request.id, { request, resolve, cleanup: () => signal.removeEventListener('abort', abort), timer, published })
      // A card that cannot be stored must not leave the turn waiting for a click nobody can give.
      void published.catch(() => this.finish(request.id, 'interrupted'))
    })
  }

  frame(chatId: string, requestId: string, bytes: Buffer, meta: ScreenFrameMeta = {}): 'ok' | 'stale' | 'bad' {
    const entry = this.pending.get(requestId)
    if (!entry || entry.request.chatId !== chatId) return 'stale'
    const info = screenImageInfo(bytes)
    // A zero size is a valid header but no picture; the look stays pending so the user can share again.
    if (!info || info.width === 0 || info.height === 0) return 'bad'
    this.finish(requestId, 'shared', {
      mime: info.mime,
      data: bytes,
      width: info.width,
      height: info.height,
      ...(meta.source ? { source: meta.source } : {}),
      ...(meta.surface ? { surface: meta.surface } : {})
    })
    return 'ok'
  }

  answer(chatId: string, requestId: string, kind: 'deny' | 'stop'): boolean {
    const entry = this.pending.get(requestId)
    if (!entry || entry.request.chatId !== chatId) return false
    if (kind === 'stop') this.stopChat(chatId)
    else this.finish(requestId, 'denied')
    return true
  }

  stopChat(chatId: string): void {
    for (const entry of [...this.pending.values()]) if (entry.request.chatId === chatId) this.finish(entry.request.id, 'stopped')
  }

  pendingIds(chatId: string): string[] {
    return [...this.pending.values()].filter((p) => p.request.chatId === chatId).map((p) => p.request.id)
  }

  private finish(
    id: string,
    status: Exclude<ScreenStatus, 'pending'>,
    frame?: { mime: ScreenFrameMime; data: Buffer; width: number; height: number } & ScreenFrameMeta
  ): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    entry.cleanup()
    this.timers.clearTimeout(entry.timer)
    void (async () => {
      try {
        await entry.published
      } catch {
        /* Still release the waiter when storing the card failed. */
      }
      entry.request.status = status
      if (frame) {
        entry.request.width = frame.width
        entry.request.height = frame.height
        if (frame.source) entry.request.source = frame.source
      }
      try {
        await this.publish(entry.request)
      } catch {
        /* Storing must not strand a turn. */
      }
      entry.resolve(frame ? { ok: true, ...frame } : { ok: false, status: status as ScreenFailure })
    })()
  }
}
