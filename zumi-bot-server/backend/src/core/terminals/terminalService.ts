import {
  TERMINAL_ENDED_KEEP_MS,
  TERMINAL_IDLE_MS,
  TERMINAL_MAX_RUNNING,
  sortTerminals,
  terminalTitle,
  type TerminalAttach,
  type TerminalEndedBy,
  type TerminalInfo,
  type TerminalsAvailability
} from '@zumibot/shared/terminals'
import { RunCapture, runShell, terminalRunEnding, type TerminalRunEnd } from './terminalRun'
import { createTerminalScreen, type TerminalScreen } from './terminalScreen'

/** The slice of node-pty's IPty the service uses; tests pass a fake. */
export interface PtyLike {
  onData(cb: (d: string) => void): void
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): void
  write(d: string): void
  resize(c: number, r: number): void
  kill(sig?: string): void
}
export type PtySpawn = (
  file: string,
  args: string[],
  o: { cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number; name: string }
) => PtyLike

/** `refused` is the reason text for a chat that gets no terminal (a workflow or Zumi Bot chat), else null. */
export interface TerminalChat {
  cwd: string
  archived: boolean
  refused: string | null
}

export interface TerminalServiceDeps {
  spawn: () => Promise<PtySpawn | { error: string }>
  chat(chatId: string): Promise<TerminalChat | null>
  /** Unarchive if archived, then make sure the chat's worktree exists. */
  prepare(chatId: string): Promise<void>
  /** The run env minus vault and capability keys. */
  env(): Promise<NodeJS.ProcessEnv>
  shell(): { file: string; args: string[] }
  /** Returns false when that connection is gone. */
  send(connId: string, event: string, payload: unknown): boolean
  /** Whether that connection is still open. A shell can be opened by a socket that drops while it is being prepared. */
  alive(connId: string): boolean
  changed(chatId: string, info: TerminalInfo): void
  enabled(): boolean
  now(): number
  newId(): string
}

/** Output is collected this long before it goes out, so a burst is one message. */
const BATCH_MS = 8
/** A watcher with more than this waiting in one batch is cut loose and told to reattach for a fresh snapshot. */
const PENDING_MAX_BYTES = 1024 * 1024
const KILL_GRACE_MS = 2000
/** A program that sets its title all the time (claude does) is announced to every tab at most this often. */
const TITLE_ANNOUNCE_MS = 250
const NOT_FOUND = 'Terminal not found'

/** A Run button's command for a new tab: the block's message, its command and its author. */
export interface TerminalRunRequest {
  messageId: string
  command: string
  agent: string
}

interface Pending {
  chunks: string[]
  bytes: number
}

interface Rec {
  info: TerminalInfo
  /** The index of the title fallback, fixed at open. */
  index: number
  pty: PtyLike
  screen: TerminalScreen
  watchers: Set<string>
  pending: Map<string, Pending>
  batchTimer: ReturnType<typeof setTimeout> | null
  killTimer: ReturnType<typeof setTimeout> | null
  /** Open while a title announcement went out less than TITLE_ANNOUNCE_MS ago. */
  titleTimer: ReturnType<typeof setTimeout> | null
  /** A newer title arrived inside that window and is announced when it closes. */
  titleDirty: boolean
  exited: boolean
  /** Idle clock: restarts at the last input and at the moment the last watcher left. */
  lastActive: number
  /** A Run tab's command, until its end is reported. */
  run: { req: TerminalRunRequest; capture: RunCapture; reported: boolean } | null
}

export class TerminalService {
  private recs = new Map<string, Rec>()
  /** Opens past their refusal checks but not yet spawned, so parallel opens cannot pass the cap together. */
  private opening = new Map<string, number>()
  /** Bumped by endAll / endChat: an open that started before a bump must not spawn after it (prepare can take seconds). */
  private allEpoch = 0
  private chatEpoch = new Map<string, number>()
  private runEnd: ((e: TerminalRunEnd) => void) | null = null

  constructor(private d: TerminalServiceDeps) {}

  /** Set late: the Run results and the audit are wired after the terminals. */
  onRunEnd(cb: (e: TerminalRunEnd) => void): void {
    this.runEnd = cb
  }

