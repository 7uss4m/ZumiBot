import { promises as fs } from 'node:fs'
import {
  AUTOSKILL_KINDS,
  emptyAutoskillFile,
  pruneAutoskill,
  type AutoskillFile,
  type AutoskillSuggestion
} from '@zumibot/shared/autoskill'
import { writeFileAtomic } from '../fsutil'

const STATUSES = ['pending', 'accepted', 'dismissed']

const isSuggestion = (s: unknown): s is AutoskillSuggestion => {
  if (!s || typeof s !== 'object') return false
  const o = s as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.name === 'string' &&
    typeof o.summary === 'string' &&
    Array.isArray(o.steps) &&
    o.steps.every((x) => typeof x === 'string') &&
    (AUTOSKILL_KINDS as readonly unknown[]).includes(o.kind) &&
    (o.agent === null || typeof o.agent === 'string') &&
    Array.isArray(o.chatIds) &&
    o.chatIds.every((x) => typeof x === 'string') &&
    Array.isArray(o.examples) &&
    o.examples.every((x) => typeof x === 'string') &&
    typeof o.createdAt === 'number' &&
    STATUSES.includes(o.status as string)
  )
}

/** The file's content, or null when it is not ours. A junk entry is dropped so it cannot fail every sweep. */
function parse(raw: string): AutoskillFile | null {
  try {
    const f = JSON.parse(raw) as Partial<AutoskillFile> | null
    if (!f || typeof f !== 'object' || !Array.isArray(f.suggestions)) return null
    return {
      v: 1,
      suggestions: f.suggestions.filter(isSuggestion),
      scannedAt: typeof f.scannedAt === 'number' && Number.isFinite(f.scannedAt) ? f.scannedAt : null
    }
  } catch {
    return null
  }
}

/** `autoskill.json`: the offers and when chats were last read. One queue serializes every read and write. */
export class AutoskillStore {
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now
  ) {}

  read(): Promise<AutoskillFile> {
    return this.queued(() => this.load())
  }

  /** `fn` gets a copy; return the new file, or null to write nothing. Resolves with the file now on disk. */
  mutate(fn: (f: AutoskillFile) => AutoskillFile | null): Promise<AutoskillFile> {
    return this.queued(async () => {
      const current = await this.load()
      const next = fn(structuredClone(current))
      if (next === null) return current
      const pruned = pruneAutoskill(next, this.now())
      await writeFileAtomic(this.path, JSON.stringify(pruned), 0o600)
      return structuredClone(pruned)
    })
  }

  /** ENOENT: empty. A file that is not ours is kept aside and the store starts empty. Any other read error throws. */
  private async load(): Promise<AutoskillFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      return emptyAutoskillFile()
    }
    const file = parse(raw)
    if (file !== null) return file
    // The next write would replace it: keep it, so dismissals are not lost to a stray edit.
    const aside = `${this.path}.bad-${this.now()}`
    await fs.rename(this.path, aside)
    await fs.chmod(aside, 0o600).catch(() => undefined)
    console.error('autoskill.json is not valid: moved aside')
    return emptyAutoskillFile()
  }

  private queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => undefined)
    return run
  }
}
