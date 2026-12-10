import { promises as fs } from 'node:fs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { INVITE_MAX, isInvite, isLive, type Invite } from '@zumibot/shared/invite'
import { writeFileAtomic } from '../fsutil'

export const INVITES_FILE = 'invites.json'

// A revoked invite stays on file this long, so the owner's list can still explain why a guest was cut off.
const REVOKED_KEEP_MS = 24 * 60 * 60 * 1000

interface Opts {
  now?: () => number
  log?: (line: string) => void
}

type NewInvite = Omit<Invite, 'id' | 'tokenHash' | 'createdAt' | 'spentUsd'>

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

/**
 * `invites.json`: one entry per invite link, holding only the sha256 of its token (the token itself is shown once, at
 * create). In memory first, written in order. An expired or revoked invite already answers null; the sweep drops it.
 */
export class InviteStore {
  private invites = new Map<string, Invite>()
  private byHash = new Map<string, string>() // tokenHash -> id
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly file: string

  constructor(dataDir: string, o: Opts = {}) {
    this.file = join(dataDir, INVITES_FILE)
    this.now = o.now ?? Date.now
    this.log = o.log ?? (() => undefined)
  }

  async load(): Promise<void> {
    this.reset([])
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    try {
      const body = JSON.parse(raw) as { items?: unknown }
      if (!Array.isArray(body.items)) throw new Error('bad shape')
      this.reset(body.items.filter(isInvite))
    } catch {
      // Read as empty: every invite stops working, which is the safe way for access to fail. Never log its content.
      this.log('invites: file was not readable, every invite is off')
      this.reset([])
    }
  }

  async create(i: NewInvite): Promise<{ invite: Invite; token: string }> {
    await this.sweep()
    const now = this.now()
    if (this.live(now).length >= INVITE_MAX) throw new Error(`Too many live invites (${INVITE_MAX})`)
    const token = randomBytes(32).toString('base64url')
    const invite: Invite = { ...i, id: randomUUID(), tokenHash: hashToken(token), createdAt: now, spentUsd: 0 }
    this.put(invite)
    await this.write()
    return { invite: { ...invite }, token }
  }

  /** The live invite a token opens, or null. */
  byToken(token: string): Invite | null {
    const id = this.byHash.get(hashToken(token))
    return id === undefined ? null : this.get(id)
  }

  get(id: string): Invite | null {
    const inv = this.invites.get(id)
    return inv !== undefined && isLive(inv, this.now()) ? { ...inv } : null
  }

  /** Live invites, newest first. */
  list(): Invite[] {
    return this.live(this.now())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((i) => ({ ...i }))
  }

  /** False when there was no live invite with that id. */
  async revoke(id: string): Promise<boolean> {
    return (await this.revokeWhere((i) => i.id === id)).length > 0
  }

  /** Revokes every live invite `pred` accepts; returns their ids. */
  async revokeWhere(pred: (i: Invite) => boolean): Promise<string[]> {
    const now = this.now()
    const hit = this.live(now).filter((i) => pred({ ...i }))
    if (hit.length === 0) return []
    for (const i of hit) i.revokedAt = now
    await this.write()
    return hit.map((i) => i.id)
  }

  /** Adds a turn's cost to a live invite's spend; null when it is not live. */
  async addSpend(id: string, usd: number): Promise<Invite | null> {
    const inv = this.invites.get(id)
    if (inv === undefined || !isLive(inv, this.now())) return null
    // A NaN or negative amount would write a spentUsd that fails isInvite and drops the invite on the next load.
    if (Number.isFinite(usd) && usd > 0) {
      inv.spentUsd += usd
      await this.write()
    }
    return { ...inv }
  }

  /** Drops expired invites, and revoked ones once they are a day old. */
  async sweep(): Promise<void> {
    const now = this.now()
    const gone = [...this.invites.values()].filter(
      (i) => i.expiresAt <= now || (i.revokedAt !== undefined && i.revokedAt + REVOKED_KEEP_MS <= now)
    )
    if (gone.length === 0) return
    for (const i of gone) this.drop(i)
    await this.write()
  }

  private live(now: number): Invite[] {
    return [...this.invites.values()].filter((i) => isLive(i, now))
  }

  private reset(items: Invite[]): void {
    this.invites = new Map()
    this.byHash = new Map()
    for (const i of items) this.put(i)
  }

  private put(i: Invite): void {
    this.invites.set(i.id, i)
    this.byHash.set(i.tokenHash, i.id)
  }

  private drop(i: Invite): void {
    this.invites.delete(i.id)
    this.byHash.delete(i.tokenHash)
  }

  private write(): Promise<void> {
    const body = JSON.stringify({ v: 1, items: [...this.invites.values()] })
    const next = this.queue.then(() => writeFileAtomic(this.file, body, 0o600))
    this.queue = next.catch(() => undefined)
    return next
  }
}
