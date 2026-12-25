import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeGit } from '../../../src/core/git/git'
import { FolderCapture } from '../../../src/core/teleport/folder'
import { isolatedGitEnv } from '../../support/gitEnv'
import { writeFakeNodeBin } from '../../support/fakeBin'
import { symlinksWork } from '../../support/platform'

export const testGit = makeGit(() => ({
  ...isolatedGitEnv(),
  GIT_AUTHOR_NAME: 'Teleport Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Teleport Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}))
let dir: string
let repo: string
let capture: FolderCapture
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'teleport-'))
  repo = join(dir, 'repo')
  await mkdir(repo)
  await testGit(['init', '-b', 'main'], repo)
  await writeFile(join(repo, 'a'), 'base')
  await testGit(['add', '.'], repo)
  await testGit(['commit', '-m', 'base'], repo)
  capture = new FolderCapture({ git: testGit, tmp: dir })
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})
it('captures staged and working trees without changing the index, objects or files', async () => {
  await writeFile(join(repo, 'a'), 'staged')
  await testGit(['add', '.'], repo)
  await writeFile(join(repo, 'a'), 'working')
  await writeFile(join(repo, process.platform === 'win32' ? '- odd 名前' : '- odd\n名前'), 'new')
  const index = await readFile(join(repo, '.git', 'index'))
  const status = await testGit(['status', '--porcelain=v2', '-z'], repo)
  const objects = await testGit(['count-objects', '-v'], repo)
  const c = await capture.capture(repo, 'repo', [])
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  expect(await testGit(['status', '--porcelain=v2', '-z'], repo)).toEqual(status)
  expect(await testGit(['count-objects', '-v'], repo)).toEqual(objects)
  expect(c.state.index).not.toBe(c.state.tree)
  await capture.pack(c, repo, [], join(dir, 'objects.pack'))
  expect((await readFile(join(dir, 'objects.pack'))).subarray(0, 4).toString()).toBe('PACK')
  await capture.dispose(c)
})
it('refuses operations in progress', async () => {
  await writeFile(join(repo, '.git', 'MERGE_HEAD'), 'a'.repeat(40))
  await expect(capture.capture(repo, 'repo', [])).rejects.toThrow('Finish the merge')
})
it('supports unborn and detached heads', async () => {
  await testGit(['checkout', '--detach'], repo)
  const detached = await capture.capture(repo, 'repo', [])
  expect(detached.state.branch).toBeNull()
  await capture.dispose(detached)
  const empty = join(dir, 'empty')
  await mkdir(empty)
  await testGit(['init', '-b', 'main'], empty)
  const c = await capture.capture(empty, 'repo', [])
  expect(c.state.head).toBeNull()
  await capture.dispose(c)
})
it('leaves out application links even when not ignored', async () => {
  const { symlink } = await import('node:fs/promises')
  await symlink(dir, join(repo, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const a = await capture.capture(repo, 'repo', ['node_modules'])
  expect(a.state.tree).toBe(a.state.index)
  await capture.dispose(a)
})
it('never signs or runs fsmonitor and commit hooks', async () => {
  await testGit(['config', 'commit.gpgSign', 'true'], repo)
  await testGit(['config', 'gpg.program', 'missing-teleport-signing-program'], repo)
  await testGit(['config', 'core.fsmonitor', 'missing-teleport-monitor'], repo)
  const hooks = join(dir, 'hooks')
  await mkdir(hooks)
  const marker = join(dir, 'hook-ran')
  writeFakeNodeBin(hooks, 'pre-commit', `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'ran')`)
  await testGit(['config', 'core.hooksPath', hooks], repo)
  const c = await capture.capture(repo, 'repo', [])
  expect(c.state.index).toBe(c.state.tree)
  await expect(readFile(marker)).rejects.toThrow()
  await capture.dispose(c)
})
it('handles linked worktrees with split indexes', async () => {
  const linked = join(dir, 'linked')
  await testGit(['worktree', 'add', '-b', 'topic', linked], repo)
  await testGit(['update-index', '--split-index'], linked)
  const indexPath = (await testGit(['rev-parse', '--git-path', 'index'], linked)).stdout.trim()
  const before = await readFile(indexPath)
  await writeFile(join(linked, 'a'), 'changed')
  const c = await capture.capture(linked, 'repo', [])
  expect(c.state.tree).not.toBe(c.state.index)
  expect(await readFile(indexPath)).toEqual(before)
  await capture.dispose(c)
})
it('captures scratch without initializing the folder', async () => {
  const scratch = join(dir, 'scratch')
  await mkdir(scratch)
  await writeFile(join(scratch, 'note'), 'hello')
  const c = await capture.capture(scratch, 'scratch', [])
  expect(c.state.head).toBeNull()
  expect(await readFile(join(scratch, 'note'), 'utf8')).toBe('hello')
  await expect(readFile(join(scratch, '.git'))).rejects.toThrow()
  await capture.dispose(c)
})
it('refuses an unmerged index without changing it', async () => {
  const blob = (await testGit(['hash-object', '-w', '--stdin'], repo, { input: 'conflict' })).stdout.trim()
  await testGit(['update-index', '--index-info'], repo, {
    input: `0 ${'0'.repeat(40)}\ta\n100644 ${blob} 1\ta\n100644 ${blob} 2\ta\n100644 ${blob} 3\ta\n`
  })
  const before = await readFile(join(repo, '.git', 'index'))
  await expect(capture.capture(repo, 'repo', [])).rejects.toThrow('Finish the merge')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(before)
})
it('distinguishes application scratch folders from arbitrary non-repositories', async () => {
  const own = join(dir, 'zumibot', 'cache', '2026-12-23-abcdef')
  await mkdir(own, { recursive: true })
  expect((await capture.kindOf(own)).kind).toBe('scratch')
  expect((await capture.kindOf(dir)).kind).toBe('none')
  expect(await capture.kindOf(repo)).toMatchObject({ kind: 'repo', sub: '' })
})
it('uses existing object alternates and streams a pack beyond the text output cap', async () => {
  const { randomBytes } = await import('node:crypto')
  const shared = join(dir, 'shared')
  await testGit(['clone', '--shared', repo, shared], dir)
  const bytes = randomBytes(17 * 1024 * 1024)
  await writeFile(join(shared, 'binary'), bytes)
  const c = await capture.capture(shared, 'repo', [])
  const pack = join(dir, 'large.pack')
  await capture.pack(c, shared, [], pack)
  expect((await readFile(pack)).length).toBeGreaterThan(16 * 1024 * 1024)
  await capture.dispose(c)
})
it('preserves wrapper errors for missing cwd and missing git', async () => {
  await expect(testGit(['status'], join(dir, 'missing'))).rejects.toThrow('Folder not found')
  const missing = makeGit(() => ({ ...isolatedGitEnv(), PATH: '' }))
  await expect(missing(['status'], repo)).rejects.toThrow('git not found')
})
it('resolves a symlinked cwd before computing the subfolder', async () => {
  const { symlink } = await import('node:fs/promises')
  await mkdir(join(repo, 'inside'))
  const alias = join(dir, 'alias')
  await symlink(repo, alias, process.platform === 'win32' ? 'junction' : 'dir')
  expect((await capture.kindOf(join(alias, 'inside'))).sub).toBe('inside')
})
// A real symlink on Windows too: git follows a junction as if it were a plain folder.
it.skipIf(!symlinksWork)('captures a tracked directory replaced by a symlink without traversing it', async () => {
  const { symlink } = await import('node:fs/promises')
  await mkdir(join(repo, 'tracked'))
  await writeFile(join(repo, 'tracked', 'file'), 'old')
  await testGit(['add', '.'], repo)
  await testGit(['commit', '-m', 'directory'], repo)
  await rm(join(repo, 'tracked'), { recursive: true })
  await symlink(dir, join(repo, 'tracked'), 'dir')
  const c = await capture.capture(repo, 'repo', [])
  const pack = join(dir, 'link.pack')
  await capture.pack(c, repo, [], pack)
  expect(c.state.tree).not.toBe(c.state.index)
})
it('excludes nested repositories with and without a commit', async () => {
  for (const name of ['empty-nested', 'committed-nested']) {
    const nested = join(repo, name)
    await mkdir(nested)
    await testGit(['init', '-b', 'main'], nested)
    await writeFile(join(nested, 'file'), 'nested')
    if (name === 'committed-nested') {
      await testGit(['add', '.'], nested)
      await testGit(['commit', '-m', 'nested'], nested)
    }
  }
  const c = await capture.capture(repo, 'repo', [])
  expect(c.state.tree).toBe(c.state.index)
})
it('excludes scratch node_modules at every depth', async () => {
  const scratch = join(dir, 'scratch')
  await mkdir(join(scratch, 'pkg', 'node_modules'), { recursive: true })
  await mkdir(join(scratch, 'node_modules'))
  await writeFile(join(scratch, 'node_modules', 'dep'), 'dependency')
  await writeFile(join(scratch, 'pkg', 'node_modules', 'dep'), 'dependency')
  const c = await capture.capture(scratch, 'scratch', [])
  expect(c.state.tree).toBe(c.state.index)
})
it('filters haves absent from this repo', async () => {
  const c = await capture.capture(repo, 'repo', [])
  await expect(capture.pack(c, repo, ['f'.repeat(40)], join(dir, 'filtered.pack'))).resolves.toBeUndefined()
})
it('lists ignored directories with a bounded walk and supports scratch', async () => {
  await writeFile(join(repo, '.gitignore'), 'node_modules/\nsecrets/\n')
  await mkdir(join(repo, 'node_modules'))
  await mkdir(join(repo, 'secrets'))
  await writeFile(join(repo, 'node_modules', 'dep'), 'dependency')
  for (let n = 0; n < 205; n++) await writeFile(join(repo, 'secrets', String(n)), 'secret')
  const listed = await capture.ignored(repo, 'repo', [])
  expect(listed.files).toHaveLength(200)
  expect(listed.more).toBe(true)
  expect(listed.files.every((f) => f.path.startsWith('secrets/'))).toBe(true)
  const scratch = join(dir, 'scratch')
  await mkdir(scratch)
  await writeFile(join(scratch, '.gitignore'), '.env\n')
  await writeFile(join(scratch, '.env'), 'secret')
  expect(await capture.ignored(scratch, 'scratch', [])).toEqual({ files: [{ path: '.env', bytes: 6 }], more: false })
})
it('uses long timeouts for capture and packing', async () => {
  const calls: { args: string[]; timeout?: number }[] = []
  const watched = new FolderCapture({
    tmp: dir,
    git: async (args, cwd, o) => {
      calls.push({ args, timeout: o?.timeoutMs })
      return testGit(args, cwd, o)
    }
  })
  const c = await watched.capture(repo, 'repo', [])
  await watched.pack(c, repo, [], join(dir, 'timed.pack'))
  for (const call of calls.filter((c) => c.args.some((a) => ['add', 'write-tree', 'pack-objects'].includes(a))))
    expect(call.timeout).toBe(600_000)
})
it('wraps stream failures without exposing their paths', async () => {
  const { Readable } = await import('node:stream')
  const { GitError } = await import('../../../src/core/git/git')
  const input = new Readable({
    read() {
      this.destroy(new Error('/private/input-path'))
    }
  })
  const inputError = await testGit(['hash-object', '--stdin'], repo, { input }).catch((e: unknown) => e)
  expect(inputError).toBeInstanceOf(GitError)
  expect((inputError as Error).message).not.toContain('/private')
  const outputError = await testGit(['show', 'HEAD:a'], repo, { stdoutFile: join(dir, 'missing', 'output') }).catch((e: unknown) => e)
  expect(outputError).toBeInstanceOf(GitError)
  expect((outputError as Error).message).not.toContain(dir)
})
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('skips unreadable directories when collecting facts', async () => {
  const { chmod } = await import('node:fs/promises')
  const unreadable = join(repo, 'unreadable')
  await mkdir(unreadable)
  await chmod(unreadable, 0)
  try {
    await expect(capture.facts(repo)).resolves.toMatchObject({ nested: [] })
  } finally {
    await chmod(unreadable, 0o700)
  }
})

it("reports git's own reason when it quits before reading its input", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'teleport-early-'))
  const git = makeGit(() => process.env)
  await expect(git(['index-pack', '--stdin', '--no-such-flag'], dir, { input: 'x'.repeat(4 * 1024 * 1024) })).rejects.not.toThrow(
    /stream failed|timed out/
  )
  await rm(dir, { recursive: true, force: true })
})