  async availability(): Promise<TerminalsAvailability> {
    const loaded = await this.d.spawn()
    const error = typeof loaded === 'function' ? null : loaded.error
    return { available: error === null, enabled: this.d.enabled(), reason: error }
  }

  list(chatId: string): TerminalInfo[] {
    return sortTerminals([...this.recs.values()].filter((r) => r.info.chatId === chatId).map((r) => ({ ...r.info })))
  }

  async open(connId: string, chatId: string, cols: number, rows: number, run?: TerminalRunRequest): Promise<TerminalAttach> {
    if (!this.d.enabled()) throw new Error('Terminals are turned off')
    const spawn = await this.d.spawn()
    if (typeof spawn !== 'function') throw new Error('Terminals are unavailable on this server')
    const first = await this.d.chat(chatId)
    if (!first) throw new Error('Chat not found')
    if (first.refused) throw new Error(first.refused)
    if (this.runningIn(chatId) + (this.opening.get(chatId) ?? 0) >= TERMINAL_MAX_RUNNING)
      throw new Error(`At most ${TERMINAL_MAX_RUNNING} terminals per chat`)
    this.opening.set(chatId, (this.opening.get(chatId) ?? 0) + 1)
    const all = this.allEpoch
    const own = this.chatEpoch.get(chatId) ?? 0
    try {
      await this.d.prepare(chatId)
      // Re-read: preparing may have moved the chat into its worktree.
      const chat = await this.d.chat(chatId)
      const env = await this.d.env()
      // Nothing may be awaited between this check and the spawn: an end that ran during the awaits found no record to end.
      if (!this.d.enabled()) throw new Error('Terminals are turned off')
      if (!chat) throw new Error('Chat not found')
      if (chat.refused) throw new Error(chat.refused)
      if (all !== this.allEpoch || own !== (this.chatEpoch.get(chatId) ?? 0)) throw new Error('The terminal was closed before it started')
      const id = this.d.newId()
      const login = this.d.shell()
      const sh = run ? runShell(login.file, run.command, id) : login
      let pty: PtyLike
      try {
        pty = spawn(sh.file, sh.args, { cwd: chat.cwd, env, cols, rows, name: 'xterm-256color' })
      } catch (e) {
        throw new Error(`Could not start the shell: ${e instanceof Error ? e.message : 'unknown error'}`)
      }
      const index = [...this.recs.values()].filter((r) => r.info.chatId === chatId).length + 1
      const now = this.d.now()
      const rec: Rec = {
        info: {
          id,
          chatId,
          title: terminalTitle(run?.command ?? '', index),
          cwd: chat.cwd,
          startedAt: now,
          endedAt: null,
          state: 'running',
          exitCode: null,
          endedBy: null,
          cols,
          rows,
          ...(run ? { run: { messageId: run.messageId, command: run.command, done: false, exitCode: null } } : {})
        },
        index,
        pty,
        screen: createTerminalScreen(cols, rows),
        // The opener may have dropped during prepare, after dropConnection had no record to clean: a dead id would never leave.
        watchers: new Set(this.d.alive(connId) ? [connId] : []),
        pending: new Map(),
        batchTimer: null,
        killTimer: null,
        titleTimer: null,
        titleDirty: false,
        exited: false,
        lastActive: now,
        run: run ? { req: run, capture: new RunCapture(id), reported: false } : null
      }
      this.recs.set(rec.info.id, rec)
      pty.onData((data) => this.onData(rec, data))
      pty.onExit((e) => this.onExit(rec, e.exitCode))
      rec.screen.onTitle((raw) => {
        if (rec.info.state !== 'running') return
        const title = terminalTitle(raw, rec.index)
        if (title === rec.info.title) return
        rec.info.title = title
        this.announceTitle(rec)
      })
      this.d.changed(chatId, { ...rec.info })
      // The opener is already a watcher and the screen is empty: its output arrives as events, so there is nothing to replay.
      return { info: { ...rec.info }, snapshot: '' }
    } finally {
      const left = (this.opening.get(chatId) ?? 1) - 1
      if (left > 0) this.opening.set(chatId, left)
      else this.opening.delete(chatId)
    }
  }

