import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeGit } from '../../../src/core/git/git'
import { FolderCapture } from '../../../src/core/teleport/folder'
import { FolderPlacer } from '../../../src/core/teleport/place'
import { WorktreeService } from '../../../src/core/git/worktrees'
import { isolatedGitEnv } from '../../support/gitEnv'
const git = makeGit(() => ({
  ...isolatedGitEnv(),
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}))
const oddName = process.platform === 'win32' ? '- new 名前' : '- new\n名前'
let dir: string
let source: string
let target: string
let capture: FolderCapture
let placer: FolderPlacer
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'place-'))
  source = join(dir, 'source')
  target = join(dir, 'target')
  await mkdir(source)
  await git(['init', '-b', 'main'], source)
  await writeFile(join(source, 'a'), 'base')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'base'], source)
  await git(['clone', source, target], dir)
  capture = new FolderCapture({ git, tmp: dir })
  const worktrees = new WorktreeService({
    git,
    store: { list: async () => [], patchInPlace: async () => null },
    push: () => {},
    hex: () => 'abcdef',
    log: () => {}
  })
  placer = new FolderPlacer({ git, tmp: dir, capture, worktrees })
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})
async function incoming() {
  const c = await capture.capture(source, 'repo', [])
  const pack = join(dir, 'incoming.pack')
  await capture.pack(c, source, [], pack)
  return {
    kind: 'repo' as const,
    pack,
    index: c.index,
    work: c.work,
    head: c.state.head,
    branch: c.state.branch,
    sub: '',
    ownBranch: false,
    ignoredDir: null
  }
}
it('places in another worktree and leaves main alone', async () => {
  await writeFile(join(source, 'a'), 'staged')
  await git(['add', '.'], source)
  await writeFile(join(source, 'a'), 'working')
  await writeFile(join(source, oddName), 'new')
  const before = await git(['rev-parse', 'main'], target)
  const result = await placer.place(await incoming(), { source: target, shared: false, slug: 'trip' })
  expect(result.inPlace).toBe(false)
  expect(await readFile(join(result.root, 'a'), 'utf8')).toBe('working')
  expect(await readFile(join(result.root, oddName), 'utf8')).toBe('new')
  expect((await git(['diff', '--cached'], result.root)).stdout).toContain('+staged')
  expect(await git(['rev-parse', 'main'], target)).toEqual(before)
  expect(await readFile(join(target, 'a'), 'utf8')).toBe('base')
})
it('returns in place only while home matches', async () => {
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, 'a'), 'return')
  const result = await placer.place(await incoming(), { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(result.inPlace).toBe(true)
  expect(await readFile(join(target, 'a'), 'utf8')).toBe('return')
})
it('keeps changed home intact', async () => {
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(target, 'a'), 'local')
  const result = await placer.place(await incoming(), { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(result.changedHere).toBe(true)
  expect(await readFile(join(target, 'a'), 'utf8')).toBe('local')
})
it('rejects broken packs before making a worktree or ref', async () => {
  const i = await incoming()
  await writeFile(i.pack, 'PACK')
  const refs = await git(['show-ref'], target)
  const trees = await git(['worktree', 'list', '--porcelain'], target)
  await expect(placer.place(i, { source: target, shared: false, slug: 'trip' })).rejects.toThrow()
  expect(await git(['show-ref'], target)).toEqual(refs)
  expect(await git(['worktree', 'list', '--porcelain'], target)).toEqual(trees)
})
it('returns new commits, deletions, and untracked files in place', async () => {
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, 'commit'), 'new commit')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'new'], source)
  await rm(join(source, 'a'))
  await writeFile(join(source, 'loose'), 'untracked')
  const result = await placer.place(await incoming(), { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(result.inPlace).toBe(true)
  expect((await git(['rev-parse', 'HEAD'], target)).stdout).toBe((await git(['rev-parse', 'HEAD'], source)).stdout)
  expect(await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], target)).toEqual(
    await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], source)
  )
  expect(await git(['diff', '--cached'], target)).toEqual(await git(['diff', '--cached'], source))
})
it('keeps differing ignored files and refuses a linked parent without changing home', async () => {
  const { symlink } = await import('node:fs/promises')
  await writeFile(join(target, '.git', 'info', 'exclude'), '.env\nlinked\n')
  await writeFile(join(target, '.env'), 'local')
  const home = await capture.capture(target, 'repo', [])
  const ignored = join(dir, 'ignored')
  await mkdir(ignored)
  await writeFile(join(ignored, '.env'), 'remote')
  const i = { ...(await incoming()), ignoredDir: ignored }
  const result = await placer.place(i, { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(result.keptIgnored).toEqual(['.env'])
  expect(await readFile(join(target, '.env'), 'utf8')).toBe('local')
  await symlink(dir, join(target, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const linkedHome = await capture.capture(target, 'repo', [])
  await mkdir(join(ignored, 'linked'))
  await writeFile(join(ignored, 'linked', 'secret'), 'no')
  const before = await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], target)
  const index = await readFile(join(target, '.git', 'index'))
  await expect(placer.place(i, { source: target, home: linkedHome.state, shared: false, slug: 'trip' })).rejects.toThrow('unsafe parent')
  expect(await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], target)).toEqual(before)
  expect(await readFile(join(target, '.git', 'index'))).toEqual(index)
  await expect(readFile(join(dir, 'secret'))).rejects.toThrow()
})
it('falls back if home advances by one commit', async () => {
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(target, 'local'), 'local commit')
  await git(['add', '.'], target)
  await git(['commit', '-m', 'local'], target)
  const before = await git(['rev-parse', 'HEAD'], target)
  const result = await placer.place(await incoming(), { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(result.inPlace).toBe(false)
  expect(await git(['rev-parse', 'HEAD'], target)).toEqual(before)
})
it('reproduces executable bits, symlinks and staged then edited files', async () => {
  const { chmod, lstat, readlink, symlink } = await import('node:fs/promises')
  await writeFile(join(source, 'run'), 'executable')
  if (process.platform !== 'win32') await chmod(join(source, 'run'), 0o755)
  if (process.platform !== 'win32') await symlink('run', join(source, 'alias'))
  await git(['add', '.'], source)
  await writeFile(join(source, 'run'), 'edited executable')
  const result = await placer.place(await incoming(), { source: target, shared: false, slug: 'trip' })
  expect(await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], result.root)).toEqual(
    await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z'], source)
  )
  expect(await git(['diff', '--cached'], result.root)).toEqual(await git(['diff', '--cached'], source))
  expect(await readFile(join(result.root, 'run'))).toEqual(await readFile(join(source, 'run')))
  if (process.platform !== 'win32') {
    expect((await lstat(join(result.root, 'run'))).mode & 0o111).toBe((await lstat(join(source, 'run'))).mode & 0o111)
    expect(await readlink(join(result.root, 'alias'))).toBe('run')
  }
})
it('never moves a diverged branch and imports commits the clone lacks', async () => {
  await git(['checkout', '-b', 'zumibot/topic'], source)
  await writeFile(join(source, 'remote'), 'remote')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'remote'], source)
  await git(['checkout', '-b', 'zumibot/topic'], target)
  await writeFile(join(target, 'local'), 'local')
  await git(['add', '.'], target)
  await git(['commit', '-m', 'local'], target)
  await git(['checkout', 'main'], target)
  const before = await git(['rev-parse', 'zumibot/topic'], target)
  const result = await placer.place(await incoming(), { source: target, shared: false, slug: 'trip' })
  expect(result.worktree?.branch).not.toBe('zumibot/topic')
  expect(await git(['rev-parse', 'zumibot/topic'], target)).toEqual(before)
  expect(await readFile(join(result.root, 'remote'), 'utf8')).toBe('remote')
})
it('places scratch snapshots and returns them in place', async () => {
  const scratch = join(dir, 'scratch')
  await mkdir(scratch)
  await writeFile(join(scratch, 'note'), 'hello')
  const c = await capture.capture(scratch, 'scratch', [])
  const pack = join(dir, 'scratch.pack')
  await capture.pack(c, scratch, [], pack)
  const i = {
    kind: 'scratch' as const,
    pack,
    index: c.index,
    work: c.work,
    head: null,
    branch: null,
    sub: '',
    ownBranch: false,
    ignoredDir: null
  }
  const home = await capture.capture(scratch, 'scratch', [])
  const result = await placer.place(i, { source: scratch, shared: false, slug: 'trip' })
  expect(await readFile(join(result.root, 'note'), 'utf8')).toBe('hello')
  const returned = await placer.place(i, { source: scratch, home: home.state, shared: false, slug: 'trip' })
  expect(returned.inPlace).toBe(true)
})
it('restores files, index and refs if the final ref update fails', async () => {
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, 'a'), 'committed')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'new'], source)
  const i = await incoming()
  await writeFile(join(target, '.git', 'refs', 'heads', 'main.lock'), 'busy')
  const beforeIndex = await readFile(join(target, '.git', 'index'))
  const beforeRef = await git(['rev-parse', 'HEAD'], target)
  await expect(placer.place(i, { source: target, home: home.state, shared: false, slug: 'trip' })).rejects.toThrow()
  expect(await readFile(join(target, 'a'), 'utf8')).toBe('base')
  expect(await readFile(join(target, '.git', 'index'))).toEqual(beforeIndex)
  expect(await git(['rev-parse', 'HEAD'], target)).toEqual(beforeRef)
})
it('places an unborn repository without inventing a HEAD', async () => {
  const empty = join(dir, 'empty')
  await mkdir(empty)
  await git(['init', '-b', 'main'], empty)
  await writeFile(join(empty, 'new'), 'new')
  const c = await capture.capture(empty, 'repo', [])
  const pack = join(dir, 'empty.pack')
  await capture.pack(c, empty, [], pack)
  const result = await placer.place(
    { kind: 'repo', pack, index: c.index, work: c.work, head: null, branch: 'main', sub: '', ownBranch: false, ignoredDir: null },
    { source: empty, shared: false, slug: 'trip' }
  )
  expect(await readFile(join(result.root, 'new'), 'utf8')).toBe('new')
  expect((await git(['rev-parse', '--verify', 'HEAD'], result.root, { allowExit: [128] })).code).toBe(128)
})
function withGit(wrapped: typeof git): FolderPlacer {
  const worktrees = new WorktreeService({
    git: wrapped,
    store: { list: async () => [], patchInPlace: async () => null },
    push: () => {},
    hex: () => 'fedcba',
    log: () => {}
  })
  return new FolderPlacer({ git: wrapped, tmp: dir, capture, worktrees })
}
it('takes the index lock before changing any worktree file', async () => {
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, 'a'), 'incoming')
  const i = await incoming()
  await writeFile(join(target, '.git', 'index.lock'), 'held')
  let touched = false
  const locked = withGit(async (args, cwd, o) => {
    if (cwd === target && args.includes('read-tree') && args.includes('-u')) touched = true
    return git(args, cwd, o)
  })
  await expect(locked.place(i, { source: target, home: home.state, shared: false, slug: 'trip' })).rejects.toThrow()
  expect(touched).toBe(false)
  expect(await readFile(join(target, 'a'), 'utf8')).toBe('base')
  expect(await readFile(join(target, '.git', 'index.lock'), 'utf8')).toBe('held')
})
it('falls back rather than overwrite an ignored file newly tracked by incoming work', async () => {
  await writeFile(join(target, '.git', 'info', 'exclude'), '.env\n')
  await writeFile(join(target, '.env'), 'local secret')
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, '.env'), 'incoming tracked file')
  const placed = await placer.place(await incoming(), { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(placed.inPlace).toBe(false)
  expect(placed.changedHere).toBe(true)
  expect(await readFile(join(target, '.env'), 'utf8')).toBe('local secret')
  expect(await readFile(join(placed.root, '.env'), 'utf8')).toBe('incoming tracked file')
})
it('rolls back only changed tree paths and preserves files written meanwhile', async () => {
  await writeFile(join(target, '.git', 'info', 'exclude'), 'node_modules/\n')
  await mkdir(join(target, 'node_modules'))
  await writeFile(join(target, 'node_modules', 'dep'), 'before')
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, 'a'), 'incoming commit')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'incoming'], source)
  const i = await incoming()
  const failing = withGit(async (args, cwd, o) => {
    if (cwd === target && args.includes('update-ref')) {
      await writeFile(join(target, 'meanwhile'), 'keep')
      await writeFile(join(target, 'node_modules', 'dep'), 'updated meanwhile')
      throw new Error('ref failed')
    }
    return git(args, cwd, o)
  })
  await expect(failing.place(i, { source: target, home: home.state, shared: false, slug: 'trip' })).rejects.toThrow('ref failed')
  expect(await readFile(join(target, 'a'), 'utf8')).toBe('base')
  expect(await readFile(join(target, 'meanwhile'), 'utf8')).toBe('keep')
  expect(await readFile(join(target, 'node_modules', 'dep'), 'utf8')).toBe('updated meanwhile')
})
it('keeps recovery data when git rollback fails', async () => {
  const { readdir } = await import('node:fs/promises')
  const home = await capture.capture(target, 'repo', [])
  await writeFile(join(source, 'a'), 'incoming commit')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'incoming'], source)
  const i = await incoming()
  let failed = false
  const failing = withGit(async (args, cwd, o) => {
    if (cwd === target && args.includes('update-ref')) {
      failed = true
      throw new Error('ref failed')
    }
    if (failed && args.includes('read-tree') && args.includes('-u')) throw new Error('rollback failed')
    return git(args, cwd, o)
  })
  await expect(failing.place(i, { source: target, home: home.state, shared: false, slug: 'trip' })).rejects.toThrow(/rollback.*kept/i)
  expect((await readdir(dir)).some((n) => n.startsWith('place-'))).toBe(true)
})
it.skipIf(process.platform === 'win32')('replaces a tracked symlink with a real directory in place', async () => {
  const { symlink } = await import('node:fs/promises')
  await symlink('a', join(source, 'linked'))
  await git(['add', '.'], source)
  await git(['commit', '-m', 'link'], source)
  await rm(target, { recursive: true })
  await git(['clone', source, target], dir)
  const home = await capture.capture(target, 'repo', [])
  await rm(join(source, 'linked'))
  await mkdir(join(source, 'linked'))
  await writeFile(join(source, 'linked', 'file'), 'real directory')
  const placed = await placer.place(await incoming(), { source: target, home: home.state, shared: false, slug: 'trip' })
  expect(placed.inPlace).toBe(true)
  expect(await readFile(join(target, 'linked', 'file'), 'utf8')).toBe('real directory')
})
it('does not report a missing home as changed and keeps the picked folder', async () => {
  const home = await capture.capture(target, 'repo', [])
  await mkdir(join(target, 'picked'))
  const i = { ...(await incoming()), sub: 'picked' }
  const placed = await placer.place(i, { source: target, home: { ...home.state, root: join(dir, 'gone') }, shared: false, slug: 'trip' })
  expect(placed.changedHere).toBe(false)
  expect(placed.worktree?.folder).toBe(join(target, 'picked'))
})
it('checks connectivity against the source refs with a long timeout', async () => {
  let checked = false
  const watched = withGit(async (args, cwd, o) => {
    if (args.includes('rev-list') && args.includes('--quiet')) {
      checked = true
      expect(cwd).toBe(target)
      expect(o?.env?.GIT_OBJECT_DIRECTORY).toContain('objects')
      expect(o?.env?.GIT_DIR).toBeUndefined()
      expect(o?.timeoutMs).toBe(600_000)
    }
    return git(args, cwd, o)
  })
  await watched.place(await incoming(), { source: target, shared: false, slug: 'trip' })
  expect(checked).toBe(true)
})
it('places SHA-256 objects using a matching temporary repository', async () => {
  await rm(source, { recursive: true })
  await rm(target, { recursive: true })
  await mkdir(source)
  await git(['init', '-b', 'main', '--object-format=sha256'], source)
  await writeFile(join(source, 'a'), 'sha256')
  await git(['add', '.'], source)
  await git(['commit', '-m', 'sha256'], source)
  await git(['clone', source, target], dir)
  const placed = await placer.place(await incoming(), { source: target, shared: false, slug: 'trip' })
  expect(await readFile(join(placed.root, 'a'), 'utf8')).toBe('sha256')
})
it('disables reference-transaction hooks and gives all heavy placement calls ten minutes', async () => {
  const { writeFakeNodeBin } = await import('../../support/fakeBin')
  const hooks = join(dir, 'hooks')
  const marker = join(dir, 'reference-hook-ran')
  await mkdir(hooks)
  writeFakeNodeBin(
    hooks,
    'reference-transaction',
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'ran')`
  )
  await git(['config', 'core.hooksPath', hooks], target)
  const watched = withGit(async (args, cwd, o) => {
    if (['index-pack', 'rev-list', 'read-tree'].some((a) => args.includes(a)) || (args.includes('worktree') && args.includes('add')))
      expect(o?.timeoutMs).toBe(600_000)
    if (args.includes('symbolic-ref') || args.includes('update-ref'))
      expect(args).toContain(`core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`)
    return git(args, cwd, o)
  })
  await watched.place(await incoming(), { source: target, shared: false, slug: 'trip' })
  await expect(readFile(marker)).rejects.toThrow()
})
