import { nextRun } from '@zumibot/shared/schedule'
import { TWIN_REPORT_PERIOD_MS, twinReportSchedule, twinReportText, type TwinReportText } from '@zumibot/shared/twinReport'
import type { TwinStore } from './twinStore'

// Never sleep longer than this: a changed time zone or a machine that slept is caught within the hour, and setTimeout's
// 24.8-day ceiling is never near.
export const TWIN_REPORT_RECHECK_MS = 3_600_000
// Past the hour, so a timer that fires a hair early still finds the report due.
const SLACK_MS = 1_000

export interface TwinReporterDeps {
  store: TwinStore
  /** Read at each check: the user may change it. */
  timeZone(): Promise<string>
  now(): number
  /** Fire-and-forget. */
  send(report: TwinReportText): void
  setTimer(fn: () => void, ms: number): { clear(): void }
  log(line: string): void
}

// An errno code is safe to log; a message could name the data folder.
const codeOf = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^E[A-Z]+$/.test(code) ? ` (${code})` : ''
}

/**
 * Sends the twin's report on the user's schedule (docs/architecture/twin.md). Checked at start-up, when a report is due and on every
 * save of the schedule. twin.json is moved on before the send: a crash mid-send loses that report rather than sending it twice.
 * A report missed while the server was off goes out once at the next start, with everything since the last one.
 */
export class TwinReporter {
  private timer: { clear(): void } | null = null
  private stopped = true // until start(): a save before then must not send before the channels run
  // Checks run one at a time, so only the newest one's timer is left.
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly d: TwinReporterDeps) {}

  start(): Promise<void> {
    this.stopped = false
    return this.changed()
  }

  /** The schedule was saved: read it again and re-arm. */
  changed(): Promise<void> {
    this.queue = this.queue.then(() => this.tick())
    return this.queue
  }

  stop(): void {
    this.stopped = true
    this.timer?.clear()
    this.timer = null
  }

  // Never rejects: a failure is logged and tried again later.
  private async tick(): Promise<void> {
    if (this.stopped) return
    this.timer?.clear()
    this.timer = null
    let delay: number | null = TWIN_REPORT_RECHECK_MS
    try {
      const tz = await this.d.timeZone()
      // Taken as the write is queued: an answer from before it is already queued ahead, so none falls between two reports.
      const now = this.d.now()
      let report: TwinReportText | null = null
      const f = await this.d.store.mutate((f) => {
        const { freq } = f.settings.report
        const schedule = twinReportSchedule(f.settings.report)
        const next = schedule && nextRun(schedule, tz, now)
        if (next === null) return f.report === null ? null : { ...f, report: null }
        const due = f.report !== null && f.report.next <= now
        if (due) report = twinReportText(freq, f.entries, f.report!.from, now)
        const from = due ? now : (f.report?.from ?? now - TWIN_REPORT_PERIOD_MS[freq])
        return f.report?.from === from && f.report.next === next ? null : { ...f, report: { from, next } }
      })
      if (report) this.d.send(report)
      delay = f.report === null ? null : Math.min(f.report.next - now + SLACK_MS, TWIN_REPORT_RECHECK_MS)
    } catch (err) {
      this.d.log(`twin report: check failed${codeOf(err)}`)
    }
    if (delay !== null && !this.stopped) this.timer = this.d.setTimer(() => void this.changed(), delay)
  }
}