  async attach(connId: string, id: string): Promise<TerminalAttach> {
    const rec = this.get(id)
    // Queue the snapshot and join in the same tick: output after this point reaches the watcher, output before it is in the snapshot.
    // An existing watcher's queued batch is already in this snapshot; sending it too would draw it twice.
    rec.pending.delete(connId)
    const snap = rec.screen.snapshot()
    if (rec.info.state === 'running') rec.watchers.add(connId)
    const snapshot = await snap
    return { info: { ...rec.info }, snapshot }
  }

  detach(connId: string, id: string): void {
    const rec = this.recs.get(id)
    if (rec) this.unwatch(rec, connId)
  }

  dropConnection(connId: string): void {
    for (const rec of this.recs.values()) this.unwatch(rec, connId)
  }

  input(id: string, data: string): void {
    const rec = this.running(id)
    rec.lastActive = this.d.now()
    rec.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const rec = this.running(id)
    rec.pty.resize(cols, rows)
    rec.screen.resize(cols, rows)
    rec.info.cols = cols
    rec.info.rows = rows
  }

  close(id: string): void {
    const rec = this.recs.get(id)
    if (!rec) return
    if (rec.info.state === 'running') {
      this.terminate(rec)
      this.end(rec, 'user')
    }
    this.drop(rec)
  }

  endChat(chatId: string, by: 'archive' | 'remove'): number {
    return this.endWhere((r) => r.info.chatId === chatId, by, chatId)
  }

  endAll(by: 'shutdown' | 'off'): number {
    return this.endWhere(() => true, by)
  }

  sweep(): void {
    const now = this.d.now()
    for (const rec of [...this.recs.values()]) {
      if (rec.info.state === 'running') {
        // A socket that closed while its watch was being added is not in anyone's cleanup; an idle shell sends nothing that would prune it.
        for (const connId of [...rec.watchers]) if (!this.d.alive(connId)) this.unwatch(rec, connId)
        if (rec.watchers.size === 0 && now - rec.lastActive >= TERMINAL_IDLE_MS) {
          this.terminate(rec)
          this.end(rec, 'idle')
        }
      } else if (rec.info.endedAt !== null && now - rec.info.endedAt >= TERMINAL_ENDED_KEEP_MS) {
        this.drop(rec)
      }
    }
  }

  runningCount(): number {
    let n = 0
    for (const r of this.recs.values()) if (r.info.state === 'running') n++
    return n
  }

