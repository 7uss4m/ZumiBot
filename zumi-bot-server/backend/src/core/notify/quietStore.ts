import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_QUIET_HOURS, isQuietInput, type QuietHoursInput, type QuietHoursSettings } from '@zumibot/shared/notify'
import { writeFileAtomic } from '../fsutil'
import { readJson } from './notifyStore'

/**
 * quiet-hours.json (the schedule; synced newest-wins between servers) and quiet-summary.json (when this server last sent
 * its summary; never synced, so each server answers for its own devices). No secret in either.
 */
export class QuietStore {
  private readonly hoursFile: string
  private readonly summaryFile: string
  private queue: Promise<unknown> = Promise.resolve()

  private listener: (() => void) | null = null

  constructor(private readonly dataDir: string) {
    this.hoursFile = join(dataDir, 'quiet-hours.json')
    this.summaryFile = join(dataDir, 'quiet-summary.json')
  }

  /** Runs after a save, for whatever must re-read the schedule. A setter: the summary timer is built after the store. */
  onChange(cb: () => void): void {
    this.listener = cb
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** A missing or damaged file is the default, which is off: a bad hand edit never silences anything. */
  settings(): Promise<QuietHoursSettings> {
    return this.run(async () => {
      const raw = await readJson(this.hoursFile)
      if (!isQuietInput(raw)) return { ...DEFAULT_QUIET_HOURS, days: [...DEFAULT_QUIET_HOURS.days] }
      const at = (raw as { updatedAt?: unknown }).updatedAt
      return {
        enabled: raw.enabled,
        start: raw.start,
        end: raw.end,
        days: [...raw.days].sort((a, b) => a - b),
        updatedAt: typeof at === 'number' && Number.isFinite(at) ? at : 0
      }
    })
  }

  async save(s: QuietHoursInput, now: number): Promise<QuietHoursSettings> {
    if (!isQuietInput(s)) throw new TypeError('quiet hours are not valid')
    const next: QuietHoursSettings = {
      enabled: s.enabled,
      start: s.start,
      end: s.end,
      days: [...s.days].sort((a, b) => a - b),
      updatedAt: now
    }
    await this.run(async () => {
      await fs.mkdir(this.dataDir, { recursive: true })
      await writeFileAtomic(this.hoursFile, JSON.stringify(next, null, 2))
    })
    try {
      this.listener?.()
    } catch {
      // The file is written: a throwing listener must not turn a saved schedule into a failed save.
    }
    return next
  }

  lastSummaryAt(): Promise<number> {
    return this.run(async () => {
      const raw = await readJson(this.summaryFile)
      const at = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).lastSummaryAt : undefined
      return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : 0
    })
  }

  setLastSummaryAt(at: number): Promise<void> {
    return this.run(async () => {
      await fs.mkdir(this.dataDir, { recursive: true })
      await writeFileAtomic(this.summaryFile, JSON.stringify({ lastSummaryAt: at }, null, 2))
    })
  }
}
