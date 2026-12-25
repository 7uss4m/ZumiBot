import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { WEB_PICK_CAPS, type WebPickBrowser, type WebPickView } from '@zumibot/shared/webPick'
import { writeFileAtomic } from '../fsutil'

interface BrowserRec extends WebPickBrowser {
  tokenHash: string
}

export type WebPickRefusal = 'codes' | 'browsers'
export class WebPickStoreError extends Error {
  constructor(readonly code: WebPickRefusal) {
    super(`web pick store: ${code}`)
  }
}

const HASH_RE = /^[0-9a-f]{64}$/
const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest()
const same = (hex: string, want: Buffer): boolean => timingSafeEqual(Buffer.from(hex, 'hex'), want)
// A use rewrites the file at most this often.
const USED_WRITE_MS = 60_000

function readBrowser(x: unknown): BrowserRec | null {
  const r = x as Partial<BrowserRec> | null
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.name !== 'string') return null
  if (typeof r.tokenHash !== 'string' || !HASH_RE.test(r.tokenHash)) return null
  return {
    id: r.id,
    name: r.name,
    tokenHash: r.tokenHash,
    addedAt: typeof r.addedAt === 'number' ? r.addedAt : 0,
    lastUsedAt: typeof r.lastUsedAt === 'number' ? r.lastUsedAt : null
  }
}

/**
 * web-pick.json (0600): the user's Chromes that may send picks, each with its token's sha256 only. Per machine, never synced or
 * backed up. Pair codes live in memory: a restart drops them and the user makes another.
 */
export class WebPickStore {
  private list: BrowserRec[] | null = null
  private codes: { hash: string; expiresAt: number }[] = []
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly d: { file: string; now?: () => number; changed?(view: WebPickView): void }) {
    this.now = d.now ?? Date.now
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  flush(): Promise<void> {
    return this.queue.then(() => undefined)
  }

  private async load(): Promise<BrowserRec[]> {
    if (this.list) return this.list
    let raw: string
    try {
      raw = await fs.readFile(this.d.file, 'utf8')
    } catch (e) {
      // Any other error must not lead to overwriting real pairings.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      return (this.list = [])
    }
    try {
      const j = JSON.parse(raw) as { v?: unknown; browsers?: unknown }
      if (j.v === 1 && Array.isArray(j.browsers)) return (this.list = j.browsers.map(readBrowser).filter((b): b is BrowserRec => !!b))
    } catch {
      // Moved aside below.
    }
    await fs.rename(this.d.file, `${this.d.file}.bad`).catch(() => undefined)
    return (this.list = [])
  }

  // Written before it becomes the state, so a revoked browser is never revoked in memory only.
  private async save(next: BrowserRec[]): Promise<void> {
    await writeFileAtomic(this.d.file, JSON.stringify({ v: 1, browsers: next }, null, 2), 0o600)
    this.list = next
  }

  private viewOf(list: BrowserRec[]): WebPickView {
    return { browsers: list.map(({ tokenHash: _h, ...b }) => ({ ...b })) }
  }

  view(): Promise<WebPickView> {
    return this.run(async () => this.viewOf(await this.load()))
  }

  /** A one-time code's secret; only its hash is kept. */
  code(): Promise<{ secret: string; expiresAt: number }> {
    return this.run(async () => {
      const t = this.now()
      this.codes = this.codes.filter((c) => c.expiresAt > t)
      if ((await this.load()).length >= WEB_PICK_CAPS.browsers) throw new WebPickStoreError('browsers')
      if (this.codes.length >= WEB_PICK_CAPS.codes) throw new WebPickStoreError('codes')
      const secret = randomBytes(32).toString('base64url')
      const expiresAt = t + WEB_PICK_CAPS.codeMs
      this.codes.push({ hash: sha256(secret).toString('hex'), expiresAt })
      return { secret, expiresAt }
    })
  }

  /** Burns the code and answers the new browser's token, shown this once. Null for an unknown, used or expired code. */
  redeem(secret: string, name: string): Promise<{ token: string } | null> {
    return this.run(async () => {
      const want = sha256(secret)
      const t = this.now()
      const hit = this.codes.filter((c) => same(c.hash, want))[0]
      const list = await this.load()
      if (!hit || hit.expiresAt <= t || list.length >= WEB_PICK_CAPS.browsers) return null
      const token = randomBytes(32).toString('base64url')
      await this.save([...list, { id: randomUUID(), name, tokenHash: sha256(token).toString('hex'), addedAt: t, lastUsedAt: null }])
      this.codes = this.codes.filter((c) => c !== hit)
      this.d.changed?.(this.viewOf(this.list!))
      return { token }
    })
  }

  byToken(token: string): Promise<WebPickBrowser | null> {
    return this.run(async () => {
      const want = sha256(token)
      const list = await this.load()
      const hit = list.filter((b) => same(b.tokenHash, want))[0]
      if (!hit) return null
      const t = this.now()
      if (hit.lastUsedAt === null || t - hit.lastUsedAt >= USED_WRITE_MS) {
        // Best effort: a full disk must not refuse a paired browser.
        await this.save(list.map((b) => (b === hit ? { ...b, lastUsedAt: t } : b))).catch(() => undefined)
      }
      return { id: hit.id, name: hit.name, addedAt: hit.addedAt, lastUsedAt: t }
    })
  }

  /** Revokes at once: the browser's next call is refused. */
  remove(id: string): Promise<WebPickView> {
    return this.run(async () => {
      const list = await this.load()
      if (list.some((b) => b.id === id)) {
        await this.save(list.filter((b) => b.id !== id))
        this.d.changed?.(this.viewOf(this.list!))
      }
      return this.viewOf(this.list!)
    })
  }
}
