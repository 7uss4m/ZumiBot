import { promises as fs } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isShareLink, SHARE_MAX, SHARE_TTL_MS, type ShareLink, type ShareTtl } from '@zumibot/shared/share'
import { writeFileAtomic } from '../fsutil'

export const SHARES_FILE = 'shares.json'
export const SHARES_DIR = 'shares'

interface Opts {
  now?: () => number
  log?: (line: string) => void
}

export interface NewShare {
  chatId: string
  item: string | null
  steps: boolean
  title: string
  ttl: ShareTtl
  html: string // the page, rendered once: later messages never reach a link already sent
}

/**
 * `shares.json` (the links) and `shares/<id>.html` (each link's page, frozen when shared). In memory first, written in
 * order. An expired link is dropped with its page at the next sweep; until then it already answers 404.
 */
export class ShareStore {
  private links = new Map<string, ShareLink>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly file: string
  private readonly dir: string

  constructor(dataDir: string, o: Opts = {}) {
    this.file = join(dataDir, SHARES_FILE)
    this.dir = join(dataDir, SHARES_DIR)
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
      for (const v of body.items) if (isShareLink(v)) this.links.set(v.id, v)
    } catch {
      // Read as empty: every link stops working, which is the safe way for a share to fail. Never log its content.
      this.log('shares: file was not readable, every link is off')
      this.links = new Map()
    }
  }

  /** Live links, newest first; `chatId` narrows them to one chat. */
  list(chatId?: string): ShareLink[] {
    const now = this.now()
    return [...this.links.values()]
      .filter((l) => l.expiresAt > now && (chatId === undefined || l.chatId === chatId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((l) => ({ ...l }))
  }

  async create(s: NewShare): Promise<ShareLink> {
    await this.sweep()
    if (this.links.size >= SHARE_MAX) throw new Error(`At most ${SHARE_MAX} share links. Revoke some first.`)
    const now = this.now()
    const link: ShareLink = {
      id: randomUUID(),
      token: randomBytes(32).toString('base64url'),
      chatId: s.chatId,
      item: s.item,
      steps: s.steps,
      title: s.title,
      createdAt: now,
      expiresAt: now + SHARE_TTL_MS[s.ttl]
    }
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    // The page first: a link in the file always has its page.
    await writeFileAtomic(this.pagePath(link.id), s.html, 0o600)
    this.links.set(link.id, link)
    await this.write()
    return { ...link }
  }

  /** False when there was no such link. */
  async revoke(id: string): Promise<boolean> {
    if (!this.links.delete(id)) return false
    // The file first: once it is written the link is off even if the page cannot be removed.
    await this.write()
    await fs.rm(this.pagePath(id), { force: true })
    return true
  }

  /** Every link of a chat goes (the chat was deleted). */
  async revokeChat(chatId: string): Promise<number> {
    const ids = [...this.links.values()].filter((l) => l.chatId === chatId).map((l) => l.id)
    if (ids.length === 0) return 0
    for (const id of ids) this.links.delete(id)
    await this.write()
    await Promise.all(ids.map((id) => fs.rm(this.pagePath(id), { force: true })))
    return ids.length
  }

  /** The live link a token opens, or null. */
  find(token: string): ShareLink | null {
    const now = this.now()
    for (const l of this.links.values()) if (l.token === token) return l.expiresAt > now ? { ...l } : null
    return null
  }

  /** The page of a live link; null once it is gone. */
  async page(token: string): Promise<string | null> {
    const l = this.find(token)
    if (l === null) return null
    try {
      return await fs.readFile(this.pagePath(l.id), 'utf8')
    } catch {
      return null
    }
  }

  /** Drops expired links and their pages, and any page left without a link. */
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

  private pagePath(id: string): string {
    return join(this.dir, `${id}.html`)
  }

  private write(): Promise<void> {
    const body = JSON.stringify({ v: 1, items: [...this.links.values()] })
    const next = this.queue.then(() => writeFileAtomic(this.file, body, 0o600))
    this.queue = next.catch(() => undefined)
    return next
  }
}
