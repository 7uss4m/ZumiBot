import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { ChatMeta, ChatWorktree } from '@zumibot/shared/types'
import { GitChangesService, NO_CHANGE } from '../../../src/core/git/changes'
import { makeGit } from '../../../src/core/git/git'
import { EMPTY_MESSAGE, GitStaging, HAS_CONFLICTS, MOVED, NOTHING_STAGED } from '../../../src/core/git/staging'
import { isolatedGitEnv } from '../../support/gitEnv'

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8' })
const tmps: string[] = []
afterEach(async () => {
  await Promise.all(tmps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(join(root, rel, '..'), { recursive: true })
    await fs.writeFile(join(root, rel), body)
  }
}
async function makeRepo(files: Record<string, string>, commit = true): Promise<string> {
  const repo = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'zumibot-staging-')))
  tmps.push(repo)
  sh(repo, 'init', '-q', '-b', 'main')
  sh(repo, 'config', 'user.email', 't@example.com')
  sh(repo, 'config', 'user.name', 'T')
  sh(repo, 'config', 'core.autocrlf', 'false')
  await write(repo, files)
  if (commit) {
    sh(repo, 'add', '-A')
    sh(repo, 'commit', '-q', '-m', 'init')
  }
  return repo
}
const git = makeGit(isolatedGitEnv)
const s = new GitStaging(git, new GitChangesService(git))
const meta = (cwd: string, worktree?: Partial<ChatWorktree>): ChatMeta => ({ cwd, worktree }) as unknown as ChatMeta
const none = async (): Promise<never[]> => []
const status = (repo: string): string[] => sh(repo, 'status', '--porcelain', '-uall').split('\n').filter(Boolean)
const read = (repo: string, p: string): Promise<string> => fs.readFile(join(repo, p), 'utf8')

describe('stage and unstage', () => {
  it('stages named files only, a deletion and a new file too, and reads a path as a name, not a pattern', async () => {
    const repo = await makeRepo({ 'a[1].ts': 'a\n', 'a1.ts': 'a\n', 'gone.ts': 'g\n' })
    await write(repo, { 'a[1].ts': 'b\n', 'a1.ts': 'b\n', 'new dir/n.ts': 'n\n' })
    await fs.rm(join(repo, 'gone.ts'))
    await s.stage(meta(repo), none, repo, ['a[1].ts', 'gone.ts', 'new dir/n.ts'])
    expect(status(repo).sort()).toEqual([' M a1.ts', 'A  "new dir/n.ts"', 'D  gone.ts', 'M  a[1].ts'])
    await s.unstage(meta(repo), none, repo, ['a[1].ts'])
    expect(status(repo)).toContain(' M a[1].ts')
  })

  it("stages everything but ZumiBot's links, and unstages everything", async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' })
    await write(repo, { 'a.ts': 'b\n', 'n.ts': 'n\n', linked: 'x\n' })
    const m = meta(repo, { links: ['linked'] })
    await s.stage(m, none, repo, null)
    expect(status(repo)).toEqual(['M  a.ts', 'A  n.ts', '?? linked'])
    await s.unstage(m, none, repo, null)
    expect(status(repo)).toEqual([' M a.ts', '?? linked', '?? n.ts'])
  })

  it('unstages both names of a rename', async () => {
    const repo = await makeRepo({ 'old.ts': 'same\ntext\n' })
    sh(repo, 'mv', 'old.ts', 'new.ts')
    await s.unstage(meta(repo), none, repo, ['new.ts'])
    expect(status(repo)).toEqual([' D old.ts', '?? new.ts'])
  })

  it('works before the first commit', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' }, false)
    await s.stage(meta(repo), none, repo, null)
    expect(status(repo)).toEqual(['A  a.ts'])
    await s.unstage(meta(repo), none, repo, ['a.ts'])
    expect(status(repo)).toEqual(['?? a.ts'])
  })

  it('refuses a path that is not changed, and a list read from another folder', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' })
    await write(repo, { 'a.ts': 'b\n' })
    await expect(s.stage(meta(repo), none, repo, ['../x'])).rejects.toThrow(NO_CHANGE)
    await expect(s.stage(meta(repo), none, '/elsewhere', null)).rejects.toThrow(MOVED)
    await expect(s.discard(meta(repo), none, '/elsewhere', ['a.ts'])).rejects.toThrow(MOVED)
    expect(await read(repo, 'a.ts')).toBe('b\n')
  })
})

