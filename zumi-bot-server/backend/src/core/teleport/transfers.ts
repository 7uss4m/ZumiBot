import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { TELEPORT_CAPS, type TeleportMark, type TeleportProblem } from '@zumibot/shared/teleport'
import { DISK_MARGIN, freeBytes } from '../backup/unpackBackup'
import { writeFileAtomic } from '../fsutil'
import type { Placed } from './place'

/**
 * push: the driver sends a chat out. take: the owner receives it.
 * pull: the driver collects a chat. give: the owner packs it.
 */
export type TransferKind = 'push' | 'take' | 'pull' | 'give'
/**
 * push: packing, committed (the commit may have reached the owner). take: receiving, placing.
 * pull: receiving, claiming (asking the owner to let go), placing (it has: it never unlocks alone now), ack, release (nothing placed: the owner must be told).
 * give: packing, ready, claimed. All: done, cancelled.
 */
export type TransferPhase =
  'packing' | 'committed' | 'receiving' | 'claiming' | 'placing' | 'ack' | 'release' | 'ready' | 'claimed' | 'done' | 'cancelled'

export interface Transfer {
  id: string
  kind: TransferKind
  /** Our own record of the other server: an outbound id for the driver's kinds, an inbound one for the owner's. */
  peer: string
  chatId: string
  phase: TransferPhase
  at: number
  /** The chat's mark before this transfer locked it, put back when it is given up. */
  prev: TeleportMark | null
  sha256?: string
  /** The matched folder on the receiving side. */
  folder?: string | null
  ignored?: string[]
  /** Set once the files are in place, so a restart goes on with the chat instead of placing them again. */
  placed?: Placed
  /** The mark of the copy this one replaces (null: it was unlocked), kept since replacing it writes a new one. */
  held?: TeleportMark | null
  /** There was no copy here, so a failed arrival leaves none. */
  fresh?: true
  problem?: TeleportProblem
}

const ID = /^[A-Za-z0-9-]{1,64}$/
const FINAL: readonly TransferPhase[] = ['done', 'cancelled']
export const isFinal = (t: Pick<Transfer, 'phase'>): boolean => FINAL.includes(t.phase)
// A finished transfer still answers for its id this long, so the other side can learn how it ended.
const KEEP_MS = 30 * 24 * 3600_000

/**
 * The transfers on disk: <dir>/<id>/record.json and the package's bytes (`body`). The record is written before every step
 * whose answer may be lost, so a restart knows what the other side may believe. One queue per area keeps changes in order.
 */
