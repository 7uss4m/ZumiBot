import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname } from 'node:path'
import {
  RECORDINGS_MAX,
  RECORDING_STEPS_MAX,
  parseBrowserAction,
  type BrowserAction,
  type BrowserRecording
} from '@zumibot/shared/browserRecording'
import { writeFileAtomic } from '../fsutil'

export const RECORDING_NOT_FOUND = 'Recording not found'
const TITLE_MAX = 120

/** The steps as a string array, each one rebuilt key by key; throws on a bad one, a long list or a non-array. */
function parseSteps(v: unknown): BrowserAction[] {
  if (!Array.isArray(v) || v.length > RECORDING_STEPS_MAX) throw new Error('Invalid recording steps')
  return v.map(parseBrowserAction)
}

function cleanTitle(v: unknown): string {
  const t = typeof v === 'string' ? v.trim().slice(0, TITLE_MAX) : ''
  if (t === '') throw new Error('A recording needs a title')
  return t
}

/** `<page title> · <date>`; the start URL's host when the page had no title. The date is the UTC day, as a plain sortable label. */
export function recordingTitle(pageTitle: string | undefined, startUrl: string, at: number): string {
  let name = (pageTitle ?? '').trim()
  if (name === '') {
    try {
      name = new URL(startUrl).host
    } catch {
      /* Not a URL (about:blank): the plain word below. */
    }
  }
  const day = new Date(at).toISOString().slice(0, 10)
  return `${(name || 'Browser recording').slice(0, TITLE_MAX - day.length - 3)} · ${day}`
}

/** Nothing worth keeping: no step, or only the `open` of the page it started on. */
export function isEmptyDraft(steps: readonly BrowserAction[]): boolean {
  return steps.every((s) => s.op === 'open') && steps.length <= 1
}

interface Options {
  now?: () => number
  newId?: () => string
  log?: (message: string) => void
}
interface RecordingsFile {
  v: 1
  recordings: BrowserRecording[]
}

/** browser-recordings.json: what "Teach by demo" captured, 0600. Steps hold vault item ids, never a value; each is re-parsed on every read and write. */
export class RecordingStore {
  private queue: Promise<unknown> = Promise.resolve()
  private known = new Set<string>()
  private readonly now: () => number
  private readonly newId: () => string
  private readonly log: (message: string) => void

