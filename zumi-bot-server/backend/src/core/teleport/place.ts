import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep, delimiter } from 'node:path'
import { safeRelative, TELEPORT_TEXT, type FolderState } from '@zumibot/shared/teleport'
import type { ChatWorktree } from '@zumibot/shared/types'
import type { Git } from '../git/git'
import type { WorktreeService } from '../git/worktrees'
import { FolderCapture, safeGit, teleportGit } from './folder'
export interface Incoming {
  kind: 'repo' | 'scratch'
  pack: string
  index: string
  work: string
  head: string | null
  branch: string | null
  base?: string
  sub: string
  ownBranch: boolean
  ignoredDir: string | null
}
export interface Placed {
  cwd: string
  root: string
  worktree?: ChatWorktree
  inPlace: boolean
  changedHere: boolean
  keptIgnored: string[]
}
export class FolderPlacer {
  constructor(private readonly d: { git: Git; tmp: string; capture: FolderCapture; worktrees: WorktreeService }) {}
  async place(
    i: Incoming,
    o: { source: string; home?: FolderState; worktree?: ChatWorktree; shared: boolean; slug: string }
  ): Promise<Placed> {
    if (i.sub && !safeRelative(i.sub)) throw new Error('Invalid subfolder')
    for (const sha of [i.work, i.index, ...(i.head ? [i.head] : []), ...(i.base ? [i.base] : [])])
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new Error(TELEPORT_TEXT.history)
    await mkdir(this.d.tmp, { recursive: true, mode: 0o700 })
    const stage = await mkdtemp(join(this.d.tmp, 'place-'))
    const bare = join(stage, 'git')
    const git = teleportGit(this.d.git)
    let root = o.source
    let inPlace = false
    let freshScratch: string | undefined
    let completed = false
    let keepStage = false
    let current: Awaited<ReturnType<FolderCapture['capture']>> | undefined
    try {
      const format =
        i.kind === 'repo'
          ? (await git([...safeGit, 'rev-parse', '--show-object-format'], o.source)).stdout.trim()
          : i.work.length === 64
            ? 'sha256'
            : 'sha1'
      await git([...safeGit, 'init', '--bare', `--object-format=${format}`, bare], stage)
      const env: Record<string, string> = { GIT_DIR: bare }
      if (i.kind === 'repo') {
        const objects = (await git([...safeGit, 'rev-parse', '--git-path', 'objects'], o.source)).stdout.replace(/\r?\n$/, '')
        env.GIT_ALTERNATE_OBJECT_DIRECTORIES = JSON.stringify(resolve(o.source, objects))
      }
      const run = (args: string[]) => git([...safeGit, ...args], stage, { env })
      await git([...safeGit, 'index-pack', '--stdin', '--fix-thin'], stage, { env, input: createReadStream(i.pack) })
      const objectEnv = {
        GIT_OBJECT_DIRECTORY: join(bare, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: env.GIT_ALTERNATE_OBJECT_DIRECTORIES
      }
      if (i.kind === 'repo')
        await git([...safeGit, 'rev-list', '--objects', '--quiet', i.work, '--not', '--all'], o.source, { env: objectEnv })
      else await run(['rev-list', '--objects', '--quiet', i.work, '--not', '--all'])
      const workTree = (await run(['rev-parse', `${i.work}^{tree}`])).stdout.trim()
      const indexTree = (await run(['rev-parse', `${i.index}^{tree}`])).stdout.trim()
      if ((await run(['rev-parse', `${i.work}^`])).stdout.trim() !== i.index) throw new Error(TELEPORT_TEXT.history)
      if ((await run(['rev-list', '--parents', '-n', '1', i.index])).stdout.trim().split(' ').slice(1).join(' ') !== (i.head ?? ''))
        throw new Error(TELEPORT_TEXT.history)
      const homeExists =
        !!o.home &&
        (await lstat(o.home.root).then(
          (s) => s.isDirectory() && !s.isSymbolicLink(),
          () => false
        ))
      if (o.home && !o.shared && homeExists) {
        current = await this.d.capture.capture(o.home.root, i.kind, o.worktree?.links ?? [])
        env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [env.GIT_ALTERNATE_OBJECT_DIRECTORIES, JSON.stringify(current.objectsDir)]
          .filter(Boolean)
          .join(delimiter)
        const descends =
          !o.home.head ||
          (i.head &&
            (await git([...safeGit, 'merge-base', '--is-ancestor', o.home.head, i.head], stage, { env, allowExit: [1] })).code === 0)
        inPlace = this.d.capture.same(current.state, o.home) && !!descends
        if (inPlace && (await this.collides(o.home.root, current.state.tree, workTree, stage, env))) inPlace = false
        if (inPlace) root = o.home.root
      }
      const keptIgnored: string[] = []
      const prepare = async (at: string, finish?: () => Promise<void>): Promise<void> => {
        const indexFile = join(stage, 'index')
        const localEnv = {
          ...(i.kind === 'scratch' ? { GIT_DIR: bare, GIT_WORK_TREE: at } : {}),
          GIT_INDEX_FILE: indexFile,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: env.GIT_ALTERNATE_OBJECT_DIRECTORIES ?? ''
        }
        const runLocal = (args: string[], allowExit?: number[]) => git([...safeGit, ...args], at, { env: localEnv, allowExit })
        const oldTree = inPlace ? current!.state.tree : (await runLocal(['rev-parse', 'HEAD^{tree}'])).stdout.trim()
        const realIndex =
          i.kind === 'repo'
            ? resolve(at, (await git([...safeGit, 'rev-parse', '--git-path', 'index'], at)).stdout.replace(/\r?\n$/, ''))
            : null
        const lockPath = realIndex ? realIndex + '.lock' : null
        const original = join(stage, 'index.original')
        if (inPlace)
          await writeFile(
            join(stage, 'recovery.json'),
            JSON.stringify({ root: at, oldTree, newTree: workTree, objects: current!.objectsDir, index: realIndex }),
            { mode: 0o600 }
          )
        let ownsLock = false
        let hadIndex = false
        let installed = false
        let attempted = false
        const created: string[] = []
        const dirs: string[] = []
        try {
          if (lockPath) {
            const lock = await open(lockPath, 'wx', 0o600)
            ownsLock = true
            await lock.close()
            hadIndex = await copyFile(realIndex!, original).then(
              () => true,
              (e: NodeJS.ErrnoException) => {
                if (e.code !== 'ENOENT') throw e
                return false
              }
            )
          }
          await runLocal(['read-tree', oldTree])
          await runLocal(['update-index', '-q', '--refresh'])
          attempted = true
          await runLocal(['read-tree', '-m', '-u', oldTree, workTree])
          await runLocal(['read-tree', indexTree])
          await runLocal(['update-index', '-q', '--refresh'], [1])
          if (i.ignoredDir) await this.ignored(i.ignoredDir, at, keptIgnored, created, dirs)
          if (lockPath) {
            await copyFile(indexFile, lockPath)
            await rename(lockPath, realIndex!)
            ownsLock = false
            installed = true
          }
          await finish?.()
        } catch (e) {
          if (inPlace && attempted) {
            try {
              if (lockPath && !ownsLock) {
                const lock = await open(lockPath, 'wx', 0o600)
                ownsLock = true
                await lock.close()
              }
              // Only the two trees' difference is undone; unrelated files may have changed meanwhile.
              await runLocal(['read-tree', workTree])
              await runLocal(['update-index', '-q', '--refresh'], [1])
              await runLocal(['read-tree', '-m', '-u', workTree, oldTree])
              for (const file of created.reverse()) await unlink(file)
              for (const dir of dirs.reverse())
                await rmdir(dir).catch((err: NodeJS.ErrnoException) => {
                  if (err.code !== 'ENOTEMPTY' && err.code !== 'ENOENT') throw err
                })
              if (installed && lockPath) {
                if (hadIndex) {
                  await copyFile(original, lockPath)
                  await rename(lockPath, realIndex!)
                  ownsLock = false
                } else await unlink(realIndex!)
              }
            } catch {
              keepStage = true
              throw new Error('Folder rollback failed; recovery data was kept in the teleport stage folder.')
            }
          }
          throw e
        } finally {
          if (ownsLock && lockPath) await unlink(lockPath)
        }
      }
      if (i.kind === 'repo') {
        await git([...safeGit, 'index-pack', '--stdin', '--fix-thin'], o.source, { input: createReadStream(i.pack) })
        if (!inPlace) {
          const worktree = await this.d.worktrees.createAt(o.source, {
            branch: i.ownBranch || i.branch?.startsWith('zumibot/') ? i.branch : null,
            head: i.head,
            checkout: i.work,
            slug: o.slug,
            prepare: (at) => prepare(at)
          })
          if (i.base) worktree.base = i.base
          const picked = i.sub ? join(o.source, i.sub) : o.source
          worktree.folder = await lstat(picked).then(
            (s) => (s.isDirectory() ? picked : o.source),
            () => o.source
          )
          root = worktree.root
          return { root, cwd: i.sub ? join(root, i.sub) : root, worktree, inPlace, changedHere: homeExists, keptIgnored }
        }
      } else if (!inPlace) {
        root = await mkdtemp(join(dirname(o.source), 'scratch-'))
        freshScratch = root
        await git([...safeGit, 'read-tree', '--empty'], root, {
          env: { GIT_DIR: bare, GIT_WORK_TREE: root, GIT_INDEX_FILE: join(stage, 'scratch-index') }
        })
        // Scratch has no HEAD: materialize its tree using the same safe checkout machinery.
        await git([...safeGit, 'read-tree', workTree], root, {
          env: { GIT_DIR: bare, GIT_WORK_TREE: root, GIT_INDEX_FILE: join(stage, 'scratch-index') }
        })
        await git([...safeGit, 'checkout-index', '--all'], root, {
          env: { GIT_DIR: bare, GIT_WORK_TREE: root, GIT_INDEX_FILE: join(stage, 'scratch-index') }
        })
        if (i.ignoredDir) await this.ignored(i.ignoredDir, root, keptIgnored, [], [])
        completed = true
        return { root, cwd: i.sub ? join(root, i.sub) : root, inPlace: false, changedHere: homeExists, keptIgnored }
      }
      await prepare(root, async () => {
        if (i.kind === 'repo' && i.head !== o.home!.head) {
          if (!i.head) throw new Error(TELEPORT_TEXT.history)
          await git(
            [
              ...safeGit,
              'update-ref',
              o.home!.branch ? `refs/heads/${o.home!.branch}` : 'HEAD',
              i.head,
              o.home!.head ?? '0'.repeat(i.head.length)
            ],
            root
          )
        }
      })
      return {
        root,
        cwd: i.sub ? join(root, i.sub) : root,
        ...(o.worktree ? { worktree: o.worktree } : {}),
        inPlace: true,
        changedHere: false,
        keptIgnored
      }
    } finally {
      if (freshScratch && !completed) await rm(freshScratch, { recursive: true, force: true }).catch(() => {})
      if (!keepStage) {
        if (current) await this.d.capture.dispose(current).catch(() => {})
        await rm(stage, { recursive: true, force: true }).catch(() => {})
      }
    }
  }
  private async parents(root: string, path: string): Promise<void> {
    if (!safeRelative(path) || path.split(/[\\/]/).some((p) => p.toLowerCase() === '.git')) throw new Error('Invalid incoming path')
    const parts = path.split('/')
    let at = root
    for (const part of parts.slice(0, -1)) {
      at = join(at, part)
      const s = await lstat(at).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
      if (s && (!s.isDirectory() || s.isSymbolicLink())) throw new Error('Incoming path has an unsafe parent')
    }
  }
  private async collides(root: string, oldTree: string, newTree: string, cwd: string, env: Record<string, string>): Promise<boolean> {
    const git = teleportGit(this.d.git)
    const old = new Set(
      (await git([...safeGit, 'ls-tree', '-r', '-t', '--name-only', '-z', oldTree], cwd, { env })).stdout.split('\0').filter(Boolean)
    )
    const added = (
      await git([...safeGit, 'diff-tree', '-r', '--no-commit-id', '--name-only', '--diff-filter=A', '-z', oldTree, newTree], cwd, { env })
    ).stdout
      .split('\0')
      .filter(Boolean)
    for (const path of added) {
      const parts = path.split('/')
      for (let n = 1; n <= parts.length; n++) {
        const rel = parts.slice(0, n).join('/')
        const s = await lstat(join(root, rel)).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e
          return null
        })
        if (s && !old.has(rel)) return true
        if (s && old.has(rel) && !s.isDirectory()) break
      }
    }
    return false
  }
  private async ignored(from: string, root: string, kept: string[], created: string[], dirs: string[]): Promise<void> {
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const at = join(dir, e.name)
        if (e.isSymbolicLink()) throw new Error('Invalid ignored file')
        if (e.isDirectory()) {
          await walk(at)
          continue
        }
        if (!e.isFile()) throw new Error('Invalid ignored file')
        const path = relative(from, at).split(sep).join('/')
        await this.parents(root, path)
        const dest = join(root, path)
        const s = await lstat(dest).catch(() => null)
        const bytes = await readFile(at)
        if (s) {
          if (!s.isFile() || !(await readFile(dest)).equals(bytes)) kept.push(path)
          continue
        }
        let parent = root
        for (const part of path.split('/').slice(0, -1)) {
          parent = join(parent, part)
          await mkdir(parent).then(
            () => {
              dirs.push(parent)
            },
            async (e: NodeJS.ErrnoException) => {
              if (e.code !== 'EEXIST') throw e
              const s = await lstat(parent)
              if (!s.isDirectory() || s.isSymbolicLink()) throw new Error('Incoming path has an unsafe parent')
            }
          )
        }
        const file = await open(dest, 'wx', 0o600)
        created.push(dest)
        try {
          await file.writeFile(bytes)
        } finally {
          await file.close()
        }
      }
    }
    await walk(from)
  }
}
