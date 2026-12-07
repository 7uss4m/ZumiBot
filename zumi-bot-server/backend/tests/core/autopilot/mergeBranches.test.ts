import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mergeBranches } from '../../../src/core/autopilot/mergeBranches'
import { makeGit } from '../../../src/core/git/git'
import { isolatedGitEnv } from '../../support/gitEnv'

const git = makeGit(() => ({
  ...isolatedGitEnv(),
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}))
let dir: string
let repo: string

const commitOn = async (branch: string, file: string, text: string) => {
  await git(['checkout', '-q', '-b', branch, 'main'], repo)
  await writeFile(join(repo, file), text)
  await git(['add', '.'], repo)
  await git(['commit', '-q', '-m', branch], repo)
  await git(['checkout', '-q', 'main'], repo)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'merge-'))
  repo = join(dir, 'repo')
  await mkdir(repo)
  await git(['init', '-q', '-b', 'main'], repo)
  await writeFile(join(repo, 'shared.txt'), 'base\n')
  await git(['add', '.'], repo)
  await git(['commit', '-q', '-m', 'first'], repo)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('mergeBranches', () => {
  it('merges each branch in and returns the commit the card starts after', async () => {
    await commitOn('a', 'a.txt', 'a\n')
    await commitOn('b', 'b.txt', 'b\n')
    await commitOn('c', 'c.txt', 'c\n')
    const tree = join(dir, 'card')
    await git(['worktree', 'add', '-q', '-b', 'card', tree, 'a'], repo)
    const r = await mergeBranches(git, tree, ['b', 'c'])
    expect(r.ok).toBe(true)
    expect(await readFile(join(tree, 'b.txt'), 'utf8')).toBe('b\n')
    expect(await readFile(join(tree, 'c.txt'), 'utf8')).toBe('c\n')
    expect(r.ok && r.base).toBe((await git(['rev-parse', 'HEAD'], tree)).stdout.trim())
  })
  it('aborts a conflict, leaves the worktree clean and names the branch', async () => {
    await commitOn('a', 'shared.txt', 'from a\n')
    await commitOn('b', 'shared.txt', 'from b\n')
    const tree = join(dir, 'card')
    await git(['worktree', 'add', '-q', '-b', 'card', tree, 'a'], repo)
    expect(await mergeBranches(git, tree, ['b'])).toEqual({ ok: false, branch: 'b' })
    expect((await git(['status', '--porcelain'], tree)).stdout).toBe('')
    expect(await readFile(join(tree, 'shared.txt'), 'utf8')).toBe('from a\n')
  })
})
