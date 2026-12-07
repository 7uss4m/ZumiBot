import type { Git } from '../git/git'

/**
 * Merges the other dependencies' branches into a card's fresh worktree (slice 6), so it starts from all their work. A merge
 * commit each, never a rebase or a reset. A conflict is aborted, leaving the worktree as it was, and named for the card's
 * blocked reason. Returns the commit the card's own work starts after: its review and PR count only what follows.
 */
export async function mergeBranches(
  git: Git,
  root: string,
  branches: readonly string[]
): Promise<{ ok: true; base: string } | { ok: false; branch: string }> {
  for (const branch of branches) {
    try {
      await git(['merge', '--no-ff', '--no-edit', '-m', `Autopilot: start from ${branch}`, branch], root)
    } catch {
      await git(['merge', '--abort'], root).catch(() => undefined)
      return { ok: false, branch }
    }
  }
  return { ok: true, base: (await git(['rev-parse', 'HEAD'], root)).stdout.trim() }
}
