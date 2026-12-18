import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isArchived } from '@zumibot/shared/archive'
import { conflictsKey, conflictsRecord, findConflicts, type ChatConflictMap, type ChatFiles } from '@zumibot/shared/conflicts'
import type { StatusEntry } from '@zumibot/shared/gitChanges'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'
import { toolWrittenFile, type ItemsLoader } from './agentTree'
import type { GitChangesService, UncommittedPaths } from './changes'

const DEFAULT_DEBOUNCE_MS = 300
const DEFAULT_POLL_MS = 60_000
const DEFAULT_TIMEOUT_MS = 5_000
const CONCURRENCY = 4

/** Plain (non-worktree) chats with no activity for longer than this are skipped to keep scans cheap. */
export const PLAIN_CHAT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export interface ConflictRadarDeps {
  chats: Pick<ChatStore, 'list' | 'get'>
  changes: Pick<GitChangesService, 'changedPaths'> & Partial<Pick<GitChangesService, 'uncommittedPaths'>>
  itemsOf(chatId: string): ItemsLoader
  broadcast(conflicts: ChatConflictMap): void
  log(line: string): void
  now?: () => number
  debounceMs?: number
  pollMs?: number
  timeoutMs?: number
  setTimer?(fn: () => void, ms: number): unknown
  clearTimer?(handle: unknown): void
}

