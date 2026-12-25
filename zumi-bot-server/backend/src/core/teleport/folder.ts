import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { delimiter, join, relative, resolve, sep } from 'node:path'
import { TELEPORT_CAPS, TELEPORT_TEXT, type FolderState, type IgnoredFile } from '@zumibot/shared/teleport'
import { isScratchFolder } from '@zumibot/shared/scratch'
import { isCachePath } from '@zumibot/shared/worktree'
import { safeRelPath } from '../backup/backupScope'
import type { Git, GitOptions } from '../git/git'

export interface Capture {
  state: FolderState
  index: string
  work: string
  objectsDir: string
  gitDir: string | null
}
const HEAVY = new Set(['add', 'write-tree', 'pack-objects', 'index-pack', 'rev-list', 'read-tree'])
export const teleportGit =
  (git: Git): Git =>
  (args, cwd, o) =>
    git(args, cwd, { ...o, ...(args.some((a) => HEAVY.has(a)) ? { timeoutMs: 600_000 } : {}) })
export const safeGit = [
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c',
  'core.splitIndex=false',
  '-c',
  'gc.auto=0',
  '-c',
  'commit.gpgSign=false'
]
const identity = {
  GIT_AUTHOR_NAME: 'ZumiBot',
  GIT_AUTHOR_EMAIL: 'teleport@zumibot.invalid',
  GIT_COMMITTER_NAME: 'ZumiBot',
  GIT_COMMITTER_EMAIL: 'teleport@zumibot.invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'
}
export class FolderCapture {
  private readonly options = new Map<Capture, GitOptions>()
  private readonly git: Git
  constructor(private readonly d: { git: Git; tmp: string }) {
    this.git = teleportGit(d.git)
  }
  async kindOf(cwd: string): Promise<{ kind: 'repo'; root: string; sub: string } | { kind: 'scratch' | 'none'; root: string; sub: '' }> {
    const r = await this.git([...safeGit, 'rev-parse', '--show-toplevel'], cwd, { allowExit: [128] })
    if (r.code === 0) {
      const root = resolve(r.stdout.replace(/\r?\n$/, ''))
      return {
        kind: 'repo',
        root,
        sub: relative(root, await realpath(cwd))
          .split(sep)
          .join('/')
      }
    }
    return { kind: isScratchFolder(cwd) ? 'scratch' : 'none', root: cwd, sub: '' }
  }
  async capture(root: string, kind: 'repo' | 'scratch', links: readonly string[]): Promise<Capture> {
    await mkdir(this.d.tmp, { recursive: true, mode: 0o700 })
    const temp = await mkdtemp(join(this.d.tmp, 'capture-'))
    const objectsDir = join(temp, 'objects')
    await mkdir(objectsDir)
    let gitDir: string | null = null
    let head: string | null = null
    let branch: string | null = null
    const env: Record<string, string> = { ...identity, GIT_INDEX_FILE: join(temp, 'index'), GIT_OBJECT_DIRECTORY: objectsDir }
    const run = (args: string[], o: GitOptions = {}) => this.git([...safeGit, ...args], root, { ...o, env })
    try {
      if (kind === 'scratch') {
        gitDir = join(temp, 'git')
        await this.git([...safeGit, 'init', '--bare', '--object-format=sha1', gitDir], root)
        env.GIT_DIR = gitDir
        env.GIT_WORK_TREE = root
      } else {
        const pathOf = async (name: string) =>
          resolve(root, (await this.git([...safeGit, 'rev-parse', '--git-path', name], root)).stdout.replace(/\r?\n$/, ''))
        for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'rebase-merge', 'rebase-apply']) {
          if (
            await lstat(await pathOf(name)).then(
              () => true,
              () => false
            )
          )
            throw new Error(TELEPORT_TEXT.midMerge)
        }
        const realObjects = await pathOf('objects')
        // Git recursively reads objects/info/alternates, including a linked worktree's common object store.
        env.GIT_ALTERNATE_OBJECT_DIRECTORIES =
          JSON.stringify(realObjects) +
          (process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES ? delimiter + process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES : '')
        const originalIndex = await pathOf('index')
        await copyFile(originalIndex, env.GIT_INDEX_FILE).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e
        })
        // A split index can refer to sharedindex files beside the original index.
        for (const name of await readdir(resolve(originalIndex, '..')))
          if (name.startsWith('sharedindex.')) await copyFile(join(resolve(originalIndex, '..'), name), join(temp, name))
        const h = await run(['rev-parse', '--verify', 'HEAD'], { allowExit: [128] })
        head = h.code === 0 ? h.stdout.trim() : null
        const b = await run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowExit: [1] })
        branch = b.code === 0 ? b.stdout.trim() : null
        if ((await run(['ls-files', '--unmerged', '-z'])).stdout) throw new Error(TELEPORT_TEXT.midMerge)
      }
      const index = (await run(['write-tree'])).stdout.trim()
      const excludes = new Set(links)
      if (kind === 'scratch') {
        const modules = async (at: string): Promise<void> => {
          for (const e of await readdir(join(root, at), { withFileTypes: true }).catch(() => [])) {
            const path = at ? `${at}/${e.name}` : e.name
            if (e.name === 'node_modules') excludes.add(path)
            else if (e.isDirectory() && e.name !== '.git') await modules(path)
          }
        }
        await modules('')
      }
      const pathspecs = () => [...excludes].map((p) => `:(top,literal,exclude)${p}`)
      const others = (await run(['ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspecs()])).stdout
        .split('\0')
        .filter(Boolean)
      for (const path of others) if (path.endsWith('/')) excludes.add(path.slice(0, -1))
      if (excludes.size) await run(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: pathspecs().join('\0') + '\0' })
      else await run(['add', '-A'])
      if (excludes.size) await run(['update-index', '--force-remove', '-z', '--stdin'], { input: [...excludes].join('\0') + '\0' })
      const tree = (await run(['write-tree'])).stdout.trim()
      const i = (await run(['commit-tree', index, ...(head ? ['-p', head] : [])], { input: 'Teleport index\n' })).stdout.trim()
      const w = (await run(['commit-tree', tree, '-p', i], { input: 'Teleport work\n' })).stdout.trim()
      const c: Capture = { state: { head, branch, index, tree, root }, index: i, work: w, objectsDir, gitDir }
      this.options.set(c, { env })
      return c
    } catch (e) {
      await rm(temp, { recursive: true, force: true })
      throw e
    }
  }
  same(a: FolderState, b: FolderState): boolean {
    return a.head === b.head && a.branch === b.branch && a.index === b.index && a.tree === b.tree
  }
  async pack(c: Capture, root: string, haves: readonly string[], file: string): Promise<void> {
    if (haves.length > TELEPORT_CAPS.haves || haves.some((h) => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(h)))
      throw new Error('Invalid commits')
    const checked = haves.length
      ? (
          await this.git([...safeGit, 'cat-file', '--batch-check=%(objectname) %(objecttype)'], root, {
            ...this.options.get(c),
            input: haves.join('\n') + '\n'
          })
        ).stdout.split('\n')
      : []
    const known = checked.filter((line) => line.endsWith(' commit')).map((line) => line.split(' ')[0])
    await this.git([...safeGit, 'pack-objects', '--revs', '--stdout'], root, {
      ...this.options.get(c),
      input: [c.work, ...known.map((h) => '^' + h)].join('\n') + '\n',
      stdoutFile: file
    })
  }
  async ignored(root: string, kind: 'repo' | 'scratch', links: readonly string[]): Promise<{ files: IgnoredFile[]; more: boolean }> {
    let temp: string | undefined
    const env: Record<string, string> = {}
    try {
      if (kind === 'scratch') {
        await mkdir(this.d.tmp, { recursive: true, mode: 0o700 })
        temp = await mkdtemp(join(this.d.tmp, 'ignored-'))
        env.GIT_DIR = join(temp, 'git')
        env.GIT_WORK_TREE = root
        env.GIT_INDEX_FILE = join(temp, 'index')
        await this.git([...safeGit, 'init', '--bare', '--object-format=sha1', env.GIT_DIR], root)
      }
      const paths = (
        await this.git([...safeGit, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], root, { env })
      ).stdout
        .split('\0')
        .filter(Boolean)
      const files: IgnoredFile[] = []
      let more = false
      const walk = async (path: string): Promise<void> => {
        if (more || !safeRelPath(path) || isCachePath(path) || links.some((l) => path === l || path.startsWith(l + '/'))) return
        const s = await lstat(join(root, path)).catch(() => null)
        if (!s || s.isSymbolicLink()) return
        if (s.isDirectory()) {
          for (const e of await readdir(join(root, path)).catch(() => [])) {
            await walk(`${path}/${e}`)
            if (more) break
          }
        } else if (s.isFile() && s.size <= TELEPORT_CAPS.ignoredBytes) {
          if (files.length === TELEPORT_CAPS.ignoredFiles) more = true
          else files.push({ path, bytes: s.size })
        }
      }
      for (const path of paths) {
        await walk(path.replace(/\/$/, ''))
        if (more) break
      }
      return { files, more }
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true })
    }
  }
  async facts(root: string): Promise<{ roots: string[]; commits: string[]; lfs: boolean; submodules: string[]; nested: string[] }> {
    const run = async (a: string[]) =>
      (await this.git([...safeGit, ...a], root, { allowExit: [128] })).stdout.trim().split('\n').filter(Boolean)
    const roots = await run(['rev-list', '--max-parents=0', 'HEAD'])
    const commits = await run(['rev-list', '--max-count=1000', 'HEAD'])
    const entries = (await this.git([...safeGit, 'ls-files', '--stage', '-z'], root)).stdout.split('\0')
    const submodules = entries.filter((e) => e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1))
    const nested: string[] = []
    const walk = async (at: string): Promise<void> => {
      for (const e of await readdir(join(root, at), { withFileTypes: true }).catch(() => [])) {
        if (!e.isDirectory() || e.name === '.git' || isCachePath(e.name)) continue
        const path = at ? `${at}/${e.name}` : e.name
        if (
          await lstat(join(root, path, '.git')).then(
            () => true,
            () => false
          )
        )
          nested.push(path)
        else await walk(path)
      }
    }
    await walk('')
    const attributes = await readFile(join(root, '.gitattributes'), 'utf8').catch(() => '')
    return { roots, commits, lfs: /filter=lfs/.test(attributes), submodules, nested }
  }
  async dispose(c: Capture): Promise<void> {
    this.options.delete(c)
    await rm(resolve(c.objectsDir, '..'), { recursive: true, force: true })
  }
}
