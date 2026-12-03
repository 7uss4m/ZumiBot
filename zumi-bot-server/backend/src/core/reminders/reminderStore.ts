import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { isReminder, REMINDER_TOMBSTONE_MS, type Reminder } from '@zumibot/shared/reminders'
import { writeFileAtomic } from '../fsutil'

export const REMINDERS_FILE = 'reminders.json'

interface Opts {
  now?: () => number
  log?: (line: string) => void
}

// A caller gets a copy, so changing it never reaches the store behind a queued write.
const copy = (r: Reminder): Reminder => structuredClone(r)

/**
 * `reminders.json`: every reminder, open or done (a done one stays as a tombstone for 30 days). In memory first, written in
 * order, like `CapStore`: a read never waits for the file. `rev` counts writes, for the sync merge.
 */
export class ReminderStore {
  private items = new Map<string, Reminder>()
  private revision = 0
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
    this.items = new Map()
    this.revision = 0
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    let body: { rev?: unknown; items: unknown[] }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { items?: unknown }).items)) {
        throw new Error('bad shape')
      }
      body = parsed as { rev?: unknown; items: unknown[] }
    } catch {
      // Set aside, not deleted: the user may want to read it. Never log its content.
      const bak = `${this.file}.bak-${this.now()}`
      try {
        await fs.rename(this.file, bak)
        this.log(`reminders: file was not readable, moved to ${bak}`)
      } catch {
        this.log('reminders: file was not readable and could not be moved aside')
      }
      return
    }
    const cutoff = this.now() - REMINDER_TOMBSTONE_MS
    let dropped = 0
    for (const v of body.items) {
      if (!isReminder(v)) {
        dropped++
        continue
      }
      // Pruned in memory only; the file shrinks at the next write.
      if (v.done !== null && v.done.at < cutoff) continue
      this.items.set(v.id, v)
    }
    if (dropped > 0) this.log(`reminders: dropped ${dropped} unreadable item(s) at load`)
    this.revision = typeof body.rev === 'number' && Number.isFinite(body.rev) ? body.rev : 0
  }

  list(): Reminder[] {
    return [...this.items.values()].map(copy)
  }

  get(id: string): Reminder | null {
    const r = this.items.get(id)
    return r ? copy(r) : null
  }

  rev(): number {
    return this.revision
  }

  put(r: Reminder): Promise<void> {
    this.items.set(r.id, copy(r))
    return this.save()
  }

  /** `fn` gets a copy of the item. Its result replaces it; null (or no such id) leaves it and writes nothing. */
  async update(id: string, fn: (r: Reminder) => Reminder | null): Promise<Reminder | null> {
    const cur = this.items.get(id)
    if (!cur) return null
    const next = fn(copy(cur))
    if (next === null) return null
    this.items.set(id, copy(next))
    await this.save()
    return copy(next)
  }

  // In memory first, written in order: the body is made now, so a later change never leaks into an earlier write.
  private save(): Promise<void> {
    this.revision++
    const body = JSON.stringify({ v: 1, rev: this.revision, items: [...this.items.values()] }, null, 2) + '\n'
    const next = this.queue.then(async () => {
      await fs.mkdir(dirname(this.file), { recursive: true })
      await writeFileAtomic(this.file, body, 0o600)
    })
    this.queue = next.catch(() => undefined)
    return next
  }
}
