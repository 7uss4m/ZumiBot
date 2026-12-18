import { promises as fs } from 'node:fs'
import { emptyCoachFile, pruneCoach, type CoachFile } from '@zumibot/shared/coach'
import { writeFileAtomic } from '../fsutil'

const isProposal = (p: unknown): boolean => {
  if (!p || typeof p !== 'object') return false
  const o = p as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.agent === 'string' &&
    typeof o.rule === 'string' &&
    typeof o.createdAt === 'number' &&
    typeof o.updatedAt === 'number'
  )
}

/** The file's content, or null when it is not ours (bad JSON, wrong shape). A junk proposal entry is dropped so it cannot fail every sweep. */
function parse(raw: string): CoachFile | null {
  try {
    const f = JSON.parse(raw) as Partial<CoachFile> | null
    if (!f || typeof f !== 'object' || !Array.isArray(f.proposals)) return null
    const agents = f.agents && typeof f.agents === 'object' && !Array.isArray(f.agents) ? f.agents : {}
    const reviewed =
      f.reviewed && typeof f.reviewed === 'object' && !Array.isArray(f.reviewed)
        ? Object.fromEntries(Object.entries(f.reviewed).filter(([, t]) => typeof t === 'number' && Number.isFinite(t)))
        : undefined
    return {
      v: 1,
      proposals: f.proposals.filter(isProposal),
      agents,
      ...(reviewed && Object.keys(reviewed).length > 0 ? { reviewed } : {})
    }
  } catch {
    return null
  }
}

/** `coach.json`: the proposals and each agent's coaching switch as last seen. One queue serializes every read and write. */
export class CoachStore {
  // The last file read or written, so agents() can answer synchronously (the agents-folder sync's `remembered` is sync).
  private mem: CoachFile = emptyCoachFile()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now
  ) {}

  read(): Promise<CoachFile> {
    return this.queued(async () => structuredClone(await this.load()))
  }

  /** `fn` gets a copy of the file; return the new file, or null to write nothing. Resolves with the file now on disk. */
  mutate(fn: (f: CoachFile) => CoachFile | null): Promise<CoachFile> {
    return this.queued(async () => {
      const current = await this.load()
      const next = fn(structuredClone(current))
      if (next === null) return structuredClone(current)
      const pruned = pruneCoach(next, this.now())
      await writeFileAtomic(this.path, JSON.stringify(pruned), 0o600)
      this.mem = pruned
      return structuredClone(pruned)
    })
  }

  /** Moves an agent's proposals, its dedupe scopes and its switch entry to the new name. */
  async renameAgent(from: string, to: string): Promise<void> {
    if (from === to) return
    await this.mutate((f) => {
      const at = this.now()
      let moved = false
      const proposals = f.proposals.map((p) => {
        if (p.agent !== from && p.scope !== from) return p
        moved = true
        // updatedAt is sync's per-proposal winner: the move must beat the other machine's copy under the old name.
        return { ...p, agent: p.agent === from ? to : p.agent, scope: p.scope === from ? to : p.scope, updatedAt: at }
      })
      const entry = f.agents[from]
      if (!moved && entry === undefined) return null
      const { [from]: _gone, ...rest } = f.agents
      return { ...f, proposals, agents: entry === undefined ? f.agents : { ...rest, [to]: entry } }
    })
  }

  /** Drops what only matters while the agent exists: its pending proposals and its entry. Decided ones stay for dedupe. */
  async forgetAgents(names: string[]): Promise<void> {
    const gone = new Set(names)
    await this.mutate((f) => {
      const proposals = f.proposals.filter((p) => !(p.status === 'pending' && gone.has(p.agent)))
      const kept = Object.entries(f.agents).filter(([n]) => !gone.has(n))
      if (proposals.length === f.proposals.length && kept.length === Object.keys(f.agents).length) return null
      return { ...f, proposals, agents: Object.fromEntries(kept) }
    })
  }

  /** Names with a pending proposal or a switch entry, from the last file read or written (empty before the first read). */
  agents(): string[] {
    const names = new Set(Object.keys(this.mem.agents))
    for (const p of this.mem.proposals) if (p.status === 'pending') names.add(p.agent)
    return [...names]
  }

  /** ENOENT: empty. A file that is not ours is kept aside and the store starts empty. Any other read error throws, memory unchanged. */
  private async load(): Promise<CoachFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      this.mem = emptyCoachFile()
      return this.mem
    }
    const file = parse(raw)
    if (file === null) {
      // The next write would replace it: keep it, so dismissals and undo data are not lost to a stray edit.
      const aside = `${this.path}.bad-${this.now()}`
      await fs.rename(this.path, aside)
      await fs.chmod(aside, 0o600).catch(() => undefined)
      console.error('coach.json is not valid: moved aside')
      this.mem = emptyCoachFile()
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
