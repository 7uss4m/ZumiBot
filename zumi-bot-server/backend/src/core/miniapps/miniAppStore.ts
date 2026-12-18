import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  MINIAPP_APPS_MAX,
  MINIAPP_CODE_MAX,
  MINIAPP_DATA_MAX,
  MINIAPP_ERROR_MAX,
  MINIAPP_REFRESH_HOW_MAX,
  MINIAPP_STATE_MAX,
  MINIAPP_TITLE_MAX,
  type MiniAppDataFeed,
  type MiniAppFormat,
  type MiniAppPinInput,
  type MiniAppTrust,
  type MiniAppUpdateInput,
  type PinnedMiniApp
} from '@zumibot/shared/miniApps'
import { writeFileAtomic } from '../fsutil'

type QueueKey = 'apps' | 'state' | 'data'

/** What a listener (the share service) hears: the code or format changed, or the data feed was written (null = cleared). */
export type MiniAppChange = { appId: string; kind: 'code' } | { appId: string; kind: 'data'; value: unknown }

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const VALID_FORMATS = new Set<MiniAppFormat>(['html', 'jsx', 'tsx'])

function normalizeTitle(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (!trimmed) throw new Error('Mini-app title is required')
  return trimmed.length > MINIAPP_TITLE_MAX ? trimmed.slice(0, MINIAPP_TITLE_MAX) : trimmed
}

function assertFormat(format: MiniAppFormat): void {
  if (!VALID_FORMATS.has(format)) throw new Error(`Unsupported mini-app format: ${String(format)}`)
}

function normalizeHow(raw: string): string {
  const how = raw.trim()
  if (how.length > MINIAPP_REFRESH_HOW_MAX) throw new Error(`Refresh recipe must be at most ${MINIAPP_REFRESH_HOW_MAX} characters`)
  return how
}

function assertCodeSize(code: string): void {
  if (Buffer.byteLength(code, 'utf8') > MINIAPP_CODE_MAX) {
    throw new Error(`Mini-app code exceeds ${MINIAPP_CODE_MAX} bytes`)
  }
}

function normalizeTrust(trust: MiniAppTrust): MiniAppTrust {
  const out: MiniAppTrust = {}
  if (trust.sendPromptChatIds && trust.sendPromptChatIds.length > 0) {
    out.sendPromptChatIds = [...new Set(trust.sendPromptChatIds)]
  }
  if (trust.runWorkflowIds && trust.runWorkflowIds.length > 0) {
    out.runWorkflowIds = [...new Set(trust.runWorkflowIds)]
  }
  if (trust.askChatIds && trust.askChatIds.length > 0) {
    out.askChatIds = [...new Set(trust.askChatIds)]
  }
  return out
}

/** Persistent store for pinned Mini-Apps (`miniapps.json`), per-app state (`miniapps-state/<id>.json`), and agent data feeds (`miniapps-data/<id>.json`). */
export class MiniAppStore {
  private readonly indexFile: string
  private readonly stateDir: string
  private readonly feedDir: string
  private readonly queues: Record<QueueKey, Promise<unknown>> = {
    apps: Promise.resolve(),
    state: Promise.resolve(),
    data: Promise.resolve()
  }

  private listener: ((c: MiniAppChange) => Promise<void> | void) | null = null

  /** One listener, set at wiring; every path (RPC, agent tools, refresh) goes through this store, so all are covered. */
  onChange(cb: (c: MiniAppChange) => Promise<void> | void): void {
    this.listener = cb
  }

  private async emit(c: MiniAppChange): Promise<void> {
    try {
      await this.listener?.(c)
    } catch (err) {
      console.error('miniapps: change listener failed:', err instanceof Error ? err.message : 'error')
    }
  }

  constructor(
    private readonly dataDir: string,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID
  ) {
    this.indexFile = join(dataDir, 'miniapps.json')
    this.stateDir = join(dataDir, 'miniapps-state')
    this.feedDir = join(dataDir, 'miniapps-data')
  }

  private run<T>(key: QueueKey, op: () => Promise<T>): Promise<T> {
    const next = this.queues[key].then(op, op)
    this.queues[key] = next.catch(() => undefined)
    return next
  }

  private stateFile(id: string): string {
    return join(this.stateDir, `${id}.json`)
  }

  private feedFile(id: string): string {
    return join(this.feedDir, `${id}.json`)
  }

