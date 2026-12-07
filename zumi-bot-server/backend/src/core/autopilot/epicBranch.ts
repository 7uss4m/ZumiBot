import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import type { Git } from '../git/git'

const PUSH_TIMEOUT_MS = 300_000

/**
 * The run's epic branch: made from the repo's HEAD in a throwaway worktree, so the user's own checkout is never touched,
 * with the spec committed on it, then pushed. Never forced, never the default branch (its name is always autopilot/…).
 * Every card branches from it and every PR targets it.
 */
export async function createEpicBranch(o: { git: Git; repo: string; branch: string; specPath: string; message: string }): Promise<void> {
  if (!o.branch.startsWith('autopilot/')) throw new Error('An epic branch is always autopilot/…')
  const top = (await o.git(['rev-parse', '--show-toplevel'], o.repo)).stdout.trim()
  const dir = await mkdtemp(join(tmpdir(), 'zumibot-epic-'))
  const tree = join(dir, 'tree')
  try {
    await o.git(['worktree', 'add', '-b', o.branch, tree, 'HEAD'], o.repo)
    // git prints the resolved top (/private/var on macOS, long names and / on Windows), so resolve the spec too.
    const [realTop, realSpec] = await Promise.all([realpath(top).catch(() => top), realpath(o.specPath).catch(() => o.specPath)])
    const rel = relative(realTop, realSpec)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('The spec is outside the repository')
    await mkdir(dirname(join(tree, rel)), { recursive: true })
    await copyFile(o.specPath, join(tree, rel))
    await o.git(['add', '--', rel], tree)
    await o.git(['commit', '-m', o.message, '--', rel], tree)
    await o.git(['push', '-u', 'origin', o.branch], tree, { timeoutMs: PUSH_TIMEOUT_MS })
  } finally {
    // The branch stays; only the throwaway checkout goes.
    await o.git(['worktree', 'remove', tree], o.repo).catch(() => undefined)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    await o.git(['worktree', 'prune'], o.repo).catch(() => undefined)
  }
}
