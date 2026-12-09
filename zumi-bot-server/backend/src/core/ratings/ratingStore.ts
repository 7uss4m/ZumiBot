import { promises as fs } from 'node:fs'
import { emptyRatingsFile, isRating, pruneRatings, ratingKey, type RatingsFile, type ReplyRating } from '@zumibot/shared/ratings'
import { writeFileAtomic } from '../fsutil'

const isRecord = (r: unknown): r is ReplyRating => {
  if (!r || typeof r !== 'object') return false
  const o = r as Record<string, unknown>
  return (
    typeof o.chatId === 'string' &&
    o.chatId.length > 0 &&
    typeof o.itemId === 'string' &&
    o.itemId.length > 0 &&
    typeof o.agent === 'string' &&
    typeof o.reply === 'string' &&
    (o.rating === null || isRating(o.rating)) &&
    typeof o.createdAt === 'number' &&
    Number.isFinite(o.createdAt) &&
    typeof o.updatedAt === 'number' &&
    Number.isFinite(o.updatedAt) &&
    (o.note === undefined || typeof o.note === 'string') &&
    (o.prompt === undefined || typeof o.prompt === 'string') &&
    (o.ratedAt === undefined || (typeof o.ratedAt === 'number' && Number.isFinite(o.ratedAt)))
  )
}

/** The file's content, or null when it is not ours (bad JSON, wrong shape). Bad entries are dropped; duplicate keys keep the later updatedAt. */
function parse(raw: string): RatingsFile | null {
  try {
    const f = JSON.parse(raw) as Partial<RatingsFile> | null
    if (!f || typeof f !== 'object' || !Array.isArray(f.ratings)) return null
    const byKey = new Map<string, ReplyRating>()
    for (const entry of f.ratings) {
      if (!isRecord(entry)) continue
      const key = ratingKey(entry.chatId, entry.itemId)
      const prev = byKey.get(key)
      if (!prev || entry.updatedAt > prev.updatedAt) byKey.set(key, entry)
    }
    return { v: 1, ratings: [...byKey.values()] }
  } catch {
    return null
  }
}

/** `ratings.json`: reply ratings and tombstones. One queue serializes every read and write. */
export class RatingStore {
  private mem: RatingsFile = emptyRatingsFile()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now
  ) {}

  read(): Promise<RatingsFile> {
    return this.queued(async () => structuredClone(await this.load()))
  }

  /** `fn` gets a copy of the file; return the new file, or null to write nothing. Resolves with the file now on disk. */
  mutate(fn: (f: RatingsFile) => RatingsFile | null): Promise<RatingsFile> {
    return this.queued(async () => {
      const current = await this.load()
      const next = fn(structuredClone(current))
      if (next === null) return structuredClone(current)
      const pruned = pruneRatings(next, this.now())
      await writeFileAtomic(this.path, JSON.stringify(pruned), 0o600)
      this.mem = pruned
      return structuredClone(pruned)
    })
  }

  /** Moves every record of `from` to `to`, bumping updatedAt (sync winner). No write when none. */
  async renameAgent(from: string, to: string): Promise<void> {
    if (from === to) return
    await this.mutate((f) => {
      const at = this.now()
      let moved = false
      const ratings = f.ratings.map((r) => {
        if (r.agent !== from) return r
        moved = true
        return { ...r, agent: to, updatedAt: at }
      })
      return moved ? { ...f, ratings } : null
    })
  }

  /** ENOENT: empty. A file that is not ours is kept aside and the store starts empty. Any other read error throws, memory unchanged. */
  private async load(): Promise<RatingsFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      this.mem = emptyRatingsFile()
      return this.mem
    }
    const file = parse(raw)
    if (file === null) {
      // The next write would replace it: keep it aside so user feedback is not lost to a stray edit.
      const aside = `${this.path}.bad-${this.now()}`
      await fs.rename(this.path, aside)
      await fs.chmod(aside, 0o600).catch(() => undefined)
      console.error('ratings.json is not valid: moved aside')
      this.mem = emptyRatingsFile()
      return this.mem
    }
    this.mem = file
    return this.mem
  }

  private queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => undefined)
    return run
  }
}
