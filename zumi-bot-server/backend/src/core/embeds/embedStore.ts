import { promises as fs } from 'node:fs'
import type { Embed, EmbedInput } from '@zumibot/shared/embeds'
import { writeFileAtomic } from '../fsutil'

export interface EmbedStoreDeps {
  file: string
  now(): number
  newId(): string
  /** A fresh public key: `pk_` + 22 url-safe chars. */
  randomKey(): string
}

interface EmbedsFile {
  v: 1
  embeds: Embed[]
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// Only the shape the store relies on; the owner fields were checked by parseEmbedInput when written.
const isEmbed = (v: unknown): v is Embed =>
  isRec(v) &&
  typeof v.id === 'string' &&
  typeof v.publicKey === 'string' &&
  typeof v.agent === 'string' &&
  typeof v.enabled === 'boolean' &&
  Array.isArray(v.origins)

/** Website embeds, kept in embeds.json. Reads are synchronous after `load`; writes go one at a time. */
export class EmbedStore {
  private embeds: Embed[] = []
  private queue: Promise<unknown> = Promise.resolve()
  private listeners = new Set<(e: Embed | null, id: string) => void>()

  constructor(private readonly o: EmbedStoreDeps) {}

  async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.o.file, 'utf8')
    } catch (e) {
      // Only a missing file is a new store; any other error must not lead to overwriting real embeds.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return void (this.embeds = [])
      throw e
    }
    try {
      const j = JSON.parse(raw) as unknown
      this.embeds = isRec(j) && Array.isArray(j.embeds) ? j.embeds.filter(isEmbed) : []
    } catch {
      // Unreadable: start empty, but leave the file alone until the first write replaces it.
      this.embeds = []
    }
  }

  list(): Embed[] {
    return this.embeds.map((e) => ({ ...e }))
  }

  get(id: string): Embed | null {
    const e = this.embeds.find((x) => x.id === id)
    return e ? { ...e } : null
  }

  byKey(publicKey: string): Embed | null {
    const e = this.embeds.find((x) => x.publicKey === publicKey)
    return e ? { ...e } : null
  }

  create(input: EmbedInput): Promise<Embed> {
    return this.edit((all) => {
      const e: Embed = { ...input, id: this.o.newId(), publicKey: this.o.randomKey(), createdAt: this.o.now() }
      all.push(e)
      return { out: e, changed: [e] }
    })
  }

  update(id: string, input: EmbedInput): Promise<Embed> {
    return this.edit((all) => {
      const i = this.index(all, id)
      const old = all[i]!
      // Choosing an agent again is what lifts agentMissing; the input's `enabled` then decides whether it runs.
      const e: Embed = { ...input, id: old.id, publicKey: old.publicKey, createdAt: old.createdAt }
      all[i] = e
      return { out: e, changed: [e] }
    })
  }

  rotateKey(id: string): Promise<Embed> {
    return this.edit((all) => {
      const i = this.index(all, id)
      const e: Embed = { ...all[i]!, publicKey: this.o.randomKey() }
      all[i] = e
      return { out: e, changed: [e] }
    })
  }

  remove(id: string): Promise<void> {
    return this.edit((all) => {
      const i = all.findIndex((x) => x.id === id)
      if (i < 0) return { out: undefined, changed: [], save: false }
      all.splice(i, 1)
      return { out: undefined, gone: [id] }
    })
  }

  /** Follows an agent rename. Returns how many embeds moved. */
  renameAgent(from: string, to: string): Promise<number> {
    return this.edit((all) => {
      const changed: Embed[] = []
      all.forEach((x, i) => {
        if (x.agent !== from) return
        all[i] = { ...x, agent: to }
        changed.push(all[i]!)
      })
      return { out: changed.length, changed, save: changed.length > 0 }
    })
  }

  /** The agent was deleted: its embeds go off until another agent is chosen. Returns how many were hit. */
  markAgentMissing(agent: string): Promise<number> {
    return this.edit((all) => {
      const changed: Embed[] = []
      all.forEach((x, i) => {
        if (x.agent !== agent) return
        all[i] = { ...x, enabled: false, agentMissing: true }
        changed.push(all[i]!)
      })
      return { out: changed.length, changed, save: changed.length > 0 }
    })
  }

  /** Runs after each saved change: the embed, or null with the id when it was removed. Returns the unsubscribe. */
  onChange(fn: (e: Embed | null, id: string) => void): () => void {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private index(all: Embed[], id: string): number {
    const i = all.findIndex((x) => x.id === id)
    if (i < 0) throw new Error('embed not found')
    return i
  }

  /**
   * Changes a copy, writes it, and only then makes it the state, so a failed write leaves memory equal to the disk.
   * Edits run one at a time: each reads the state the one before it left.
   */
  private edit<T>(fn: (all: Embed[]) => { out: T; changed?: Embed[]; gone?: string[]; save?: boolean }): Promise<T> {
    const run = async (): Promise<T> => {
      const draft = this.embeds.map((e) => ({ ...e }))
      const r = fn(draft)
      if (r.save === false) return r.out
      const file: EmbedsFile = { v: 1, embeds: draft }
      await writeFileAtomic(this.o.file, JSON.stringify(file, null, 2), 0o600)
      this.embeds = draft
      for (const e of r.changed ?? []) this.emit(e, e.id)
      for (const id of r.gone ?? []) this.emit(null, id)
      return r.out
    }
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }

  private emit(e: Embed | null, id: string): void {
    for (const fn of this.listeners) {
      try {
        fn(e, id)
      } catch {
        /* a listener must not undo a saved change */
      }
    }
  }
}
