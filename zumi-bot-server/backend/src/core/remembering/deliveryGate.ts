import { REMEMBER_DAY_START, REMEMBER_HOLD_DAYS, deliverable, rememberedTurn, type HeldFinding } from '@zumibot/shared/remembering'
import { isTimeZone, wallClock } from '@zumibot/shared/schedule'
import { DAY_MS } from '@zumibot/shared/watches'
import type { RoutineStore } from '../routines/routineStore'
import type { ChatStore } from '../store/chatStore'
import type { RememberingStore } from './rememberingStore'

const HOUR_MS = 3_600_000
const HOLD_MAX_MS = REMEMBER_HOLD_DAYS * DAY_MS

export interface DeliveryGateDeps {
  store: RememberingStore
  routines: Pick<RoutineStore, 'get'>
  chats: Pick<ChatStore, 'get'>
  postHeld(routineId: string, runId: string, text: string): Promise<boolean>
  quietNow(): Promise<unknown | null>
  timeZone(): Promise<string>
  overBudget(): Promise<boolean>
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
  /** Test hook: treat every hour as daytime (ZUMIBOT_TEST_REMEMBER_ANYTIME). */
  anyHour?: boolean
}

const safeZone = (tz: string): string => (isTimeZone(tz) ? tz : 'UTC')

function msUntilNextHour(now: number, tz: string): number {
  const c = wallClock(now, tz)
  const subSec = ((now % 1000) + 1000) % 1000
  const intoHour = (c.minute * 60 + c.second) * 1000 + subSec
  return Math.max(1, HOUR_MS - intoHour)
}

/**
 * Noise-budget gate for remembered threads: holds findings, drops stale or orphaned ones, releases oldest-first
 * under daytime/quiet/weekly/per-chat/budget/in-flight rules, and re-arms for the next local hour while any stay held.
 */
export class DeliveryGate {
  // Serializes found(), tick(), and clear() so overlapping calls can never release the same finding twice.
  private queue: Promise<void> = Promise.resolve()
  private timer: { handle: unknown } | null = null
  private stopped = false
  // Bumped synchronously by clear() so an in-flight tick or queued found() aborts instead of posting past switch-off.
  private generation = 0

  constructor(private readonly d: DeliveryGateDeps) {}

  private serialize(op: () => Promise<void>): Promise<void> {
    const next = this.queue.then(op, op)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /** Holds a new finding (ignored while the remembering switch is off) and immediately checks whether it can post. */
  found(f: HeldFinding): Promise<void> {
    const gen = this.generation
    return this.serialize(async () => {
      if (this.generation !== gen || !this.d.store.settings().enabled) return
      await this.d.store.hold(f)
      await this.runTick(gen)
    })
  }

  /** Drops expired/orphaned held findings, releases oldest deliverable ones within budget, and re-arms if any remain. */
  tick(): Promise<void> {
    const gen = this.generation
    return this.serialize(() => this.runTick(gen))
  }

  /** Switch-off path: cancels the retry timer and drops all held findings. */
  clear(): Promise<void> {
    this.generation++
    this.clearTimerHandle()
    return this.serialize(async () => {
      this.clearTimerHandle()
      await this.d.store.clearHeld()
    })
  }

  /** At shutdown: stops the retry timer and prevents further ticks from arming a new one. */
  stop(): void {
    this.stopped = true
    this.clearTimerHandle()
  }

  private clearTimerHandle(): void {
    if (!this.timer) return
    const { handle } = this.timer
    this.timer = null
    this.d.clearTimer(handle)
  }

  private arm(tz: string): void {
    this.clearTimerHandle()
    const delay = msUntilNextHour(this.d.now(), tz)
    const token: { handle: unknown } = { handle: undefined }
    this.timer = token
    token.handle = this.d.setTimer(() => {
      if (this.timer === token) this.timer = null
      void this.tick().catch(() => undefined)
    }, delay)
  }

  private async runTick(gen: number): Promise<void> {
    const aborted = (): boolean => this.stopped || this.generation !== gen || !this.d.store.settings().enabled
    this.clearTimerHandle()
    if (aborted()) return

    const items = this.d.store.held()
    if (items.length === 0) return

    items.sort((a, b) => a.foundAt - b.foundAt)
    let tz = 'UTC'
    try {
      tz = safeZone(await this.d.timeZone())
      if (aborted()) return
      const quiet = Boolean(await this.d.quietNow())
      if (aborted()) return

      let overBudget: boolean | null = null
      for (const h of items) {
        if (aborted()) return
        const now = this.d.now()
        if (now - h.foundAt >= HOLD_MAX_MS) {
          await this.d.store.unhold(h.runId)
          continue
        }
        const routine = await this.d.routines.get(h.routineId)
        if (aborted()) return
        if (!routine || routine.target.kind !== 'chat' || routine.target.chatId !== h.chatId || !routine.watch?.remembered) {
          await this.d.store.unhold(h.runId)
          continue
        }
        const chat = await this.d.chats.get(h.chatId)
        if (aborted()) return
        if (!chat) {
          await this.d.store.unhold(h.runId)
          continue
        }
        if (chat.inFlight) continue

        const hour = this.d.anyHour ? REMEMBER_DAY_START : wallClock(now, tz).hour
        if (!deliverable({ now, hour, quiet, log: this.d.store.deliveries(), chatId: h.chatId })) continue

        if (overBudget === null) {
          overBudget = await this.d.overBudget()
          if (aborted()) return
        }
        if (overBudget) continue

        const text = rememberedTurn(routine.watch.remembered, h.body, tz)
        // Remove before postHeld: postHeld does not verify the run is still held, so unholding first prevents double-posts.
        await this.d.store.unhold(h.runId)
        if (aborted()) return
        let posted = false
        try {
          posted = await this.d.postHeld(h.routineId, h.runId, text)
        } catch {
          // Ids only: the error may quote the finding. The finding is dropped (already unheld), the others still go.
          console.error('remembering delivery failed:', h.routineId, h.runId)
        }
        if (posted) {
          await this.d.store.addDelivery({ chatId: h.chatId, at: this.d.now() })
          overBudget = null
        }
      }
    } finally {
      if (!aborted() && this.d.store.held().length > 0) this.arm(tz)
    }
  }
}
