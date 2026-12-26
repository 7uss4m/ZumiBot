import type { StatusEntry } from '@zumibot/shared/gitChanges'
import type { ChatMeta } from '@zumibot/shared/types'
import type { ItemsLoader } from './agentTree'
import { NO_CHANGE, type GitChangesService } from './changes'
import type { Git } from './git'

const TIMEOUT_MS = 60_000
/** A repo's own hooks run in a commit, and a lint or test hook takes minutes. */
export const COMMIT_TIMEOUT_MS = 10 * 60_000
// `git clean` takes its paths as arguments only: kept well under Windows' command-line limit.
const ARGS_MAX = 8_000

export const MOVED = 'This chat now works in another folder. Look at the refreshed list and try again.'
export const NOTHING_STAGED = 'Nothing is staged to commit.'
export const EMPTY_MESSAGE = 'Write a commit message first.'
export const HAS_CONFLICTS = 'Some files have merge conflicts. Resolve and stage them first.'

// A path is a name, never a pattern: `a[1].ts` must not match `a1.ts`.
const LITERAL = '--literal-pathspecs'
const FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul']

/** Why this file's unstaged change can't be discarded, or null. */
function discardRefusal(e: StatusEntry): string | null {
  if (e.submodule) return `${e.path} is a submodule. Discard its changes inside it.`
  if (e.path.endsWith('/')) return `${e.path} is a git repository of its own, so it is not deleted.`
  // `git add -N`: the index holds an empty file, so a restore would empty the real one.
  if (e.work === 'added') return `${e.path} is marked to be added. Stage it, then unstage it, to discard it.`
  return null
}

/**
 * The Changes panel's writes (docs/architecture/git-commit.md). Each one reads the status again and touches only files it
 * lists now, so a made-up path does nothing and ZumiBot's own links are never staged.
 */
export class GitStaging {
  constructor(
    private readonly git: Git,
    private readonly changes: Pick<GitChangesService, 'uncommitted'>
  ) {}

  /** `paths` null: every unstaged file. A conflicted file is staged (marked resolved) only when it is named. */
  async stage(meta: ChatMeta, items: ItemsLoader, top: string, paths: readonly string[] | null): Promise<void> {
    const entries = await this.read(meta, items, top)
    const want = paths === null ? null : new Set(paths)
    await this.add(
      top,
      entries.filter((e) => (want === null ? e.work !== undefined : want.has(e.path) && (e.work !== undefined || e.kind === 'conflicted')))
    )
  }

  async unstage(meta: ChatMeta, items: ItemsLoader, top: string, paths: readonly string[] | null): Promise<void> {
    const entries = await this.read(meta, items, top)
    const want = paths === null ? null : new Set(paths)
    const picked = entries.filter((e) => e.index !== undefined && (want === null || want.has(e.path)))
    if (picked.length === 0) throw new Error(NO_CHANGE)
    // Both sides of a rename: with the new name alone, the old one would stay staged as deleted.
    const names = picked.flatMap((e) => (e.index === 'renamed' && e.from !== undefined ? [e.path, e.from] : [e.path]))
    await this.run(['reset', '-q'], top, names)
  }

  /**
   * Puts tracked files back as they are staged (or committed), and deletes untracked ones for good. The files are always
   * named: one that an agent made after the user confirmed must not go with them.
   */
  async discard(meta: ChatMeta, items: ItemsLoader, top: string, paths: readonly string[]): Promise<void> {
    const entries = await this.read(meta, items, top)
    const want = new Set(paths)
    const picked = entries.filter((e) => e.work !== undefined && want.has(e.path))
    if (picked.length === 0) throw new Error(NO_CHANGE)
    const able = picked.filter((e) => discardRefusal(e) === null)
    if (able.length === 0) throw new Error(discardRefusal(picked[0]) ?? NO_CHANGE)
    const tracked = able.filter((e) => e.work !== 'untracked').map((e) => e.path)
    if (tracked.length > 0) await this.run(['checkout', '-q'], top, tracked)
    const loose = able.filter((e) => e.work === 'untracked').map((e) => e.path)
    for (const batch of batches(loose)) await this.git([LITERAL, 'clean', '-f', '-q', '--', ...batch], top, { timeoutMs: TIMEOUT_MS })
  }

  /** Commits what is staged; `stageAll` stages every change first. The repo's hooks and the user's git identity apply. */
  async commit(meta: ChatMeta, items: ItemsLoader, top: string, message: string, stageAll: boolean): Promise<void> {
    const text = message.trim()
    if (text === '') throw new Error(EMPTY_MESSAGE)
    const entries = await this.read(meta, items, top)
    if (entries.some((e) => e.kind === 'conflicted')) throw new Error(HAS_CONFLICTS)
    const unstaged = stageAll ? entries.filter((e) => e.work !== undefined) : []
    if (unstaged.length === 0 && !entries.some((e) => e.index !== undefined)) throw new Error(NOTHING_STAGED)
    if (unstaged.length > 0) await this.add(top, unstaged)
    await this.git(['commit', '-q', '-F', '-'], top, { timeoutMs: COMMIT_TIMEOUT_MS, input: `${text}\n` })
  }

  private async read(meta: ChatMeta, items: ItemsLoader, top: string): Promise<StatusEntry[]> {
    const found = await this.changes.uncommitted(meta, items)
    if (found === null) throw new Error('Not in a git repository')
    // The agent moved to another worktree since the list was drawn: the same path there is another file.
    if (found.top !== top) throw new Error(MOVED)
    return found.entries
  }

  private async add(top: string, entries: readonly StatusEntry[]): Promise<void> {
    if (entries.length === 0) throw new Error(NO_CHANGE)
    await this.run(
      ['add', '-A'],
      top,
      entries.map((e) => e.path)
    )
  }

  private async run(cmd: string[], top: string, paths: readonly string[]): Promise<void> {
    await this.git([LITERAL, ...cmd, ...FROM_STDIN], top, { timeoutMs: TIMEOUT_MS, input: paths.map((p) => `${p}\0`).join('') })
  }
}

function batches(paths: readonly string[]): string[][] {
  const out: string[][] = []
  let room = 0
  for (const p of paths) {
    if (out.length === 0 || p.length + 1 > room) {
      out.push([])
      room = ARGS_MAX
    }
    out[out.length - 1].push(p)
    room -= p.length + 1
  }
  return out
}
