import type { NotifyKind, NotifyPayloadKind, NotifyToggles, RoutineFailure } from '@zumibot/shared/notify'

export const RATE_CAP = 10
export const RATE_WINDOW_MS = 60_000

/** What one device gets for an event, from its own toggles; null = nothing. */
export function kindFor(t: NotifyToggles, kind: NotifyKind, cause: RoutineFailure['cause'] | null): NotifyPayloadKind | null {
  if (kind !== 'routine-failed') return t[kind] ? kind : null
  // The user's own Stop/Remove/Replace, or a restart (usually a deploy or sync), is not news.
  if (cause === 'user' || cause === 'restart') return null
  if (t.routineFailed) return 'routine-failed'
  // A run failed by its turn's error is also a reply error: one notification, never both.
  return cause === 'turn' && t.error ? 'error' : null
}

/**
 * At most RATE_CAP non-waiting notifications per device per minute; waiting is never capped. Website notices (`embed`) have a budget of
 * their own, so public traffic can never use up what a reply, an error or a failed routine needs.
 */
export class RateCap {
  private readonly sent = new Map<string, number[]>()

  constructor(private readonly now: () => number) {}

  allow(deviceId: string, kind: NotifyPayloadKind): boolean {
    if (kind === 'waiting') return true
    const now = this.now()
    const key = kind === 'embed' ? `${deviceId}\u0000embed` : deviceId
    const recent = (this.sent.get(key) ?? []).filter((at) => now - at < RATE_WINDOW_MS)
    if (recent.length >= RATE_CAP) {
      this.sent.set(key, recent)
      return false
    }
    recent.push(now)
    this.sent.set(key, recent)
    return true
  }
}

const QUIET_BLOCKED: ReadonlySet<NotifyPayloadKind> = new Set([
  'waiting',
  'replied',
  'error',
  'routine-failed',
  'spend-cap',
  'miniapp-share',
  'shift',
  'embed'
])

/**
 * Whether quiet hours hold this kind. What interrupts is held; what the user set (reminder), wrote (a Notify step), asked
 * for (test), or the session notice (paused) always goes out. A kind not listed here is never held.
 */
export function quietBlocks(kind: NotifyPayloadKind): boolean {
  return QUIET_BLOCKED.has(kind)
}