describe('discard', () => {
  it('restores tracked files, deletes untracked ones, and leaves every other file alone', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n', 'b.ts': 'b\n', 'gone.ts': 'g\n' })
    await write(repo, { 'a.ts': 'A\n', 'b.ts': 'B\n', 'n[1].ts': 'n\n', 'n1.ts': 'n\n' })
    await fs.rm(join(repo, 'gone.ts'))
    await s.discard(meta(repo), none, repo, ['a.ts', 'gone.ts', 'n[1].ts'])
    expect(status(repo)).toEqual([' M b.ts', '?? n1.ts'])
    expect(await read(repo, 'gone.ts')).toBe('g\n')
  })

  it('goes back to the staged version, never past it', async () => {
    const repo = await makeRepo({ 'a.ts': 'one\n' })
    await write(repo, { 'a.ts': 'staged\n' })
    sh(repo, 'add', 'a.ts')
    await write(repo, { 'a.ts': 'later\n' })
    await s.discard(meta(repo), none, repo, ['a.ts'])
    expect(await read(repo, 'a.ts')).toBe('staged\n')
    // Only staged now: nothing left to discard.
    await expect(s.discard(meta(repo), none, repo, ['a.ts'])).rejects.toThrow(NO_CHANGE)
    expect(status(repo)).toEqual(['M  a.ts'])
  })

  it('never deletes a repository inside the repo, or empties a file marked with add -N', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' })
    await write(repo, { 'inner/x.ts': 'x\n', 'later.ts': 'text\n' })
    sh(join(repo, 'inner'), 'init', '-q')
    sh(repo, 'add', '-N', 'later.ts')
    await expect(s.discard(meta(repo), none, repo, ['inner/'])).rejects.toThrow('repository of its own')
    await expect(s.discard(meta(repo), none, repo, ['later.ts'])).rejects.toThrow('marked to be added')
    expect(await read(repo, 'inner/x.ts')).toBe('x\n')
    expect(await read(repo, 'later.ts')).toBe('text\n')
  })

  it('deletes more untracked files than one command line takes', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' })
    const names = Array.from({ length: 120 }, (_, i) => `${'long-name-'.repeat(12)}${i}.txt`)
    await write(repo, Object.fromEntries(names.map((n) => [n, 'x\n'])))
    await s.discard(meta(repo), none, repo, names)
    expect(status(repo)).toEqual([])
  })
})

describe('commit', () => {
  it('commits only what is staged, with the message as written', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n', 'b.ts': 'b\n' })
    await write(repo, { 'a.ts': 'A\n', 'b.ts': 'B\n' })
    await s.stage(meta(repo), none, repo, ['a.ts'])
    await s.commit(meta(repo), none, repo, '  Change a\n\n# not a comment\n-- "quoted" $HOME\n', false)
    expect(sh(repo, 'log', '-1', '--format=%B').trim()).toBe('Change a\n\n# not a comment\n-- "quoted" $HOME')
    expect(status(repo)).toEqual([' M b.ts'])
  })

  it('stages everything first when asked to', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' })
    await write(repo, { 'a.ts': 'A\n', 'n.ts': 'n\n' })
    await expect(s.commit(meta(repo), none, repo, 'All', false)).rejects.toThrow(NOTHING_STAGED)
    await s.commit(meta(repo), none, repo, 'All', true)
    expect(status(repo)).toEqual([])
  })

  it('refuses an empty message and open conflicts, and stages a conflicted file only by name', async () => {
    const repo = await makeRepo({ 'a.ts': 'a\n' })
    sh(repo, 'checkout', '-q', '-b', 'other')
    await write(repo, { 'a.ts': 'other\n' })
    sh(repo, 'commit', '-q', '-am', 'other')
    sh(repo, 'checkout', '-q', 'main')
    await write(repo, { 'a.ts': 'main\n' })
    sh(repo, 'commit', '-q', '-am', 'main')
    expect(() => sh(repo, 'merge', '-q', 'other')).toThrow()
    await expect(s.commit(meta(repo), none, repo, ' \n', true)).rejects.toThrow(EMPTY_MESSAGE)
    await expect(s.commit(meta(repo), none, repo, 'Merge', true)).rejects.toThrow(HAS_CONFLICTS)
    await expect(s.stage(meta(repo), none, repo, null)).rejects.toThrow(NO_CHANGE)
    await write(repo, { 'a.ts': 'both\n' })
    await s.stage(meta(repo), none, repo, ['a.ts'])
    await s.commit(meta(repo), none, repo, 'Merge', false)
    expect(sh(repo, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2)
  })
})