  runningByChat(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const r of this.recs.values()) if (r.info.state === 'running') out[r.info.chatId] = (out[r.info.chatId] ?? 0) + 1
    return out
  }

  private get(id: string): Rec {
    const rec = this.recs.get(id)
    if (!rec) throw new Error(NOT_FOUND)
    return rec
  }

  private running(id: string): Rec {
    const rec = this.get(id)
    if (rec.info.state !== 'running') throw new Error(NOT_FOUND)
    return rec
  }

  private runningIn(chatId: string): number {
    let n = 0
    for (const r of this.recs.values()) if (r.info.chatId === chatId && r.info.state === 'running') n++
    return n
  }

  private unwatch(rec: Rec, connId: string): void {
    rec.pending.delete(connId)
    if (rec.watchers.delete(connId) && rec.watchers.size === 0) rec.lastActive = this.d.now()
  }

  private onData(rec: Rec, data: string): void {
    rec.screen.write(data)
    const code = rec.run?.capture.feed(data) ?? null
    if (code !== null) this.reportRun(rec, { kind: 'marker', code })
    const bytes = Buffer.byteLength(data)
    for (const connId of [...rec.watchers]) {
      const p = rec.pending.get(connId) ?? { chunks: [], bytes: 0 }
      if (p.bytes + bytes > PENDING_MAX_BYTES) {
        // Too far behind to catch up from a batch: it reattaches and gets the current screen instead.
        this.unwatch(rec, connId)
        this.d.send(connId, 'terminal:reattach', { id: rec.info.id })
        continue
      }
      p.chunks.push(data)
      p.bytes += bytes
      rec.pending.set(connId, p)
    }
    if (!rec.batchTimer && rec.pending.size > 0) rec.batchTimer = setTimeout(() => this.flush(rec), BATCH_MS)
  }

  private flush(rec: Rec): void {
    if (rec.batchTimer) clearTimeout(rec.batchTimer)
    rec.batchTimer = null
    const pending = [...rec.pending]
    rec.pending.clear()
    for (const [connId, p] of pending) {
      if (!this.d.send(connId, 'terminal:output', { id: rec.info.id, data: p.chunks.join('') })) this.unwatch(rec, connId)
    }
  }

  private onExit(rec: Rec, exitCode: number): void {
    rec.exited = true
    if (rec.killTimer) clearTimeout(rec.killTimer)
    rec.killTimer = null
    if (rec.info.state !== 'running') return
    rec.info.exitCode = exitCode
    this.end(rec, 'exit')
  }

  /** A Run tab's command ended (or its tab did first): the tab shows it, and its author is told once. */
  private reportRun(rec: Rec, how: Parameters<typeof terminalRunEnding>[0], announce = true): void {
    const run = rec.run
    if (!run || run.reported) return
    run.reported = true
    const exitCode = how.kind === 'marker' ? how.code : null
    if (rec.info.run) rec.info.run = { ...rec.info.run, done: true, exitCode }
    // The tab's own end announces itself; a command ending in a live shell is announced here.
    if (announce) this.d.changed(rec.info.chatId, { ...rec.info })
    const out = run.capture.output()
    try {
      this.runEnd?.({
        chatId: rec.info.chatId,
        id: rec.info.id,
        messageId: run.req.messageId,
        command: run.req.command,
        cwd: rec.info.cwd,
        agent: run.req.agent,
        startedAt: rec.info.startedAt,
        endedAt: this.d.now(),
        ...terminalRunEnding(how),
        raw: out.text,
        rawCut: out.cut
      })
    } catch {
      console.error('terminal run end not raised:', rec.info.id)
    }
  }

  /** First change goes out at once; changes inside the next window are folded into one announcement when it closes. */
  private announceTitle(rec: Rec): void {
    if (rec.titleTimer) {
      rec.titleDirty = true
      return
    }
    this.d.changed(rec.info.chatId, { ...rec.info })
    rec.titleTimer = setTimeout(() => {
      rec.titleTimer = null
      if (!rec.titleDirty) return
      rec.titleDirty = false
      if (rec.info.state === 'running') this.announceTitle(rec)
    }, TITLE_ANNOUNCE_MS)
  }

  /** Marks the record ended and announces it. The shell is already gone or being killed by the caller. */
  private end(rec: Rec, by: TerminalEndedBy): void {
    if (rec.run && !rec.run.reported)
      this.reportRun(
        rec,
        by === 'user' ? { kind: 'closed' } : by === 'exit' ? { kind: 'exit', code: rec.info.exitCode ?? 1 } : { kind: 'other', by },
        false
      )
    this.flush(rec)
    // The ended announcement below carries the latest title.
    if (rec.titleTimer) clearTimeout(rec.titleTimer)
    rec.titleTimer = null
    rec.titleDirty = false
    rec.info.state = 'ended'
    rec.info.endedBy = by
    rec.info.endedAt = this.d.now()
    rec.watchers.clear()
    this.d.changed(rec.info.chatId, { ...rec.info })
  }

  /** SIGHUP, and SIGKILL if the shell ignores it. */
  private terminate(rec: Rec): void {
    if (rec.exited) return
    try {
      rec.pty.kill('SIGHUP')
    } catch {
      return // already dead
    }
    rec.killTimer = setTimeout(() => {
      rec.killTimer = null
      if (rec.exited) return
      try {
        rec.pty.kill('SIGKILL')
      } catch {
        // gone in the meantime
      }
    }, KILL_GRACE_MS)
  }

  private drop(rec: Rec): void {
    if (rec.batchTimer) clearTimeout(rec.batchTimer)
    rec.batchTimer = null
    if (rec.titleTimer) clearTimeout(rec.titleTimer)
    rec.titleTimer = null
    this.recs.delete(rec.info.id)
    rec.screen.dispose()
  }

  private endWhere(pick: (r: Rec) => boolean, by: 'archive' | 'remove' | 'shutdown' | 'off', chatId?: string): number {
    if (chatId === undefined) this.allEpoch++
    else this.chatEpoch.set(chatId, (this.chatEpoch.get(chatId) ?? 0) + 1)
    let running = 0
    for (const rec of [...this.recs.values()].filter(pick)) {
      if (rec.info.state === 'running') {
        running++
        this.terminate(rec)
        this.end(rec, by)
      }
      this.drop(rec)
    }
    return running
  }
}