  constructor(
    private readonly file: string,
    o: Options = {}
  ) {
    this.now = o.now ?? Date.now
    this.newId = o.newId ?? randomUUID
    this.log = o.log ?? ((m) => console.error(m))
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  // Only a missing file is empty. A file that is not JSON is moved aside (it holds what a hand edit left, so the next write never
  // erases it); any other read failure throws, so no write follows it and the saved recordings stay on disk.
  // An entry that no longer parses is skipped and named by id only: its steps may hold what a hand edit put there.
  private async read(): Promise<BrowserRecording[]> {
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return this.remember([])
      throw err
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
      if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Partial<RecordingsFile>).recordings))
        throw new Error('not a recordings file')
    } catch {
      await this.moveAside()
      return this.remember([])
    }
    const list = (raw as Partial<RecordingsFile> | null)?.recordings
    const out: BrowserRecording[] = []
    for (const r of Array.isArray(list) ? list : []) {
      const e = r as Partial<BrowserRecording> | null
      try {
        if (!e || typeof e.id !== 'string' || e.id === '') throw new Error('bad entry')
        if (typeof e.agent !== 'string' || typeof e.createdAt !== 'number' || !Number.isFinite(e.createdAt)) throw new Error('bad entry')
        if (typeof e.title !== 'string' || typeof e.startUrl !== 'string') throw new Error('bad entry')
        out.push({ id: e.id, agent: e.agent, createdAt: e.createdAt, title: e.title, startUrl: e.startUrl, steps: parseSteps(e.steps) })
      } catch {
        this.log(`browser recording skipped: ${typeof e?.id === 'string' ? e.id.slice(0, 64) : 'no id'}`)
      }
    }
    return this.remember(out)
  }

  private async moveAside(): Promise<void> {
    const aside = `${this.file}.corrupt-${this.now()}`
    await fs.rename(this.file, aside)
    this.log(`browser-recordings.json was not readable and was moved to ${basename(aside)}`)
  }

  private remember(list: BrowserRecording[]): BrowserRecording[] {
    this.known = new Set(list.map((r) => r.agent))
    return list
  }

  private async write(list: BrowserRecording[]): Promise<void> {
    // Oldest first on disk; the cap drops from the front.
    const kept = list
      .map((r) => ({ ...r, steps: parseSteps(r.steps) }))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(-RECORDINGS_MAX)
    await fs.mkdir(dirname(this.file), { recursive: true })
    await writeFileAtomic(this.file, JSON.stringify({ v: 1, recordings: kept } satisfies RecordingsFile, null, 2), 0o600)
    this.remember(kept)
  }

  /** Newest first. */
  list(): Promise<BrowserRecording[]> {
    return this.run(async () => (await this.read()).sort((a, b) => b.createdAt - a.createdAt))
  }

  get(id: string): Promise<BrowserRecording | null> {
    return this.run(async () => (await this.read()).find((r) => r.id === id) ?? null)
  }

  /** Agents that have a recording, as of the last read or write (sync, for the start-up sweep; read once first). */
  agents(): string[] {
    return [...this.known]
  }

  add(r: Omit<BrowserRecording, 'id' | 'createdAt'>): Promise<BrowserRecording> {
    return this.run(async () => {
      const stored: BrowserRecording = {
        id: this.newId(),
        agent: r.agent,
        createdAt: this.now(),
        title: cleanTitle(r.title),
        startUrl: r.startUrl,
        steps: parseSteps(r.steps)
      }
      const list = await this.read()
      list.push(stored)
      await this.write(list)
      return stored
    })
  }

  update(id: string, steps: BrowserAction[], title: string): Promise<BrowserRecording> {
    return this.run(async () => {
      const list = await this.read()
      const cur = list.find((r) => r.id === id)
      if (!cur) throw new Error(RECORDING_NOT_FOUND)
      cur.steps = parseSteps(steps)
      cur.title = cleanTitle(title)
      await this.write(list)
      return { ...cur }
    })
  }

  remove(id: string): Promise<void> {
    return this.run(async () => {
      const list = await this.read()
      if (!list.some((r) => r.id === id)) return
      await this.write(list.filter((r) => r.id !== id))
    })
  }

  renameAgent(from: string, to: string): Promise<void> {
    return this.run(async () => {
      const list = await this.read()
      if (!list.some((r) => r.agent === from)) return
      for (const r of list) if (r.agent === from) r.agent = to
      await this.write(list)
    })
  }

  removeAgents(names: readonly string[]): Promise<void> {
    return this.run(async () => {
      if (names.length === 0) return
      const list = await this.read()
      const kept = list.filter((r) => !names.includes(r.agent))
      if (kept.length !== list.length) await this.write(kept)
    })
  }
}

/**
 * What app.ts hands the browser manager and the agent pipeline, so tests can run it without a server. `ended` skips an empty draft,
 * stores the rest and tells the tabs after the add; `renamed` and `removed` tell them after the store changed and reject when it fails
 * (the pipeline catches, so a recordings failure never stops the renames after it).
 */
export function recordingHooks(store: RecordingStore, changed: () => void, now: () => number = Date.now) {
  return {
    ended: async (agent: string, steps: BrowserAction[], startUrl: string, pageTitle?: string): Promise<string | undefined> => {
      if (isEmptyDraft(steps)) return undefined
      const stored = await store.add({ agent, title: recordingTitle(pageTitle, startUrl, now()), startUrl, steps })
      changed()
      return stored.id
    },
    renamed: (from: string, to: string): Promise<void> => store.renameAgent(from, to).then(changed),
    removed: (names: readonly string[]): Promise<void> => store.removeAgents(names).then(changed)
  }
}
