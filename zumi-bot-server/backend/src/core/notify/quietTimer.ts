import { currentDailyWindow, lastDailyWindow, nextDailyStart } from '@zumibot/shared/dailyWindow'
import type { QuietHoursSettings } from '@zumibot/shared/notify'

// Never sleep longer than this: a zone change (caps' setting) or a machine that slept is caught within the hour, and
// setTimeout's 24.8-day ceiling is never near.
export const QUIET_RECHECK_MS = 3_600_000
// Past the end, so a timer that fires a hair early still finds the window closed.
const SLACK_MS = 1_000

export interface QuietTimerDeps {
  settings(): Promise<QuietHoursSettings>
  /** Read at each check: caps' zone is set after the timer is built, and the user may change it. */
  timeZone(): Promise<string>
  now(): number
  lastSummaryAt(): Promise<number>
  setLastSummaryAt(at: number): Promise<void>
  /** Sends the summary of a window that ended; fire-and-forget. */
  fire(window: { start: number; end: number }): void
  setTimer(fn: () => void, ms: number): { clear(): void }
  log(line: string): void
}

// An errno code is safe to log; a message could name the data folder.
const codeOf = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^E[A-Z]+$/.test(code) ? ` (${code})` : ''
}

/**
 * When quiet hours end, the summary goes out once (docs/architecture/notifications.md). Checked at start-up, at each
 * window's end and on every save. quiet-summary.json's mark is written before the send: a crash mid-send loses that
 * summary rather than sending it twice after the restart.
 */
export class QuietTimer {
  private timer: { clear(): void } | null = null
  // Until start(): a save before then must not check with the server's zone instead of caps'.
  private stopped = true
  // Checks run one at a time: a save and the timer at the same moment must not both see the old mark.
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly d: QuietTimerDeps) {}

  start(): Promise<void> {
    this.stopped = false
    return this.check()
  }

  /** The schedule was saved: re-read it and re-arm. */
  changed(): Promise<void> {
    return this.check()
  }

  stop(): void {
    this.stopped = true
    this.timer?.clear()
    this.timer = null
  }

  private check(): Promise<void> {
    const next = this.queue.then(() => this.tick())
    this.queue = next.catch(() => undefined)
    return next
  }

  private async tick(): Promise<void> {
    if (this.stopped) return
    this.timer?.clear()
    this.timer = null
    let delay: number | null = QUIET_RECHECK_MS // a failed read tries again later
    try {
      const s = await this.d.settings()
      if (!s.enabled) {
        delay = null
        return
      }
      const tz = await this.d.timeZone()
      const w = lastDailyWindow(s, tz, this.d.now())
      const last = w ? await this.d.lastSummaryAt() : 0
      if (w && last < w.end) {
        await this.d.setLastSummaryAt(w.end)
        // A window that ended before this schedule was saved (turned on in the morning, or synced in) held nothing.
        // A summary sent after this window started already told it: its end was moved later since (07:00 to 09:00).
        // Equal is the previous window's end, back to back (a 24 h window): not a summary of this one.
        if (s.updatedAt <= w.end && last <= w.start) this.d.fire(w)
      }
      delay = this.untilNextEnd(s, tz)
    } catch (err) {
      this.safeLog(`quiet hours: summary check failed${codeOf(err)}`)
    } finally {
      if (delay !== null && !this.stopped) {
        const t = this.d.setTimer(() => void this.check(), delay)
        this.timer = t
      }
    }
  }

  private untilNextEnd(s: QuietHoursSettings, tz: string): number {
    const now = this.d.now()
    const start = nextDailyStart(s, tz, now)
    const end = currentDailyWindow(s, tz, now)?.end ?? (start !== null ? currentDailyWindow(s, tz, start)?.end : undefined)
    if (end === undefined) return QUIET_RECHECK_MS
    return Math.min(Math.max(end - now + SLACK_MS, 0), QUIET_RECHECK_MS)
  }

  private safeLog(line: string): void {
    try {
      this.d.log(line)
    } catch {
      // A broken logger must not stop the timer.
    }
  }
}
