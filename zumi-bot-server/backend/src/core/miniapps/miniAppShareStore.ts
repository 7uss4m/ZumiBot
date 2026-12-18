import { promises as fs } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isMiniAppShareLink, MINIAPP_SHARE_MAX, type MiniAppShareLink } from '@zumibot/shared/miniAppShare'
import { SHARE_TTL_MS, type ShareTtl } from '@zumibot/shared/share'
import { writeFileAtomic } from '../fsutil'

export const MINIAPP_SHARES_FILE = 'miniapp-shares.json'
export const MINIAPP_SHARES_DIR = 'miniapp-shares'

interface Opts {
  now?: () => number
  log?: (line: string) => void
}

export interface NewMiniAppShare {
  appId: string
  title: string
  ttl: ShareTtl
  html: string // the shell document, built once at share time
  reviewedHash: string
  dataFindings: string[]
}

export interface MiniAppShareUpdate {
  html: string
  reviewedHash: string
  dataFindings: string[]
}

/**
 * `miniapp-shares.json` (the links) and `miniapp-shares/<id>.html` (each link's document). In memory first, written in
 * order. An expired link answers nothing at once; the sweep drops it and its document.
 */
export class MiniAppShareStore {
  private links = new Map<string, MiniAppShareLink>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly file: string
  private readonly dir: string

  constructor(dataDir: string, o: Opts = {}) {
    this.file = join(dataDir, MINIAPP_SHARES_FILE)
    this.dir = join(dataDir, MINIAPP_SHARES_DIR)
    this.now = o.now ?? Date.now
    this.log = o.log ?? (() => undefined)
  }

  async load(): Promise<void> {
    this.links = new Map()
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
      for (const v of body.items) if (isMiniAppShareLink(v)) this.links.set(v.id, v)
    } catch {
      // Read as empty: every link stops working, the safe way to fail. Never log its content.
      this.log('miniapp shares: file was not readable, every link is off')
      this.links = new Map()
    }
  }

  /** Live links, newest first; `appId` narrows them to one app. */
  list(appId?: string): MiniAppShareLink[] {
    const now = this.now()
    return [...this.links.values()]
      .filter((l) => l.expiresAt > now && (appId === undefined || l.appId === appId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(copy)
  }

  async create(s: NewMiniAppShare): Promise<MiniAppShareLink> {
    await this.sweep()
    if (this.links.size >= MINIAPP_SHARE_MAX) throw new Error(`At most ${MINIAPP_SHARE_MAX} shared app links. Revoke some first.`)
    const now = this.now()
    const link: MiniAppShareLink = {
      id: randomUUID(),
      token: randomBytes(32).toString('base64url'),
      appId: s.appId,
      title: s.title,
      createdAt: now,
      expiresAt: now + SHARE_TTL_MS[s.ttl],
      paused: null,
      reviewedHash: s.reviewedHash,
      dataFindings: [...s.dataFindings]
    }
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    // The document first: a link in the file always has its document.
    await writeFileAtomic(this.docPath(link.id), s.html, 0o600)
    this.links.set(link.id, link)
    await this.write()
    return copy(link)
  }

  /** False when there was no such link. */
  async revoke(id: string): Promise<boolean> {
    if (!this.links.delete(id)) return false
    // The file first: once written the link is off even if the document cannot be removed.
    await this.write()
    await fs.rm(this.docPath(id), { force: true })
    return true
  }

  /** Every link of an app goes (the app was deleted). */
  async revokeApp(appId: string): Promise<number> {
    const ids = [...this.links.values()].filter((l) => l.appId === appId).map((l) => l.id)
    if (ids.length === 0) return 0
    for (const id of ids) this.links.delete(id)
    await this.write()
    await Promise.all(ids.map((id) => fs.rm(this.docPath(id), { force: true })))
    return ids.length
  }

  /** The live link a token opens (paused or not), or null. */
  find(token: string): MiniAppShareLink | null {
    const now = this.now()
    for (const l of this.links.values()) if (l.token === token) return l.expiresAt > now ? copy(l) : null
    return null
  }

  /** The document of a live link; null once it is gone or paused for changed code. */
  async doc(token: string): Promise<string | null> {
    const l = this.find(token)
    if (l === null || l.paused === 'code') return null
    try {
      return await fs.readFile(this.docPath(l.id), 'utf8')
    } catch {
      return null
    }
  }

  /** Marks every link of an app; no-op when it has none. */
  async setPaused(appId: string, paused: null | 'code' | 'data'): Promise<void> {
    let changed = false
    for (const l of this.links.values()) {
      if (l.appId === appId && l.paused !== paused) {
        l.paused = paused
        changed = true
      }
    }
    if (changed) await this.write()
  }

  /** Marks one link (a link just made or resumed found stale); false when it is gone. */
  async pauseLink(id: string, paused: 'code' | 'data'): Promise<boolean> {
    const l = this.links.get(id)
    if (l === undefined) return false
    if (l.paused !== paused) {
      l.paused = paused
      await this.write()
    }
    return true
  }

  /**
   * New high-severity data findings arrived: pauses (for data) each link of the app that has not accepted all of `highFps`.
   * A link already paused for code stays so. Returns how many links it paused.
   */
  async pauseData(appId: string, highFps: string[]): Promise<number> {
    let n = 0
    for (const l of this.links.values()) {
      if (l.appId !== appId || l.paused !== null || l.expiresAt <= this.now()) continue
      if (highFps.some((f) => !l.dataFindings.includes(f))) {
        l.paused = 'data'
        n++
      }
    }
    if (n > 0) await this.write()
    return n
  }

  /** The owner accepted the current data: every link of the app adopts `fps` and a data pause ends (a code pause stays). */
  async resumeData(appId: string, fps: string[]): Promise<void> {
    let changed = false
    for (const l of this.links.values()) {
      if (l.appId !== appId) continue
      l.dataFindings = [...fps]
      if (l.paused === 'data') l.paused = null
      changed = true
    }
    if (changed) await this.write()
  }

  /** Re-reviewed: new document, new hash, no pause. Null when the link is gone. */
  async resume(id: string, u: MiniAppShareUpdate): Promise<MiniAppShareLink | null> {
    const l = this.links.get(id)
    if (l === undefined || l.expiresAt <= this.now()) return null
    // Document first, so a resumed link never serves the old one.
    await writeFileAtomic(this.docPath(id), u.html, 0o600)
    l.paused = null
    l.reviewedHash = u.reviewedHash
    l.dataFindings = [...u.dataFindings]
    await this.write()
    return copy(l)
  }

  /** Drops expired links and their documents, and any document left without a link. */
  async sweep(): Promise<void> {
    const now = this.now()
    const gone = [...this.links.values()].filter((l) => l.expiresAt <= now).map((l) => l.id)
    for (const id of gone) this.links.delete(id)
    if (gone.length > 0) await this.write()
    let names: string[] = []
    try {
      names = await fs.readdir(this.dir)
    } catch {
      return
    }
    await Promise.all(
      names.filter((n) => n.endsWith('.html') && !this.links.has(n.slice(0, -5))).map((n) => fs.rm(join(this.dir, n), { force: true }))
    )
  }

  private docPath(id: string): string {
    return join(this.dir, `${id}.html`)
  }

  private write(): Promise<void> {
    const body = JSON.stringify({ v: 1, items: [...this.links.values()] })
    const next = this.queue.then(() => writeFileAtomic(this.file, body, 0o600))
    this.queue = next.catch(() => undefined)
    return next
  }
}

function copy(l: MiniAppShareLink): MiniAppShareLink {
  return { ...l, dataFindings: [...l.dataFindings] }
}
