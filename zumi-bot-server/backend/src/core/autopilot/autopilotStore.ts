import { promises as fs } from 'node:fs'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { writeFileAtomic } from '../fsutil'

export const AUTOPILOT_FILE = 'autopilot.json'
const KEEP_CLOSED = 100 // closed runs kept for the page; open ones always stay

interface Opts {
  now?: () => number
  log?: (line: string) => void
}

const isRun = (v: unknown): v is AutopilotRun => {
  const r = v as Partial<AutopilotRun> | null
  return !!r && typeof r.id === 'string' && typeof r.chatId === 'string' && typeof r.stage === 'string' && typeof r.specPath === 'string'
}

/**
 * `autopilot.json` (0600): every run's state, per machine and never synced, since only the install that started a run may
 * drive its chats and open its PRs (like night-shift.json). In memory first, written in order: a read never waits for the file.
 */
export class AutopilotStore {
  private runs = new Map<string, AutopilotRun>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number
  private readonly log: (line: string) => void

  constructor(
    private readonly file: string,
    o: Opts = {}
  ) {
    this.now = o.now ?? Date.now
    this.log = o.log ?? (() => undefined)
  }

  async load(): Promise<void> {
    this.runs = new Map()
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    let runs: unknown[]
    try {
      const p = JSON.parse(raw) as { v?: unknown; runs?: unknown }
      if (p.v !== 1 || !Array.isArray(p.runs)) throw new Error('bad shape')
      runs = p.runs
    } catch {
      // Set aside, not deleted: the user may want to read it. Never log its content.
      const bak = `${this.file}.bak-${this.now()}`
      try {
        await fs.rename(this.file, bak)
        this.log(`autopilot: file was not readable, moved to ${bak}`)
      } catch {
        this.log('autopilot: file was not readable and could not be moved aside')
      }
      return
    }
    for (const r of runs) if (isRun(r)) this.runs.set(r.id, r)
  }

  /** Newest first. Copies, so a caller's change never reaches a queued write. */
  list(): AutopilotRun[] {
    return [...this.runs.values()].sort((a, b) => b.startedAt - a.startedAt).map((r) => structuredClone(r))
  }

  get(id: string): AutopilotRun | null {
    const r = this.runs.get(id)
    return r ? structuredClone(r) : null
  }

  async put(run: AutopilotRun, closed: (r: AutopilotRun) => boolean): Promise<void> {
    this.runs.set(run.id, structuredClone(run))
    const old = [...this.runs.values()]
      .filter(closed)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(KEEP_CLOSED)
    for (const r of old) this.runs.delete(r.id)
    const body = JSON.stringify({ v: 1, runs: [...this.runs.values()] })
    const write = this.queue.then(() => writeFileAtomic(this.file, body, 0o600))
    this.queue = write.catch(() => undefined)
    await write
  }
}
