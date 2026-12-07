import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createEpicBranch } from '../../../src/core/autopilot/epicBranch'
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
let origin: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'epic-'))
  repo = join(dir, 'repo')
  origin = join(dir, 'origin.git')
  await git(['init', '--bare', '-b', 'main', origin], dir)
  await mkdir(repo)
  await git(['init', '-b', 'main'], repo)
  await writeFile(join(repo, 'a.txt'), 'a')
  await git(['add', '.'], repo)
  await git(['commit', '-m', 'first'], repo)
  await git(['remote', 'add', 'origin', origin], repo)
  await git(['push', '-u', 'origin', 'main'], repo)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('createEpicBranch', () => {
  it('commits the spec on a new pushed branch and leaves the checkout alone', async () => {
    await mkdir(join(repo, 'docs/specs'), { recursive: true })
    await writeFile(join(repo, 'docs/specs/s.md'), '# Spec')
    await createEpicBranch({
      git,
      repo,
      branch: 'autopilot/csv-abc123',
      specPath: join(repo, 'docs/specs/s.md'),
      message: 'Autopilot spec: CSV'
    })
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).stdout.trim()).toBe('main')
    expect((await git(['status', '--porcelain'], repo)).stdout).toBe('?? docs/\n')
    expect((await git(['show', 'autopilot/csv-abc123:docs/specs/s.md'], repo)).stdout).toBe('# Spec')
    expect((await git(['branch', '--list', 'autopilot/csv-abc123'], origin)).stdout).toContain('autopilot/csv-abc123')
    expect((await git(['worktree', 'list'], repo)).stdout.trim().split('\n')).toHaveLength(1)
  })
  it('refuses a branch outside autopilot/', async () => {
    await expect(createEpicBranch({ git, repo, branch: 'main', specPath: join(repo, 'a.txt'), message: 'x' })).rejects.toThrow(/autopilot/)
  })
})
