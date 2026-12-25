import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { PICK_UNSENT_MS, type PickBox, type PickNote, type PickRole, type PickShotState } from '@zumibot/shared/picks'
import { ID_RE } from '../attachments/attachmentStore'
import { writeFileAtomic } from '../fsutil'

/** One element the user picked in the Browser panel. Page text (`html`, `style`) stays here; the prompt gets a frozen block at send. */
export interface PickRecord {
  id: string
  chatId: string
  profileId: string
  agent: string
  url: string
  title: string
  label: string
  selectors: string[]
  box: PickBox
  html: string
  style: Record<string, string>
  createdAt: number
  messageId?: string
  messageText?: string
  role?: PickRole
  /** Picked in the user's own Chrome: ZumiBot's browser is not signed in there, so it is never shot again and has no card. */
  own?: true
  /** The user left the picture out: no before-shot exists. */
  withheld?: true
  after?: { state: PickShotState; notes: PickNote[]; error?: string; at?: number }
}

const UNSAFE = 'unsafe_path'

/** Pick records, one file per chat: <root>/<chatId>/picks.json. Same root as the shots, so removing the chat removes them. */
export class PickStore {
  constructor(private readonly root: string) {}

  async add(r: PickRecord): Promise<void> {
    if (typeof r.chatId !== 'string' || !ID_RE.test(r.chatId)) throw new Error('invalid_chat')
    const dir = join(this.root, r.chatId)
    await this.serial(r.chatId, async () => {
      if (await this.unsafe(r.chatId)) throw new Error(UNSAFE)
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      await fs.chmod(dir, 0o700)
      const all = await this.read(r.chatId)
      await this.write(r.chatId, [...all.filter((x) => x.id !== r.id), r])
    })
  }

  async get(chatId: string, id: string): Promise<PickRecord | null> {
    return (await this.list(chatId)).find((r) => r.id === id) ?? null
  }

  async list(chatId: string): Promise<PickRecord[]> {
    if (typeof chatId !== 'string' || !ID_RE.test(chatId)) return []
    // Queued behind a write of the same chat, so a read never sees a half-finished change.
    return this.serial(chatId, () => this.read(chatId))
  }

  /** Null for an unknown record or a chat folder that is gone: a deleted chat is never recreated by a late update. */
  async update(chatId: string, id: string, patch: Partial<PickRecord>): Promise<PickRecord | null> {
    if (typeof chatId !== 'string' || !ID_RE.test(chatId)) return null
    return this.serial(chatId, async () => {
      if (!(await isDir(join(this.root, chatId)))) return null
      const all = await this.read(chatId)
      const at = all.findIndex((r) => r.id === id)
      if (at < 0) return null
      // The key fields are not patchable: a patch can never move a record to another chat or id.
      const next: PickRecord = { ...all[at], ...patch, id, chatId }
      all[at] = next
      try {
        await this.write(chatId, all)
      } catch (err) {
        // The chat was deleted after the check above: the write must not bring its folder back.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
      return next
    })
  }

  /**
   * Patches every record `pick` answers a patch for, in one step (the test and the write cannot be split by another writer).
   * Returns the patched records; nothing for a chat folder that is gone.
   */
  async updateWhere(chatId: string, pick: (r: PickRecord) => Partial<PickRecord> | null): Promise<PickRecord[]> {
    if (typeof chatId !== 'string' || !ID_RE.test(chatId)) return []
    return this.serial(chatId, async () => {
      if (!(await isDir(join(this.root, chatId)))) return []
      const all = await this.read(chatId)
      const changed: PickRecord[] = []
      const next = all.map((r) => {
        const patch = pick(r)
        if (patch === null) return r
        const n: PickRecord = { ...r, ...patch, id: r.id, chatId }
        changed.push(n)
        return n
      })
      if (!changed.length) return []
      try {
        await this.write(chatId, next)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw err
      }
      return changed
    })
  }

  /** Drops one record. Quiet for an unknown one or a chat folder that is gone: nothing is ever recreated. */
  async remove(chatId: string, id: string): Promise<void> {
    if (typeof chatId !== 'string' || !ID_RE.test(chatId)) return
    await this.serial(chatId, async () => {
      if (!(await isDir(join(this.root, chatId)))) return
      const all = await this.read(chatId)
      if (!all.some((r) => r.id === id)) return
      try {
        await this.write(
          chatId,
          all.filter((r) => r.id !== id)
        )
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
    })
  }

  /** Drops records never sent with a message and older than PICK_UNSENT_MS. Returns their ids. */
  async prune(chatId: string, now: number): Promise<string[]> {
    if (typeof chatId !== 'string' || !ID_RE.test(chatId)) return []
    return this.serial(chatId, async () => {
      const all = await this.read(chatId)
      const gone = all.filter((r) => !r.messageId && now - r.createdAt > PICK_UNSENT_MS)
      if (!gone.length) return []
      try {
        await this.write(
          chatId,
          all.filter((r) => !gone.includes(r))
        )
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw err
      }
      return gone.map((r) => r.id)
    })
  }

  // A corrupt or missing file is an empty list: a pick is a convenience, never worth failing a chat over.
  private async read(chatId: string): Promise<PickRecord[]> {
    try {
      // readFile follows links: a link in either place would read a file outside the chat's folder.
      if (await this.unsafe(chatId)) return []
      const parsed: unknown = JSON.parse(await fs.readFile(join(this.root, chatId, 'picks.json'), 'utf8'))
      // One bad entry (a hand edit, a half-synced file) must not brick the whole store.
      return Array.isArray(parsed) ? (parsed.filter((x) => x && typeof x === 'object' && typeof x.id === 'string') as PickRecord[]) : []
    } catch {
      return []
    }
  }

  private async unsafe(chatId: string): Promise<boolean> {
    return (await isLink(join(this.root, chatId))) || (await isLink(join(this.root, chatId, 'picks.json')))
  }

  private async write(chatId: string, all: PickRecord[]): Promise<void> {
    // writeFileAtomic follows a linked target and replaces the real file behind it.
    if (await this.unsafe(chatId)) throw new Error(UNSAFE)
    await writeFileAtomic(join(this.root, chatId, 'picks.json'), JSON.stringify(all), 0o600)
  }

  // Read-modify-write: two parallel calls would both read the old list. One chain per chat, as in BrowserShots.
  private readonly chains = new Map<string, Promise<unknown>>()
  private serial<T>(chatId: string, job: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(chatId) ?? Promise.resolve()).then(job, job)
    const tail = run.catch(() => {})
    this.chains.set(chatId, tail)
    void tail.then(() => {
      if (this.chains.get(chatId) === tail) this.chains.delete(chatId)
    })
    return run
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.lstat(p)).isDirectory()
  } catch {
    return false
  }
}

async function isLink(p: string): Promise<boolean> {
  try {
    return (await fs.lstat(p)).isSymbolicLink()
  } catch {
    return false
  }
}
