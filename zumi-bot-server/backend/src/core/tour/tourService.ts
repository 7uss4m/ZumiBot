import { chatSource, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { coverageOf, skipReason, validateTour, type DiffTour, type TourView } from '@zumibot/shared/diffTour'
import type { ChatItem, ChatMeta, GitDiffScope } from '@zumibot/shared/types'
import type { GitChangesService } from '../git/changes'
import { GitError } from '../git/git'
import type { TourCallInput } from './tourCall'
import { chatInput, diffInput, promptPath, type Secrets } from './tourInput'

export const TOUR_RUNNING = 'A tour is already being made in this chat.'
export const TOUR_BUSY = 'The agent is still working. Wait for it to finish, so the tour matches the code.'
export const TOUR_NO_CHANGES = 'There are no changes to tour.'
export const TOUR_NO_ANSWER = "Couldn't make a tour of these changes."
export const TOUR_NO_CLAUDE = 'Claude Code was not found on this server.'
/** Tours kept in memory, over all chats. */
export const TOURS_MAX = 20

/** A failure whose text is ours, so it may be shown. */
export class TourError extends Error {}

export interface DiffTourDeps {
  chat(id: string): Promise<ChatMeta | null>
  items(id: string): Promise<readonly ChatItem[]>
  git: Pick<GitChangesService, 'snapshot' | 'fingerprint'>
  secrets(): Secrets
  /** The model's raw answer; null: none (a failure, the timeout, an abort). */
  call(chatId: string, input: TourCallInput, signal: AbortSignal): Promise<unknown>
  /** A tour of this chat started, ended or was cancelled. */
  changed(chatId: string): void
  now(): number
}

interface Kept {
  tour: DiffTour | null
  error: string | null
}

const keyOf = (chatId: string, scope: GitDiffScope): string => `${scope}:${chatId}`

/** Diff tours (docs/architecture/diff-tour.md): made only on request, one at a time per chat, kept in memory. */
export class DiffTours {
  private readonly runs = new Map<string, { scope: GitDiffScope; ctl: AbortController }>()
  // Oldest first: a tour made again moves to the end.
  private readonly kept = new Map<string, Kept>()
  private closed = false

  constructor(private readonly d: DiffTourDeps) {}

  async get(chatId: string, scope: GitDiffScope): Promise<TourView> {
    const tour = this.kept.get(keyOf(chatId, scope))?.tour ?? null
    const stale = tour !== null && (await this.isStale(chatId, tour))
    // Read after the wait: a run may have ended meanwhile, and its tour is newer than the one just checked.
    const kept = this.kept.get(keyOf(chatId, scope))
    const now = kept?.tour ?? null
    if (now !== tour) return this.get(chatId, scope)
    const run = this.runs.get(chatId)
    return {
      scope,
      running: run?.scope === scope,
      otherRunning: run !== undefined && run.scope !== scope,
      error: kept?.error ?? null,
      tour,
      stale
    }
  }

  /** Settles once the run has started; `changed` says when it ends. */
  async start(chatId: string, scope: GitDiffScope): Promise<void> {
    if (this.closed) return
    // Claimed before anything is awaited, so two presses can't pay for two.
    if (this.runs.has(chatId)) throw new Error(TOUR_RUNNING)
    const run = { scope, ctl: new AbortController() }
    this.runs.set(chatId, run)
    let meta: ChatMeta | null
    try {
      meta = await this.d.chat(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`)
      if (chatSource(meta) === 'private') throw new Error(PRIVATE_REFUSAL)
      if (meta.inFlight) throw new Error(TOUR_BUSY)
    } catch (err) {
      if (this.runs.get(chatId) === run) this.runs.delete(chatId)
      throw err
    }
    if (this.runs.get(chatId) !== run) return // cancelled meanwhile
    this.d.changed(chatId)
    void this.run(meta, scope, run)
  }

  cancel(chatId: string): void {
    const run = this.runs.get(chatId)
    if (!run) return
    this.runs.delete(chatId)
    run.ctl.abort()
    this.d.changed(chatId)
  }

  /** A deleted chat: its run ends and its tours go. */
  forget(chatId: string): void {
    this.runs.get(chatId)?.ctl.abort()
    this.runs.delete(chatId)
    for (const scope of ['uncommitted', 'base'] as const) this.kept.delete(keyOf(chatId, scope))
  }

  close(): void {
    this.closed = true
    for (const run of this.runs.values()) run.ctl.abort()
    this.runs.clear()
    this.kept.clear()
  }

  private async isStale(chatId: string, tour: DiffTour): Promise<boolean> {
    try {
      const meta = await this.d.chat(chatId)
      return meta === null || (await this.d.git.fingerprint(meta, tour.scope, () => this.d.items(chatId))) !== tour.fingerprint
    } catch {
      return true // not known to match, so not shown as current
    }
  }

  private async run(meta: ChatMeta, scope: GitDiffScope, run: { ctl: AbortController }): Promise<void> {
    const key = keyOf(meta.id, scope)
    let got: Kept
    try {
      got = { tour: await this.make(meta, scope, run.ctl.signal), error: null }
    } catch (err) {
      const ours = err instanceof TourError || err instanceof GitError
      if (!ours && !run.ctl.signal.aborted) {
        // Only the code: neither the diff nor the chat may reach a log.
        const code = (err as { code?: unknown } | null)?.code
        console.error('diff tour failed:', meta.id, typeof code === 'string' ? code : 'error')
      }
      got = { tour: this.kept.get(key)?.tour ?? null, error: ours ? err.message : TOUR_NO_ANSWER }
    }
    // Cancelled, or the chat is gone: whatever came is dropped.
    if (this.runs.get(meta.id) !== run) return
    this.runs.delete(meta.id)
    this.kept.delete(key)
    this.kept.set(key, got)
    for (const old of this.kept.keys()) {
      if (this.kept.size <= TOURS_MAX) break
      this.kept.delete(old)
    }
    this.d.changed(meta.id)
  }

  private async make(meta: ChatMeta, scope: GitDiffScope, signal: AbortSignal): Promise<DiffTour> {
    const items = (): Promise<readonly ChatItem[]> => this.d.items(meta.id)
    const snap = await this.d.git.snapshot(meta, scope, items, (path, from) => skipReason(path, from) !== null)
    if (snap === null || snap.files.length === 0) throw new TourError(TOUR_NO_CHANGES)
    const secrets = this.d.secrets()
    const diff = diffInput(snap.files, secrets)
    const chat = chatInput(await items(), secrets)
    const base = {
      scope,
      fingerprint: snap.fingerprint,
      at: this.d.now(),
      leftOut: diff.leftOut,
      files: snap.files.length,
      chatCut: chat.cut
    }
    // Nothing to read: the list of what was left out is the whole answer, and it is free.
    if (diff.hunks.length === 0) return { ...base, summary: '', stops: [], hunks: [], uncovered: [], partly: [] }
    if (signal.aborted) throw new TourError(TOUR_NO_ANSWER)
    const leftOut = diff.leftOut.map((l) => ({ ...l, path: promptPath(l.path, secrets) }))
    const raw = await this.d.call(meta.id, { chat: chat.text, diff: diff.text, leftOut }, signal)
    const valid = validateTour(raw, { hunks: diff.hunks, messages: chat.messages })
    if (valid === null) throw new TourError(TOUR_NO_ANSWER)
    const shown = new Set(valid.stops.flatMap((s) => s.hunkIds))
    return { ...base, ...valid, hunks: diff.hunks.filter((h) => shown.has(h.id)), ...coverageOf(diff.hunks, valid.stops) }
  }
}