interface CachedRead {
  stamp: string
  /**
   * For plain-checkout chats (no `meta.worktree` and no agent-own worktree): repo-relative paths the chat's own
   * file-writing tool calls edited under `files.root`, cached by `stamp` so idle plain chats never reload items.
   * Absent for worktree chats, agent-own worktree chats, and non-git chats.
   */
  plainEdited?: ReadonlySet<string>
  /** null = read succeeded and the chat is outside a git repo (cached so idle non-git chats cost 0 spawns). */
  files: ChatFiles | null
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const rawRootOf = (c: ChatMeta): string => c.worktree?.root ?? c.cwd

/**
 * Stamp of a chat's activity and checkout identity. Idle worktree and non-git chats whose stamp has not changed cost
 * zero git spawns and zero item loads; idle plain-checkout chats reuse their cached edited-path set with zero item loads.
 */
export function chatActivityStamp(c: ChatMeta): string {
  return `${c.updatedAt}|${c.replyAt ?? ''}|${c.inFlight ? 1 : 0}|${c.cwd}|${c.worktree?.root ?? ''}|${c.worktree?.base ?? ''}`
}

/**
 * Pure eligibility rule for conflict scanning:
 * - Archived chats, removed worktrees, and chats without a folder stay out.
 * - Asked chats sharing their asker's root stay out (they operate in the asker's checkout).
 * - ZumiBot worktree chats are always considered regardless of age (committed work still conflicts until merged).
 * - Plain (non-worktree) chats are considered while running or active within `PLAIN_CHAT_MAX_AGE_MS`.
 */
export function isEligibleChat(chat: ChatMeta, now: number, chatsById?: ReadonlyMap<string, ChatMeta>): boolean {
  if (isArchived(chat)) return false
  if (chat.worktree?.removed === true) return false
  if (!chat.cwd) return false
  if (chat.asked !== undefined && chat.asked.from) {
    const asker = chatsById?.get(chat.asked.from)
    if (asker !== undefined && rawRootOf(chat) === rawRootOf(asker)) return false
  }
  if (chat.worktree !== undefined) return true
  if (chat.inFlight) return true
  const lastActive = Math.max(chat.updatedAt, chat.replyAt ?? 0)
  return now - lastActive <= PLAIN_CHAT_MAX_AGE_MS
}

/** Filters all stored chats down to those eligible for conflict scanning at `now`. */
export function eligibleChats(all: readonly ChatMeta[], now: number): ChatMeta[] {
  const byId = new Map(all.map((c) => [c.id, c]))
  return all.filter((c) => isEligibleChat(c, now, byId))
}

function repoRelativePath(absPath: string, realTop: string): string | null {
  const r = relative(realTop, absPath)
  if (r === '' || r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) return null
  return sep === '/' ? r : r.split(sep).join('/')
}

/**
 * Pure extraction of repo-relative POSIX paths under `top` written by a chat's file-writing tool calls (`Edit`,
 * `Write`, `MultiEdit`, `NotebookEdit`, reusing `toolWrittenFile`). Both `top` and each file path pass through
 * `real` (default `path.resolve`), handling symlinks and `..`; paths outside `top` are ignored.
 */
export function editedPathsInCheckout(
  items: readonly ChatItem[],
  top: string,
  opts: { real?: (p: string) => string; home?: string } = {}
): Set<string> {
  const real = opts.real ?? resolve
  const realTop = real(resolve(top))
  const out = new Set<string>()
  for (const item of items) {
    const raw = toolWrittenFile(item, opts.home)
    if (raw === null) continue
    const rel = repoRelativePath(real(raw), realTop)
    if (rel !== null) out.add(rel)
  }
  return out
}

/**
 * Intersects a checkout's uncommitted status paths (or `StatusEntry` rows, checking both `path` and `from` for
 * renames) with the repo-relative paths a chat's own tools edited.
 */
export function intersectEditedPaths(
  status: readonly (string | Pick<StatusEntry, 'path' | 'from'>)[],
  edited: ReadonlySet<string>
): string[] {
  if (edited.size === 0 || status.length === 0) return []
  const out = new Set<string>()
  for (const entry of status) {
    if (typeof entry === 'string') {
      if (edited.has(entry)) out.add(entry)
    } else {
      if (edited.has(entry.path)) out.add(entry.path)
      if (entry.from !== undefined && edited.has(entry.from)) out.add(entry.from)
    }
  }
  return [...out].sort()
}

/** Resolves symlinks on `p`, walking up to the nearest existing ancestor when `p` itself is absent. */
function resolveReal(p: string, cache: Map<string, Promise<string>>): Promise<string> {
  let got = cache.get(p)
  if (!got) {
    got = realpath(p).catch(async () => {
      const parent = dirname(p)
      if (parent === p) return p
      return join(await resolveReal(parent, cache), basename(p))
    })
    cache.set(p, got)
  }
  return got
}

async function resolveEditedPaths(items: readonly ChatItem[], top: string): Promise<Set<string>> {
  const topAbs = resolve(top)
  const rawPaths = new Set<string>([topAbs])
  for (const item of items) {
    const raw = toolWrittenFile(item)
    if (raw !== null) rawPaths.add(raw)
  }
  if (rawPaths.size === 1) return new Set()
  const realCache = new Map<string, Promise<string>>()
  const entries = await Promise.all([...rawPaths].map(async (p) => [p, await resolveReal(p, realCache)] as const))
  const resolved = new Map(entries)
  return editedPathsInCheckout(items, topAbs, { real: (p) => resolved.get(p) ?? p })
}

/**
 * Watches live chats and rooms (ZumiBot worktrees, agent-own worktrees, and recent plain checkouts) for overlapping
 * edits to the same files in different roots of the same repo (docs/architecture/conflict-radar.md). Caches worktree
 * results and plain-checkout edited-path sets by activity stamp so idle chats cost zero item loads (and idle
 * worktree/non-git chats cost zero git spawns). Never throws.
 */
export class ConflictRadar {
  private readonly now: () => number
  private readonly debounceMs: number
  private readonly pollMs: number
  private readonly timeoutMs: number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  private current: ChatConflictMap = {}
  private lastKey = conflictsKey({})
  private readonly cache = new Map<string, CachedRead>()
  private readonly removedFlag = new Map<string, boolean>()
  private readonly dirty = new Set<string>()
  private forceAll = false

  private initialized = false
  private stopped = false
  private debounceTimer: unknown = null
  private pollTimer: unknown = null
  private running: Promise<ChatConflictMap> | null = null
  private rerun = false

