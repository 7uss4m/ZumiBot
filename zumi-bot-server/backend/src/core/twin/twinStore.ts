import { promises as fs } from 'node:fs'
import {
  emptyTwinFile,
  pruneTwin,
  twinThreshold,
  TWIN_DEFAULTS,
  type TwinEntry,
  type TwinExample,
  type TwinFile
} from '@zumibot/shared/twin'
import { parseTwinReport, type TwinReportState } from '@zumibot/shared/twinReport'
import { writeFileAtomic } from '../fsutil'

const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr)

const isExample = (v: unknown): v is TwinExample => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    isStr(o.id) &&
    isNum(o.at) &&
    isStr(o.agent) &&
    isStr(o.question) &&
    strs(o.options) &&
    isStr(o.answer) &&
    (o.source === 'card' || o.source === 'board' || o.source === 'chat' || o.source === 'correction')
  )
}

const isEntry = (v: unknown): v is TwinEntry => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    isStr(o.id) &&
    isNum(o.at) &&
    isStr(o.chatId) &&
    isStr(o.agent) &&
    (o.where === 'card' || o.where === 'board') &&
    Array.isArray(o.questions) &&
    (o.answers === null || (Array.isArray(o.answers) && o.answers.every(strs))) &&
    (o.confidence === null || isNum(o.confidence)) &&
    isStr(o.why) &&
    (o.outcome === 'answered' || o.outcome === 'passed' || o.outcome === 'guarded' || o.outcome === 'failed')
  )
}

const reportState = (v: unknown): TwinReportState | null => {
  const o = v as Partial<TwinReportState> | null | undefined
  return o && isNum(o.from) && isNum(o.next) ? { from: o.from, next: o.next } : null
}

function parse(raw: string): TwinFile | null {
  try {
    const f = JSON.parse(raw) as Partial<TwinFile> | null
    if (!f || typeof f !== 'object' || !Array.isArray(f.examples) || !Array.isArray(f.entries)) return null
    const s = (f.settings ?? {}) as Partial<TwinFile['settings']>
    return {
      v: 1,
      settings: {
        enabled: typeof s.enabled === 'boolean' ? s.enabled : TWIN_DEFAULTS.enabled,
        threshold: twinThreshold(s.threshold) ?? TWIN_DEFAULTS.threshold,
        report: parseTwinReport(s.report) ?? TWIN_DEFAULTS.report
      },
      examples: f.examples.filter(isExample),
      entries: f.entries.filter(isEntry),
      learnedAt: isNum(f.learnedAt) ? f.learnedAt : null,
      report: reportState(f.report)
    }
  } catch {
    return null
  }
}

/** `twin.json`: the twin's settings, what it learned from, and what it decided. One queue serializes every read and write. */
export class TwinStore {
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now
  ) {}

  read(): Promise<TwinFile> {
    return this.queued(() => this.load())
  }

  /** `fn` gets a copy; return the new file, or null to write nothing. Resolves with the file now on disk. */
  mutate(fn: (f: TwinFile) => TwinFile | null): Promise<TwinFile> {
    return this.queued(async () => {
      const current = await this.load()
      const next = fn(structuredClone(current))
      if (next === null) return current
      const pruned = pruneTwin(next)
      await writeFileAtomic(this.path, JSON.stringify(pruned), 0o600)
      return structuredClone(pruned)
    })
  }

  /** ENOENT: empty. A file that is not ours is kept aside (what the user taught it stays recoverable) and the store starts empty. */
  private async load(): Promise<TwinFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      return emptyTwinFile()
    }
    const file = parse(raw)
    if (file === null) {
      const aside = `${this.path}.bad-${this.now()}`
      await fs.rename(this.path, aside)
      await fs.chmod(aside, 0o600).catch(() => undefined)
      console.error('twin.json is not valid: moved aside')
      return emptyTwinFile()
    }
    return file
  }

  private queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => undefined)
    return run
  }
}