export class Transfers {
  private readonly all = new Map<string, Transfer>()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: { dir: string; now(): number; log(line: string): void; free?: (dir: string) => Promise<number> }) {}

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(fn)
    this.tail = p.catch(() => {})
    return p
  }

  get dir(): string {
    return this.d.dir
  }

  body(id: string): string {
    return join(this.d.dir, id, 'body')
  }

  stage(id: string): string {
    return join(this.d.dir, id, 'stage')
  }

  get(id: string): Transfer | null {
    return this.all.get(id) ?? null
  }

  list(): Transfer[] {
    return [...this.all.values()]
  }

  /** The chat's running transfer. */
  ofChat(chatId: string): Transfer | null {
    return this.list().find((t) => t.chatId === chatId && !isFinal(t)) ?? null
  }

  private async write(t: Transfer): Promise<void> {
    await writeFileAtomic(join(this.d.dir, t.id, 'record.json'), JSON.stringify(t), 0o600)
    this.all.set(t.id, t)
  }

  create(t: Omit<Transfer, 'at'>): Promise<Transfer> {
    return this.run(async () => {
      if (!ID.test(t.id) || this.all.has(t.id)) throw new Error('Transfer already exists')
      await mkdir(join(this.d.dir, t.id), { recursive: true, mode: 0o700 })
      const made = { ...t, at: this.d.now() }
      await this.write(made)
      return made
    })
  }

  /** Null when `from` is given and the transfer is in none of those phases: whoever changed it first won. */
  update(id: string, patch: Partial<Omit<Transfer, 'id' | 'kind' | 'peer'>>, from?: readonly TransferPhase[]): Promise<Transfer | null> {
    return this.run(async () => {
      const cur = this.all.get(id)
      if (!cur || (from && !from.includes(cur.phase))) return null
      const next = { ...cur, ...patch, at: this.d.now() }
      await this.write(next)
      if (isFinal(next)) await this.clean(id)
      return next
    })
  }

  private async clean(id: string): Promise<void> {
    await rm(this.body(id), { force: true })
    await rm(this.stage(id), { recursive: true, force: true })
  }

  drop(id: string): Promise<void> {
    return this.run(async () => {
      this.all.delete(id)
      await rm(join(this.d.dir, id), { recursive: true, force: true })
    })
  }

  async size(id: string): Promise<number> {
    return stat(this.body(id)).then(
      (s) => s.size,
      () => 0
    )
  }

  /** Room for a package of this size, twice: the bytes and what they unpack to. */
  async fits(bytes: number): Promise<boolean> {
    await mkdir(this.d.dir, { recursive: true, mode: 0o700 })
    return (await (this.d.free ?? freeBytes)(this.d.dir)) >= bytes * 2 + DISK_MARGIN
  }

  /** Adds a piece at `offset`. Anything but the current end changes nothing and answers with the end. */
  append(id: string, offset: number, piece: Uint8Array): Promise<{ ok: boolean; size: number }> {
    return this.run(async () => {
      const t = this.all.get(id)
      const size = await this.size(id)
      if (!t || t.phase !== 'receiving' || offset !== size) return { ok: false, size }
      const f = await open(this.body(id), 'a', 0o600)
      try {
        await f.writeFile(piece)
        await f.sync()
      } finally {
        await f.close()
      }
      this.all.set(id, { ...t, at: this.d.now() })
      return { ok: true, size: size + piece.byteLength }
    })
  }

  async piece(id: string, offset: number): Promise<Buffer> {
    const f = await open(this.body(id), 'r')
    try {
      const b = Buffer.alloc(TELEPORT_CAPS.partBytes)
      const { bytesRead } = await f.read(b, 0, b.length, offset)
      const t = this.all.get(id)
      if (t) this.all.set(id, { ...t, at: this.d.now() })
      return b.subarray(0, bytesRead)
    } finally {
      await f.close()
    }
  }

  async verify(id: string, sha256: string): Promise<boolean> {
    const hash = createHash('sha256')
    try {
      for await (const chunk of createReadStream(this.body(id))) hash.update(chunk as Buffer)
    } catch {
      return false
    }
    return hash.digest('hex') === sha256
  }

  /** Reads the records back and removes what no transfer owns. A folder whose files may be half changed is kept and named once. */
  load(): Promise<void> {
    return this.run(async () => {
      await mkdir(this.d.dir, { recursive: true, mode: 0o700 })
      for (const name of await readdir(this.d.dir)) {
        const path = join(this.d.dir, name)
        const t = ID.test(name) ? await readRecord(join(path, 'record.json')) : null
        if (t && t.id === name && !(isFinal(t) && this.d.now() - t.at > KEEP_MS)) {
          this.all.set(name, t)
          await rm(this.stage(name), { recursive: true, force: true })
          continue
        }
        const recovery = await lstat(join(path, 'recovery.json')).catch(() => null)
        if (recovery?.isFile()) {
          this.d.log(`teleport: a move stopped while changing a folder; its recovery data is kept in teleport/${name}`)
          continue
        }
        await rm(path, { recursive: true, force: true })
      }
    })
  }
}

async function readRecord(file: string): Promise<Transfer | null> {
  try {
    const t = JSON.parse(await readFile(file, 'utf8')) as Transfer
    return typeof t.id === 'string' && typeof t.phase === 'string' && typeof t.chatId === 'string' ? t : null
  } catch {
    return null
  }
}
