import { chatSource, isPrivateChat, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { cp, lstat, mkdir, realpath, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { scratchChild } from '@zumibot/shared/scratch'
import {
  carriedMeta,
  isLocked,
  rewriteRoot,
  safeRelative,
  TELEPORT_CAPS,
  TELEPORT_PROBLEMS,
  TELEPORT_TEXT,
  TELEPORT_V,
  teleportRefusal,
  type FactsAnswer,
  type TeleportFacts,
  type TeleportMark,
  type TeleportProblem,
  type TeleportReport
} from '@zumibot/shared/teleport'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { worktreeSlug } from '@zumibot/shared/worktree'
import type { AttachmentStore } from '../attachments/attachmentStore'
import type { TaskQueue } from '../chat/taskQueue'
import type { Versions } from '../chat/versions'
import type { Git } from '../git/git'
import type { WorktreeService } from '../git/worktrees'
import type { ChatStore } from '../store/chatStore'
import { collectFacts, findRepo, judge } from './checks'
import { safeGit, type Capture, type FolderCapture } from './folder'
import { readPackage, readParts, writePackage, type PackageManifest } from './package'
import type { FolderPlacer, Placed } from './place'
import { findSessions, installSessions, sessionIdsOf } from './sessions'
import type { Transfer, Transfers } from './transfers'

/** Its message is a fixed sentence: safe to show, and its key safe to tell the other server. */
export class TeleportError extends Error {
  constructor(
    readonly problem: TeleportProblem,
    message: string = TELEPORT_PROBLEMS[problem]
  ) {
    super(message)
    this.name = 'TeleportError'
  }
}

const BY_TEXT: ReadonlyMap<string, TeleportProblem> = new Map([
  [TELEPORT_TEXT.changed, 'changed'],
  [TELEPORT_TEXT.history, 'history'],
  [TELEPORT_TEXT.damaged, 'damaged'],
  [TELEPORT_TEXT.disk, 'disk'],
  ['Chat is busy', 'busy'],
  [TELEPORT_TEXT.busy, 'busy']
])
/** Any failure as one a user can read. A git line or a path stays in this server's log. */
export function teleportError(e: unknown, log: (line: string) => void): TeleportError {
  if (e instanceof TeleportError) return e
  const message = e instanceof Error ? e.message : ''
  const problem = BY_TEXT.get(message)
  if (problem) return new TeleportError(problem)
  if (Object.values<string>(TELEPORT_TEXT).includes(message)) return new TeleportError('refused', message)
  log(`teleport failed: ${e instanceof Error ? e.name : 'error'} ${(e as { code?: unknown } | null)?.code ?? ''}`.trim())
  return new TeleportError('failed')
}

/** What this machine has, for the checks. Names only. */
export interface Machine {
  agent(name: string): Promise<'ok' | 'missing' | 'broken'>
  engineOf(chat: ChatMeta): Promise<string>
  cli(engine: string): Promise<'ok' | 'missing' | 'signedOut'>
  program(name: string): Promise<boolean>
  vaultItems(agent: string): Promise<string[]>
  /** Null: could not be read, so nothing is said about it. */
  mcpServers(agent: string, folder: string): Promise<string[] | null>
  skills(agent: string, folder: string): Promise<string[] | null>
}

export interface CourierDeps {
  store: ChatStore
  queue: Pick<TaskQueue, 'exclusive'>
  files: Pick<AttachmentStore, 'dirOf'>
  snapshotsDir(chatId: string): string
  whiteboardFile(chatId: string): string
  claudeDir: string
  home: string
  git: Git
  capture: FolderCapture
  placer: Pick<FolderPlacer, 'place'>
  worktrees: Pick<WorktreeService, 'ensureChat' | 'topOf'>
  machine: Machine
  transfers: Transfers
  /** Side questions are answered beside the chat, not in a turn: none may be running, and all of them saved. */
  sideAtRest(chatId: string): Promise<boolean>
  /** How many processes and terminals run in the chat; endRuns stops them. */
  runs(chatId: string): number
  endRuns(chatId: string): Promise<void>
  /** Tells every tab: the chat's mark changed, or the whole chat was replaced. */
  changed(meta: ChatMeta): void
  replaced(meta: ChatMeta, items: ChatItem[]): void
  /** Removes a chat that never fully arrived. */
  forget(chatId: string): Promise<void>
  now(): number
  hex(): string
  log(line: string): void
}

/** A chat locked for leaving, with its folder as it was at that moment. */
export interface Packed {
  meta: ChatMeta
  root: string
  sub: string
  kind: TeleportFacts['kind']
  capture: Capture | null
}

const isDir = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isDirectory(),
    () => false
  )
const inside = (dir: string, p: string): boolean => {
  const rel = relative(dir, p)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

/** Packs a chat of this machine and places one that arrives (docs/architecture/teleport.md). Knows nothing of the network. */
export class Courier {
  constructor(readonly d: CourierDeps) {}

  async chat(chatId: string): Promise<ChatMeta> {
    const meta = await this.d.store.get(chatId)
    if (!meta) throw new TeleportError('notThere')
    if (isPrivateChat(meta)) throw new TeleportError('refused', PRIVATE_REFUSAL)
    return meta
  }

  private async where(meta: ChatMeta): Promise<{ kind: TeleportFacts['kind']; root: string; sub: string }> {
    // An idle chat's clean worktree may have been released: it is made again, as before a turn.
    if (meta.worktree) await this.d.worktrees.ensureChat(meta.id)
    if (!(await isDir(meta.cwd))) return { kind: 'none', root: meta.cwd, sub: '' }
    return this.d.capture.kindOf(meta.cwd)
  }

  private async sessionsOf(meta: ChatMeta, items: ChatItem[], versions: Versions): Promise<Map<string, string>> {
    return findSessions(this.d.claudeDir, sessionIdsOf(meta, items, versions), meta.cwd)
  }

  /** What the other machine needs to know before the chat goes there, and the ignored files the user may add. */
  async facts(chatId: string): Promise<FactsAnswer> {
    const meta = await this.chat(chatId)
    const at = await this.where(meta)
    const [items, versions] = [await this.d.store.loadItems(chatId), await this.d.store.loadVersions(chatId)]
    let bytes = 0
    for (const file of (await this.sessionsOf(meta, items, versions)).values()) bytes += (await stat(file).catch(() => null))?.size ?? 0
    const agent = meta.agentName
    const facts = await collectFacts({
      agent,
      engine: await this.d.machine.engineOf(meta),
      root: at.root,
      home: await realpath(this.d.home).catch(() => this.d.home),
      kind: at.kind,
      branch: null,
      items,
      bytes,
      folderFacts: () => this.d.capture.facts(at.root),
      vaultItems: () => this.d.machine.vaultItems(agent),
      mcpServers: async () => (await this.d.machine.mcpServers(agent, meta.cwd)) ?? [],
      skills: async () => (await this.d.machine.skills(agent, meta.cwd)) ?? [],
      modules: () => (at.kind === 'none' ? Promise.resolve(false) : isDir(join(at.root, 'node_modules'))),
      processes: this.d.runs(chatId)
    })
    const ignored =
      at.kind === 'none' ? { files: [], more: false } : await this.d.capture.ignored(at.root, at.kind, meta.worktree?.links ?? [])
    return { facts, ignored: ignored.files, more: ignored.more }
  }

  /** The commits of `asked` a folder's repository holds, or null when the folder is in none. */
  private async held(folder: string, asked: readonly string[]): Promise<{ root: string; commits: string[] } | null> {
    if (!(await isDir(folder))) return null
    const root = await this.d.worktrees.topOf(folder).catch(() => null)
    if (!root) return null
    if (asked.length === 0) return { root, commits: [] }
    const out = await this.d.git([...safeGit, 'cat-file', '--batch-check=%(objectname) %(objecttype)'], root, {
      input: asked.join('\n') + '\n'
    })
    const commits = out.stdout
      .split('\n')
      .filter((l) => l.endsWith(' commit'))
      .map((l) => l.split(' ')[0]!)
    return { root, commits }
  }

  /** The target's side of the checks: what is missing here, and the commits that need not travel. */
  async judge(chatId: string, f: TeleportFacts, typed?: string): Promise<{ report: TeleportReport; haves: string[] }> {
    const local = await this.d.store.get(chatId)
    const home = local && isLocked(local) ? local.teleport?.home : undefined
    const folder =
      f.kind === 'repo'
        ? await findRepo(
            f,
            {
              home: this.d.home,
              localFolder: home?.root ?? local?.worktree?.source ?? local?.cwd ?? null,
              chatFolders: await this.chatFolders(),
              repo: (path, commits) => this.held(path, commits)
            },
            typed
          )
        : null
    const m = this.d.machine
    const at = folder ?? this.d.home
    const free = (await this.d.transfers.fits(f.bytes)) ? Number.MAX_SAFE_INTEGER : 0
    const report = await judge(f, {
      folder,
      version: TELEPORT_V,
      freeBytes: free,
      margin: 0,
      // A copy that left from here is waiting for this one; only a copy that still runs here can hold messages of its own.
      ...(local && !isLocked(local) ? { localItems: await this.last(chatId) } : {}),
      running: !!local?.inFlight,
      agent: (name) => m.agent(name),
      cli: (engine) => m.cli(engine),
      program: (name) => m.program(name),
      vaultItems: () => m.vaultItems(f.agent),
      mcpServers: () => m.mcpServers(f.agent, at),
      skills: () => m.skills(f.agent, at),
      modules: (dir) => isDir(join(dir, 'node_modules'))
    })
    const haves = folder ? ((await this.held(folder, f.commits))?.commits ?? []) : []
    return { report, haves }
  }

  private async last(chatId: string): Promise<{ count: number; lastId: string | null }> {
    const items = await this.d.store.loadItems(chatId)
    return { count: items.length, lastId: items.at(-1)?.id ?? null }
  }

  private async chatFolders(): Promise<string[]> {
    const chats = await this.d.store.list()
    return [...new Set(chats.map((c) => c.worktree?.source ?? c.cwd))].slice(0, 200)
  }

  /**
   * Locks an idle chat and takes its folder's state, under the same lock every send takes: no turn can begin between the
   * check, the snapshot and the mark. `may` refuses a chat whose mark does not allow this transfer.
   */
  async lock(chatId: string, mark: Pick<TeleportMark, 'id' | 'peer'>, may: (m: ChatMeta) => void): Promise<Packed> {
    await this.chat(chatId)
    return this.d.queue.exclusive(chatId, async (meta) => {
      may(meta)
      const no = teleportRefusal(meta)
      if (no) throw new TeleportError('refused', no)
      if (!(await this.d.sideAtRest(chatId))) throw new TeleportError('refused', TELEPORT_TEXT.side)
      const at = await this.where(meta)
      const capture = at.kind === 'none' ? null : await this.d.capture.capture(at.root, at.kind, meta.worktree?.links ?? [])
      try {
        const locked = await this.d.store.patchInPlace(chatId, () => ({
          teleport: { state: 'moving', ...mark, at: this.d.now(), ...(capture ? { home: capture.state } : {}) }
        }))
        if (!locked) throw new TeleportError('notThere')
        this.d.changed(locked)
        return { meta, ...at, capture }
      } catch (e) {
        if (capture) await this.d.capture.dispose(capture)
        throw e
      }
    })
  }

  /** Writes the locked chat's package. A file the user ticked must still be one of those offered: never any path a peer names. */
  async pack(t: Transfer, p: Packed, haves: readonly string[]): Promise<{ sha256: string; bytes: number }> {
    const { meta, capture } = p
    if (chatSource(await this.d.store.get(meta.id)) === 'private') throw new TeleportError('refused', PRIVATE_REFUSAL)
    const [items, versions, side, dispatch] = [
      await this.d.store.loadItems(meta.id),
      await this.d.store.loadVersions(meta.id),
      await this.d.store.loadSide(meta.id),
      await this.d.store.loadDispatch(meta.id)
    ]
    let ignored: string[] = []
    if (t.ignored?.length && p.kind !== 'none') {
      const offered = new Set((await this.d.capture.ignored(p.root, p.kind, meta.worktree?.links ?? [])).files.map((f) => f.path))
      ignored = t.ignored.filter((f) => offered.has(f))
    }
    const claude = (await this.d.machine.engineOf(meta)) === 'claude'
    const dir = this.d.transfers.stage(t.id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const pack = capture ? join(dir, 'objects.pack') : null
    if (capture && pack) await this.d.capture.pack(capture, p.root, haves, pack)
    const top = p.sub ? resolve(meta.cwd, ...p.sub.split('/').map(() => '..')) : meta.cwd
    const manifest: PackageManifest = {
      v: TELEPORT_V,
      id: t.id,
      chatId: meta.id,
      chat: carriedMeta(meta, claude),
      cwd: meta.cwd,
      homeRel: this.homeRel(meta.cwd),
      // The chat may know its folder through a link: tool calls name it either way.
      roots: [...new Set([top, p.root])],
      folder: capture
        ? {
            kind: capture.gitDir ? 'scratch' : 'repo',
            index: capture.index,
            work: capture.work,
            head: capture.state.head,
            branch: capture.state.branch,
            ...(meta.worktree?.base ? { base: meta.worktree.base } : {}),
            sub: p.sub,
            ownBranch: meta.worktree !== undefined
          }
        : null
    }
    await rm(this.d.transfers.body(t.id), { force: true })
    const made = await writePackage(this.d.transfers.body(t.id), manifest, {
      parts: { items, versions, side, dispatch },
      whiteboard: this.d.whiteboardFile(meta.id),
      attachmentsDir: this.d.files.dirOf(meta.id),
      snapshotsDir: this.d.snapshotsDir(meta.id),
      sessions: claude ? await this.sessionsOf(meta, items, versions) : new Map<string, string>(),
      pack,
      ignored: { root: p.root, paths: ignored }
    })
    await rm(dir, { recursive: true, force: true })
    return made
  }

  private homeRel(p: string): string | null {
    const rel = relative(this.d.home, p).split(sep).join('/')
    return safeRelative(rel) ? rel : null
  }

  /** Throws when the folder is not what the lock saw: the user or a process changed it meanwhile, and that would be left behind. */
  async unchanged(chatId: string): Promise<void> {
    const meta = await this.chat(chatId)
    const home = meta.teleport?.home
    if (!home) return
    const kind = (await this.where(meta)).kind
    if (kind === 'none') throw new TeleportError('changed')
    const now = await this.d.capture.capture(home.root, kind, meta.worktree?.links ?? [])
    try {
      if (!this.d.capture.same(now.state, home)) throw new TeleportError('changed')
    } finally {
      await this.d.capture.dispose(now)
    }
  }

  async release(p: Packed | null): Promise<void> {
    if (p?.capture) await this.d.capture.dispose(p.capture)
  }

  /** Changes the mark only while it is still this transfer's. */
  private async mark(chatId: string, id: string, next: (cur: TeleportMark) => TeleportMark | undefined): Promise<void> {
    let hit = false
    const meta = await this.d.store.patchInPlace(chatId, (cur) => {
      if (cur.teleport?.id !== id) return null
      hit = true
      return { teleport: next(cur.teleport) }
    })
    if (hit && meta) this.d.changed(meta)
  }

  unlock(t: Transfer): Promise<void> {
    return this.mark(t.chatId, t.id, () => t.prev ?? undefined)
  }

  unsure(t: Transfer): Promise<void> {
    return this.mark(t.chatId, t.id, (cur) => ({ ...cur, state: 'unsure' }))
  }

  /** The other server has it: this copy stays as a locked record of the chat, and what still ran in it ends. */
  async away(t: Transfer): Promise<void> {
    await this.mark(t.chatId, t.id, (cur) => ({
      state: 'away',
      id: cur.id,
      peer: cur.peer,
      at: this.d.now(),
      ...(cur.home ? { home: cur.home } : {}),
      ...(t.prev?.state === 'here' ? { back: t.prev } : t.prev?.back ? { back: t.prev.back } : {})
    }))
    await this.d.endRuns(t.chatId)
  }

  /** The chat, when this transfer already placed it: after a restart, placing it again would drop what was said since. */
  async arrived(t: Transfer): Promise<ChatMeta | null> {
    const meta = await this.d.store.get(t.chatId)
    return meta?.teleportId === t.id ? meta : null
  }

  /** Puts a verified package in place. The chat becomes usable with the very last write. */
  async place(t: Transfer, peer: TeleportMark['peer'], allowed: () => Promise<boolean>): Promise<ChatMeta> {
    const here = await this.arrived(t)
    if (here) return here
    const existing = await this.d.store.get(t.chatId)
    const stage = this.d.transfers.stage(t.id)
    await rm(stage, { recursive: true, force: true })
    const m = await readPackage(this.d.transfers.body(t.id), stage)
    if (m.id !== t.id || m.chatId !== t.chatId) throw new TeleportError('damaged')
    const go = (old: ChatMeta | null) => this.put(t, m, stage, peer, old, allowed)
    return existing && !isLocked(existing) ? this.d.queue.exclusive(t.chatId, (old) => go(old)) : go(existing)
  }

  private async put(
    t: Transfer,
    m: PackageManifest,
    stage: string,
    peer: TeleportMark['peer'],
    old: ChatMeta | null,
    allowed: () => Promise<boolean>
  ): Promise<ChatMeta> {
    const { store } = this.d
    const parts = await readParts(stage)
    if (old && !isLocked(old)) {
      const no = teleportRefusal(old)
      if (no) throw new TeleportError('refused')
      const coming = new Set(parts.items.map((i) => i.id))
      if ((await store.loadItems(t.chatId)).some((i) => !coming.has(i.id))) throw new TeleportError('newer')
    }
    // A copy that waits for this chat has a home; one another transfer holds does not take a second one.
    const now = old && isLocked(old) ? old.teleport : undefined
    if (now && now.state !== 'away' && now.id !== t.id) throw new TeleportError('busy')
    // After a crash the copy holds this transfer's own mark; the one it replaced is in the record.
    const held = (t.held === undefined ? now : t.held) ?? undefined
    if (!(await allowed())) throw new TeleportError('notAllowed')
    const placed = t.placed ?? (await this.files(t, m, stage, old, held))
    if (!t.placed) await this.d.transfers.update(t.id, { placed, held: held ?? null, ...(old ? {} : { fresh: true as const }) })
    const rewrite = (items: ChatItem[]) => m.roots.reduce((list, from) => rewriteRoot(list, from, placed.root), items)
    const notice: ChatItem = {
      type: 'notice',
      id: randomUUID(),
      kind: 'moved',
      ts: this.d.now(),
      text: this.notice(m, placed, peer.label, held?.state === 'away')
    }
    const items = [...rewrite(parts.items), notice]
    const versions = Object.fromEntries(
      Object.entries(parts.versions).map(([root, set]) => [
        root,
        {
          ...set,
          list: set.list.map((v) => (v === null ? null : { user: rewrite([v.user])[0] as typeof v.user, tail: rewrite(v.tail) }))
        }
      ])
    )
    await this.copy(join(stage, 'attachments'), this.d.files.dirOf(t.chatId))
    await this.copy(join(stage, 'snapshots'), this.d.snapshotsDir(t.chatId))
    const board = join(stage, 'chat', 'whiteboard.json')
    if (await lstat(board).catch(() => null)) await this.copy(board, this.d.whiteboardFile(t.chatId))
    await installSessions(stage, this.d.claudeDir, placed.cwd)
    if (!(await allowed())) throw new TeleportError('notAllowed')
    const home = held?.state === 'away'
    const mark: TeleportMark | undefined = home ? held?.back : { state: 'here', id: t.id, peer, at: this.d.now() }
    const meta: ChatMeta = {
      ...m.chat,
      id: t.chatId,
      cwd: placed.cwd,
      inFlight: false,
      ...(placed.worktree ? { worktree: placed.worktree } : {}),
      ...(mark ? { teleport: mark } : {}),
      teleportId: t.id,
      movedNote: { from: m.cwd, to: placed.cwd }
    }
    const saved = await store.importChat(meta, { ...parts, items, versions })
    // It is live from here on: a page that could not be told must not read as a failed move, which would unlock the sender.
    try {
      this.d.replaced(saved, items)
    } catch (e) {
      this.d.log(`teleport: a moved chat was not announced: ${e instanceof Error ? e.name : 'error'}`)
    }
    return saved
  }

  /** An arrival that failed half way: the copy here goes back to what it was, never to a usable mix. */
  async undo(id: string): Promise<void> {
    const t = this.d.transfers.get(id)
    const meta = t && (await this.d.store.get(t.chatId))
    if (!t || !meta || meta.teleport?.id !== t.id || meta.teleport.state !== 'moving') return
    if (t.fresh) await this.d.forget(t.chatId)
    else await this.mark(t.chatId, t.id, () => t.held ?? undefined)
  }

  /** The user takes a chat back from a server that is gone. */
  async force(chatId: string): Promise<void> {
    const meta = await this.d.store.patchInPlace(chatId, (cur) => (isLocked(cur) ? { teleport: cur.teleport?.back } : null))
    if (meta) this.d.changed(meta)
  }

  private async files(
    t: Transfer,
    m: PackageManifest,
    stage: string,
    old: ChatMeta | null,
    held: TeleportMark | undefined
  ): Promise<Placed> {
    const fresh = async (): Promise<string> => {
      const dir = scratchChild(this.d.home, `${new Date(this.d.now()).toISOString().slice(0, 10)}-${this.d.hex()}`)
      await mkdir(dirname(dir), { recursive: true })
      return dir
    }
    const f = m.folder
    if (!f) {
      // The files did not travel. Back home the folder is the chat's own again; elsewhere the same place, if there is one.
      const same = held && old && (await isDir(old.cwd)) ? old.cwd : m.homeRel ? join(this.d.home, m.homeRel) : null
      const cwd = same && (await isDir(same)) ? same : await fresh()
      await mkdir(cwd, { recursive: true })
      return {
        cwd,
        root: cwd,
        inPlace: false,
        changedHere: false,
        keptIgnored: [],
        ...(held && old?.worktree ? { worktree: old.worktree } : {})
      }
    }
    const home = held?.home
    const back = home && (await isDir(home.root)) ? home : undefined
    const source = f.kind === 'scratch' ? (back?.root ?? (await fresh())) : (back?.root ?? t.folder)
    if (!source) throw new TeleportError('noRepo')
    if (f.kind === 'repo' && !(await this.d.worktrees.topOf(source).catch(() => null))) throw new TeleportError('noRepo')
    const ignoredDir = join(stage, 'ignored')
    return this.d.placer.place(
      {
        kind: f.kind,
        pack: join(stage, 'git', 'objects.pack'),
        index: f.index,
        work: f.work,
        head: f.head,
        branch: f.branch,
        ...(f.base ? { base: f.base } : {}),
        sub: f.sub,
        ownBranch: f.ownBranch,
        ignoredDir: (await isDir(ignoredDir)) ? ignoredDir : null
      },
      {
        source,
        ...(back ? { home: back } : {}),
        ...(back && old?.worktree ? { worktree: old.worktree } : {}),
        shared: back ? await this.shared(t.chatId, back.root) : false,
        slug: worktreeSlug(m.chat.agentName, this.d.hex())
      }
    )
  }

  /** Another chat that can run works in that folder, so nothing may be changed under it. */
  private async shared(chatId: string, root: string): Promise<boolean> {
    return (await this.d.store.list()).some(
      (c) => c.id !== chatId && !isLocked(c) && (inside(root, c.cwd) || (c.worktree !== undefined && inside(root, c.worktree.root)))
    )
  }

  private async copy(from: string, to: string): Promise<void> {
    if (!(await lstat(from).catch(() => null))) return
    await mkdir(dirname(to), { recursive: true, mode: 0o700 })
    await cp(from, to, { recursive: true, force: true })
  }

  private notice(m: PackageManifest, p: Placed, from: string, home: boolean): string {
    const lines = [`This chat ${home ? 'came back' : 'moved here'} from ${from}. It runs in ${p.cwd}.`]
    if (!m.folder) lines.push('Its files were not moved, since its folder is not a git repository.')
    if (p.changedHere)
      lines.push(`Your folder changed while the chat was away, so it came back in its own worktree: ${p.root}. Nothing was overwritten.`)
    if (p.keptIgnored.length > 0) lines.push(`Kept this server's own ${p.keptIgnored.slice(0, TELEPORT_CAPS.programs).join(', ')}.`)
    return lines.join(' ')
  }
}