  constructor(private readonly d: ConflictRadarDeps) {
    this.now = d.now ?? Date.now
    this.debounceMs = d.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.pollMs = d.pollMs ?? DEFAULT_POLL_MS
    this.timeoutMs = d.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref())
    this.clearTimer = d.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout))
  }

  /** Latest conflict snapshot; runs one initial pass if none has completed yet. */
  async get(): Promise<ChatConflictMap> {
    if (!this.initialized && !this.stopped) return this.runPass(false)
    return this.current
  }

  /** Synchronous view of the last computed snapshot. */
  snapshot(): ChatConflictMap {
    return this.current
  }

  /** Called when any chat or room turn ends; forces a re-read of that chat if eligible and schedules a pass. */
  turnEnded(chatId: string): void {
    if (this.stopped) return
    void this.d.chats
      .get(chatId)
      .then((meta) => {
        if (this.stopped || !meta) return
        if (isEligibleChat(meta, this.now())) {
          this.dirty.add(chatId)
          this.schedule()
        }
      })
      .catch((err) => this.d.log(`conflict radar turnEnded ${chatId}: ${msg(err)}`))
  }

  /** Called when a chat is archived, unarchived, or removed. */
  chatChanged(chatId?: string): void {
    if (this.stopped) return
    if (chatId !== undefined) {
      this.removedFlag.delete(chatId)
      this.dirty.add(chatId)
    } else {
      this.forceAll = true
    }
    this.schedule()
  }

  /**
   * Observes pushed chat metadata to arm the periodic timer when an eligible chat starts running and to rescan when a
   * worktree's `removed` flag flips (cleanup or rebuild).
   */
  metaChanged(meta: ChatMeta): void {
    if (this.stopped) return
    if (meta.worktree) {
      const nowRemoved = meta.worktree.removed === true
      const prevRemoved = this.removedFlag.get(meta.id)
      this.removedFlag.set(meta.id, nowRemoved)
      if (prevRemoved !== undefined && prevRemoved !== nowRemoved) {
        this.dirty.add(meta.id)
        this.schedule()
      }
    }
    if (meta.inFlight && isEligibleChat(meta, this.now())) this.armPoll()
  }

  /** Schedules a debounced incremental pass. */
  schedule(): void {
    if (this.stopped) return
    if (this.debounceTimer !== null) this.clearTimer(this.debounceTimer)
    this.debounceTimer = this.setTimer(() => {
      this.debounceTimer = null
      void this.runPass(false)
    }, this.debounceMs)
  }

  /** Forces a full pass now (re-reading all eligible chats, coalesced if one is already running). Never throws. */
  refresh(): Promise<ChatConflictMap> {
    return this.runPass(true)
  }

  /** Stops all timers; no further scans or broadcasts occur. */
  stop(): void {
    this.stopped = true
    this.rerun = false
    if (this.debounceTimer !== null) {
      this.clearTimer(this.debounceTimer)
      this.debounceTimer = null
    }
    this.disarmPoll()
  }

  private runPass(force: boolean): Promise<ChatConflictMap> {
    if (this.stopped) return Promise.resolve(this.current)
    if (force) this.forceAll = true
    if (this.debounceTimer !== null) {
      this.clearTimer(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.running !== null) {
      this.rerun = true
      return this.running
    }
    const run = (async (): Promise<ChatConflictMap> => {
      try {
        do {
          this.rerun = false
          await this.scanOnce()
        } while (this.rerun && !this.stopped)
      } finally {
        this.running = null
      }
      return this.current
    })()
    this.running = run
    return run
  }

  private armPoll(): void {
    if (this.stopped || this.pollTimer !== null) return
    this.pollTimer = this.setTimer(() => {
      this.pollTimer = null
      void this.runPass(false)
    }, this.pollMs)
  }

  private disarmPoll(): void {
    if (this.pollTimer !== null) {
      this.clearTimer(this.pollTimer)
      this.pollTimer = null
    }
  }

  private syncPoll(live: readonly ChatMeta[]): void {
    if (this.stopped) return
    if (live.length >= 2 && live.some((c) => c.inFlight)) this.armPoll()
    else this.disarmPoll()
  }

  private async scanOnce(): Promise<void> {
    const forceAll = this.forceAll
    this.forceAll = false
    const dirty = new Set(this.dirty)
    this.dirty.clear()

    let all: ChatMeta[]
    try {
      all = await this.d.chats.list()
    } catch (err) {
      this.d.log(`conflict radar list failed: ${msg(err)}`)
      return
    }
    if (this.stopped) return

    const live = eligibleChats(all, this.now())
    const liveIds = new Set(live.map((c) => c.id))
    for (const id of [...this.cache.keys()]) {
      if (!liveIds.has(id)) this.cache.delete(id)
    }
    for (const c of all) {
      if (c.worktree) this.removedFlag.set(c.id, c.worktree.removed === true)
    }

    // Fewer than two eligible chats cannot conflict; skip all git spawns and disarm polling.
    if (live.length < 2) {
      this.commit({})
      this.disarmPoll()
      return
    }

    const work: { meta: ChatMeta; mode: 'full' | 'status' }[] = []
    for (const meta of live) {
      const stamp = chatActivityStamp(meta)
      const cached = this.cache.get(meta.id)
      if (forceAll || dirty.has(meta.id) || meta.inFlight || cached === undefined || cached.stamp !== stamp) {
        work.push({ meta, mode: 'full' })
      } else if (cached.plainEdited !== undefined && cached.plainEdited.size > 0 && cached.files !== null) {
        // Idle plain-checkout chat: keep cached edited-path set (0 item loads), but re-run cheap git status
        // so files committed or reverted since drop out immediately.
        work.push({ meta, mode: 'status' })
      }
    }

    // Multiple idle plain chats in the same checkout share one git status call per pass.
    const statusByRoot = new Map<string, Promise<UncommittedPaths | null>>()
    const readStatus = (meta: ChatMeta, root: string): Promise<UncommittedPaths | null> => {
      let got = statusByRoot.get(root)
      if (!got) {
        got = this.d.changes.uncommittedPaths
          ? this.d.changes.uncommittedPaths(root, this.timeoutMs)
          : this.d.changes.changedPaths(meta, undefined, this.timeoutMs).then((r) => (r ? { branch: r.branch, files: r.files } : null))
        statusByRoot.set(root, got)
      }
      return got
    }

    const memoItems = (chatId: string): ItemsLoader => {
      let loaded: Promise<readonly ChatItem[]> | null = null
      return () => {
        if (loaded === null) loaded = this.d.itemsOf(chatId)()
        return loaded
      }
    }

    await mapLimit(work, CONCURRENCY, async ({ meta, mode }) => {
      if (this.stopped) return
      const stamp = chatActivityStamp(meta)
      try {
        if (mode === 'status') {
          const cached = this.cache.get(meta.id)
          if (!cached?.files || !cached.plainEdited || !cached.files.root) return
          const fresh = await readStatus(meta, cached.files.root)
          this.cache.set(
            meta.id,
            fresh === null
              ? { stamp, files: null }
              : {
                  stamp,
                  plainEdited: cached.plainEdited,
                  files: {
                    ...cached.files,
                    branch: fresh.branch,
                    files: intersectEditedPaths(fresh.files, cached.plainEdited)
                  }
                }
          )
          return
        }

        const loadItems = memoItems(meta.id)
        const got = await this.d.changes.changedPaths(meta, loadItems, this.timeoutMs)
        if (got === null) {
          this.cache.set(meta.id, { stamp, files: null })
          return
        }
        if (got.plainCheckout) {
          const plainEdited = await resolveEditedPaths(await loadItems(), got.root)
          this.cache.set(meta.id, {
            stamp,
            plainEdited,
            files: {
              chatId: meta.id,
              repo: got.repo,
              root: got.root,
              branch: got.branch,
              files: intersectEditedPaths(got.files, plainEdited),
              startedAt: meta.createdAt,
              updatedAt: meta.updatedAt,
              inFlight: meta.inFlight
            }
          })
          return
        }
        this.cache.set(meta.id, {
          stamp,
          files: {
            chatId: meta.id,
            repo: got.repo,
            root: got.root,
            branch: got.branch,
            files: got.files,
            startedAt: meta.createdAt,
            updatedAt: meta.updatedAt,
            inFlight: meta.inFlight
          }
        })
      } catch (err) {
        // Keep last known files for this chat so a transient timeout does not drop an active warning.
        this.d.log(`conflict radar ${meta.id}: ${msg(err)}`)
      }
    })
    if (this.stopped) return

    const entries: ChatFiles[] = []
    for (const c of live) {
      const entry = this.cache.get(c.id)?.files
      if (!entry) continue
      // Belt-and-suspenders: if an asked chat still resolved to its asker's root (e.g. symlink or subdir cwd), skip it.
      if (c.asked?.from) {
        const askerRoot = this.cache.get(c.asked.from)?.files?.root
        if (askerRoot !== undefined && askerRoot === entry.root) continue
      }
      entries.push(entry)
    }

    this.commit(conflictsRecord(findConflicts(entries)))
    this.syncPoll(live)
  }

  private commit(next: ChatConflictMap): void {
    this.initialized = true
    const key = conflictsKey(next)
    if (key === this.lastKey) return
    this.lastKey = key
    this.current = next
    if (!this.stopped) this.d.broadcast(next)
  }
}

async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++
      await fn(items[idx]!)
    }
  })
  await Promise.all(workers)
}