  private async readJson<T>(file: string, fallback: T, expectArray: boolean): Promise<T> {
    let text: string
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback
      throw err
    }
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      await fs.rename(file, `${file}.corrupt-${Date.now()}`)
      console.error(`miniapps: ${file} is not valid JSON, moved aside`)
      return fallback
    }
    if (expectArray) return (Array.isArray(value) ? value : fallback) as T
    return value as T
  }

  private async writeApps(apps: PinnedMiniApp[]): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true })
    await writeFileAtomic(this.indexFile, JSON.stringify(apps))
  }

  async list(): Promise<PinnedMiniApp[]> {
    return this.run('apps', () => this.readJson<PinnedMiniApp[]>(this.indexFile, [], true))
  }

  async get(id: string): Promise<PinnedMiniApp | null> {
    return this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      return apps.find((a) => a.id === id) ?? null
    })
  }

  /** Pins an app; `id` keeps one copied from another server's under its own id (an app already there is returned). */
  async pin(input: MiniAppPinInput, id?: string): Promise<PinnedMiniApp> {
    assertFormat(input.format)
    const title = normalizeTitle(input.title)
    assertCodeSize(input.code)
    return this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      const had = id ? apps.find((a) => a.id === id) : undefined
      if (had) return had
      if (apps.length >= MINIAPP_APPS_MAX) {
        throw new Error(`Pinned mini-apps limit (${MINIAPP_APPS_MAX}) reached`)
      }
      const ts = this.now()
      const app: PinnedMiniApp = {
        id: id ?? this.newId(),
        title,
        format: input.format,
        code: input.code,
        chatId: input.chatId ?? null,
        messageId: input.messageId ?? null,
        cwd: input.cwd ?? null,
        ...(input.createdBy ? { createdBy: input.createdBy } : {}),
        ...(input.peer ? { peer: input.peer } : {}),
        trust: {},
        createdAt: ts,
        updatedAt: ts,
        lastOpenedAt: null
      }
      apps.push(app)
      await this.writeApps(apps)
      return app
    })
  }

  async update(id: string, patch: MiniAppUpdateInput): Promise<PinnedMiniApp | null> {
    if (patch.format !== undefined) assertFormat(patch.format)
    const nextTitle = patch.title !== undefined ? normalizeTitle(patch.title) : undefined
    if (patch.code !== undefined) assertCodeSize(patch.code)

    let shareRelevant = false
    const result = await this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      const idx = apps.findIndex((a) => a.id === id)
      if (idx < 0) return null
      const existing = apps[idx]!
      const codeChanged = patch.code !== undefined && patch.code !== existing.code
      shareRelevant = codeChanged || (patch.format !== undefined && patch.format !== existing.format)
      // Any code change invalidates granted bridge permissions so a rewritten app cannot reuse prior trust.
      const trust = codeChanged ? {} : patch.trust !== undefined ? normalizeTrust(patch.trust) : existing.trust
      const updated: PinnedMiniApp = {
        ...existing,
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        ...(patch.format !== undefined ? { format: patch.format } : {}),
        ...(patch.code !== undefined ? { code: patch.code } : {}),
        ...(patch.chatId !== undefined ? { chatId: patch.chatId } : {}),
        ...(patch.messageId !== undefined ? { messageId: patch.messageId } : {}),
        ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
        ...(patch.lastOpenedAt !== undefined ? { lastOpenedAt: patch.lastOpenedAt } : {}),
        ...(patch.refresh !== undefined && patch.refresh !== null ? { refresh: patch.refresh } : {}),
        ...(typeof patch.refreshHow === 'string' ? { refreshHow: normalizeHow(patch.refreshHow) } : {}),
        trust,
        updatedAt: this.now()
      }
      if (patch.refresh === null) delete updated.refresh
      if (patch.refreshHow === null || updated.refreshHow === '') delete updated.refreshHow
      // New code gets a clean slate: the old error was about the old code.
      if (codeChanged) delete updated.lastError
      apps[idx] = updated
      await this.writeApps(apps)
      return updated
    })
    // After the queue, so a listener may read the store; awaited, so links are paused before the caller gets its answer.
    if (result && shareRelevant) await this.emit({ appId: id, kind: 'code' })
    return result
  }

  /**
   * Records (or clears with null) the widget's last error as an open view reported it. No `updatedAt` bump, so a
   * failing widget does not jump to the top of the list; an unchanged message is no write.
   */
  async setError(id: string, message: string | null): Promise<boolean> {
    const text = message === null ? null : message.trim().slice(0, MINIAPP_ERROR_MAX)
    return this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      const idx = apps.findIndex((a) => a.id === id)
      if (idx < 0) return false
      const existing = apps[idx]!
      if ((existing.lastError?.message ?? null) === (text || null)) return true
      const next: PinnedMiniApp = { ...existing }
      if (text) next.lastError = { message: text, at: this.now() }
      else delete next.lastError
      apps[idx] = next
      await this.writeApps(apps)
      return true
    })
  }

  async remove(id: string): Promise<boolean> {
    const removed = await this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      const next = apps.filter((a) => a.id !== id)
      const existed = next.length !== apps.length
      if (existed) await this.writeApps(next)
      // Remove data file inside the same `'apps'` queue so a concurrent `setData` can never leave an orphan file.
      if (SAFE_ID.test(id)) {
        await fs.rm(this.feedFile(id), { force: true })
      }
      return existed
    })
    if (SAFE_ID.test(id)) {
      await this.run('state', () => fs.rm(this.stateFile(id), { force: true }))
    }
    return removed
  }

  /** Clears a dangling `refresh` binding without bumping `updatedAt` (so sidebar sort order is preserved). */
  async clearRefresh(id: string): Promise<PinnedMiniApp | null> {
    return this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      const idx = apps.findIndex((a) => a.id === id)
      if (idx < 0) return null
      const existing = apps[idx]!
      if (existing.refresh === undefined) return existing
      const updated: PinnedMiniApp = { ...existing }
      delete updated.refresh
      apps[idx] = updated
      await this.writeApps(apps)
      return updated
    })
  }

  /** Moves an agent's name in `createdBy.agent` when an agent is renamed. */
  /** The ids of this server's apps already copied to the hub `hub` (docs/architecture/hub.md), so each goes once. */
  async hubCopied(hub: string): Promise<string[]> {
    return this.run('apps', async () => {
      const all = await this.readJson<Record<string, string[]>>(join(this.dataDir, 'miniapps-hub-copies.json'), {}, false)
      return Array.isArray(all[hub]) ? all[hub] : []
    })
  }

  async markHubCopied(hub: string, id: string): Promise<void> {
    await this.run('apps', async () => {
      const file = join(this.dataDir, 'miniapps-hub-copies.json')
      const all = await this.readJson<Record<string, string[]>>(file, {}, false)
      const ids = Array.isArray(all[hub]) ? all[hub] : []
      if (ids.includes(id)) return
      all[hub] = [...ids, id]
      await fs.mkdir(this.dataDir, { recursive: true })
      await writeFileAtomic(file, JSON.stringify(all))
    })
  }

  async renameAgent(from: string, to: string): Promise<void> {
    if (!from || from === to) return
    await this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      let changed = false
      const next = apps.map((app) => {
        if (app.createdBy?.agent !== from) return app
        changed = true
        return { ...app, createdBy: { ...app.createdBy, agent: to } }
      })
      if (changed) await this.writeApps(next)
    })
  }

  async getState(id: string): Promise<unknown> {
    if (!SAFE_ID.test(id)) return null
    return this.run('state', () => this.readJson<unknown>(this.stateFile(id), null, false))
  }

  async setState(id: string, state: unknown): Promise<void> {
    if (!SAFE_ID.test(id)) throw new Error('Invalid mini-app id')
    const serialized = JSON.stringify(state)
    if (serialized === undefined) throw new Error('Mini-app state must be JSON-serializable')
    if (Buffer.byteLength(serialized, 'utf8') > MINIAPP_STATE_MAX) {
      throw new Error(`Mini-app state exceeds ${MINIAPP_STATE_MAX} bytes`)
    }
    return this.run('state', async () => {
      await fs.mkdir(this.stateDir, { recursive: true })
      await writeFileAtomic(this.stateFile(id), serialized)
    })
  }

  async getData(id: string): Promise<MiniAppDataFeed | null> {
    if (!SAFE_ID.test(id)) return null
    return this.run('data', async () => {
      const file = this.feedFile(id)
      const raw = await this.readJson<unknown>(file, null, false)
      if (raw === null) return null
      if (
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        !Object.prototype.hasOwnProperty.call(raw, 'value') ||
        typeof (raw as { updatedAt?: unknown }).updatedAt !== 'number' ||
        !Number.isFinite((raw as { updatedAt: number }).updatedAt)
      ) {
        await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
        console.error(`miniapps: ${file} has invalid data feed shape, moved aside`)
        return null
      }
      const feed = raw as MiniAppDataFeed
      return { value: feed.value, updatedAt: feed.updatedAt }
    })
  }

  async setData(id: string, value: unknown): Promise<MiniAppDataFeed | null> {
    if (!SAFE_ID.test(id)) throw new Error('Invalid mini-app id')
    let serializedValue: string | null = null
    if (value !== null) {
      const s = JSON.stringify(value)
      if (s === undefined) throw new Error('Mini-app data must be JSON-serializable')
      if (Buffer.byteLength(s, 'utf8') > MINIAPP_DATA_MAX) {
        throw new Error(`Mini-app data exceeds ${MINIAPP_DATA_MAX} bytes`)
      }
      serializedValue = s
    }
    // Check existence and write/remove data inside `'apps'` queue so `remove` and `setData` cannot race into an orphan file.
    const out = await this.run('apps', async () => {
      const apps = await this.readJson<PinnedMiniApp[]>(this.indexFile, [], true)
      if (!apps.some((a) => a.id === id)) throw new Error('Mini-app not found')
      if (serializedValue === null) {
        await fs.rm(this.feedFile(id), { force: true })
        return null
      }
      const feed: MiniAppDataFeed = { value: JSON.parse(serializedValue), updatedAt: this.now() }
      await fs.mkdir(this.feedDir, { recursive: true })
      await writeFileAtomic(this.feedFile(id), JSON.stringify(feed))
      return feed
    })
    await this.emit({ appId: id, kind: 'data', value: out ? out.value : null })
    return out
  }
}

/** What the store's users need: this server's store, or the hub's while it holds the Apps (`hubMiniAppsLocal.ts`). */
export type MiniAppStoreLike = Pick<
  MiniAppStore,
  | 'list'
  | 'get'
  | 'pin'
  | 'update'
  | 'remove'
  | 'setError'
  | 'clearRefresh'
  | 'renameAgent'
  | 'getState'
  | 'setState'
  | 'getData'
  | 'setData'
>
