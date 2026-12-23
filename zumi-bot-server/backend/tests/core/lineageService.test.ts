import { mkdtemp, realpath, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { makeGit, type Git } from '../../src/core/git/git'
import { GitChangesService } from '../../src/core/git/changes'
import { LineageService } from '../../src/core/lineage/lineageService'
import type { ChatMeta, ChatItem } from '@zumibot/shared/types'
let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})
it('lists git files and refuses ignored files, traversal and symlinks out', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init'], dir)
  await writeFile(join(dir, '.gitignore'), '.env\n')
  await writeFile(join(dir, '.env'), 'secret')
  await git(['add', '-f', '.env'], dir)
  await writeFile(join(dir, 'code.ts'), 'const meaningfulVariable = 123;')
  await symlink('/etc/passwd', join(dir, 'out'))
  const meta = { id: 'chat', cwd: dir } as ChatMeta
  const service = new LineageService({
    chats: { get: async () => meta, list: async () => [meta], loadItems: async () => [] },
    git,
    changes: new GitChangesService(git),
    snapshots: { read: async () => null },
    usage: { all: () => [] }
  })
  expect((await service.files('chat')).paths).toContain('code.ts')
  expect((await service.file('chat', 'code.ts')).runs[0]!.attribution).toEqual({ unknown: 'noRecord' })
  for (const path of ['.env', '../escape', 'out']) await expect(service.file('chat', path)).rejects.toThrow('This file cannot be opened.')
})

it('traces a squash merge from a removed worktree, follows renames and deduplicates forks', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init', '-b', 'main'], dir)
  await git(['config', 'user.email', 'test@example.com'], dir)
  await git(['config', 'user.name', 'Test'], dir)
  await writeFile(join(dir, 'base'), 'base')
  await git(['add', '.'], dir)
  await git(['commit', '-m', 'base'], dir)
  const tree = join(dir, '.claude/worktrees/task')
  await git(['worktree', 'add', '-b', 'task', tree], dir)
  const text = 'const meaningfulVariable = 123456;\n'
  await writeFile(join(tree, 'old.ts'), text)
  await git(['add', 'old.ts'], tree)
  await git(['commit', '-m', 'code'], tree)
  await git(['merge', '--squash', 'task'], dir)
  await git(['commit', '-m', 'squash'], dir)
  await git(['worktree', 'remove', tree], dir)
  await git(['mv', 'old.ts', 'new.ts'], dir)
  await git(['commit', '-m', 'rename'], dir)
  const main = { id: 'main', cwd: dir, agentName: 'writer', title: 'Main' } as ChatMeta
  const source = {
    id: 'source',
    cwd: tree,
    agentName: 'writer',
    title: 'Original',
    worktree: { root: tree, source: dir, removed: true }
  } as ChatMeta
  const fork = { ...source, id: 'fork', forkedFrom: { chatId: 'source', itemId: 'tool' } } as ChatMeta
  const embed = { ...source, id: 'embed', embed: { embedId: 'e', visitorId: 'v' } } as ChatMeta
  const tool = {
    type: 'tool',
    id: 'tool',
    ts: 2,
    changes: [{ id: 'change', ts: 2, path: join(tree, 'old.ts'), op: 'create', before: null, after: 'snapshot', patch: null }],
    end: { session: 's', at: 'e' }
  } as unknown as ChatItem
  const user = { type: 'user', id: 'user', ts: 1, text: 'Write the code' } as ChatItem
  let metas = [fork, main, source, embed]
  const service = new LineageService({
    chats: {
      get: async (id) => metas.find((m) => m.id === id) ?? null,
      list: async () => metas,
      loadItems: async (id) => (id === 'main' ? [] : [user, tool])
    },
    git,
    changes: new GitChangesService(git),
    snapshots: { read: async () => text },
    usage: {
      all: () => [
        {
          kind: 'cost',
          id: 'c',
          chatId: 'source',
          agent: 'writer',
          at: 3,
          sessionId: 's',
          v: 2,
          window: [1, 3],
          models: { model: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0.12 } }
        }
      ]
    }
  })
  const answer = await service.file('main', 'new.ts')
  expect(answer.runs[0]!.attribution).toEqual({ origin: JSON.stringify(['change', 2, join(tree, 'old.ts')]), match: 'matched' })
  expect(answer.origins).toHaveLength(1)
  expect(answer.origins[0]).toMatchObject({ chatId: 'source', prompt: 'Write the code', cost: 0.12 })
  metas = [main, fork, embed]
  service.invalidate()
  expect((await service.file('main', 'new.ts')).origins[0]!.chatId).toBe('fork')
  metas = [main, embed]
  service.invalidate()
  expect((await service.file('main', 'new.ts')).origins).toEqual([])
})

it('yields while indexing hundreds of chats and updates only a saved chat', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init'], dir)
  await writeFile(join(dir, 'code.ts'), 'unrecorded')
  const metas = Array.from(
    { length: 300 },
    (_, i) => ({ id: `chat${i}`, cwd: dir, agentName: 'writer', title: 'History', archivedAt: i }) as ChatMeta
  )
  const loads = new Map<string, number>()
  const service = new LineageService({
    chats: {
      get: async (id) => metas.find((m) => m.id === id) ?? null,
      list: async () => metas,
      loadItems: async (id) => {
        loads.set(id, (loads.get(id) ?? 0) + 1)
        return []
      }
    },
    git,
    changes: new GitChangesService(git),
    snapshots: { read: async () => null },
    usage: { all: () => [] }
  })
  await service.file('chat0', 'code.ts')
  await service.file('chat0', 'code.ts')
  expect(loads.get('chat299')).toBe(1)
  service.note('chat299', [])
  await service.file('chat0', 'code.ts')
  expect(loads.get('chat299')).toBe(1)
})

it('skips unreadable chats and distinguishes coincident ids while caching snapshots and unused origins', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init'], dir)
  const a = 'const authorAVariable = 123456;',
    b = 'const authorBVariable = 987654;'
  await writeFile(join(dir, 'code.ts'), b)
  const metas = ['main', 'broken', 'a', 'b'].map((id) => ({ id, cwd: dir, agentName: 'writer', title: id }) as ChatMeta)
  const counts = new Map<string, number>()
  let usageReads = 0
  const items = (id: string) =>
    [
      {
        type: 'tool',
        id: 'tool',
        ts: id === 'a' ? 1 : 2,
        changes: [
          { id: 'collision', ts: id === 'a' ? 1 : 2, path: join(dir, 'code.ts'), op: 'create', before: null, after: id, patch: null }
        ]
      }
    ] as unknown as ChatItem[]
  const service = new LineageService({
    chats: {
      get: async (id) => metas.find((m) => m.id === id) ?? null,
      list: async () => metas,
      loadItems: async (id) => {
        counts.set(id, (counts.get(id) ?? 0) + 1)
        if (id === 'broken') throw new Error('unreadable')
        return id === 'a' || id === 'b' ? items(id) : []
      }
    },
    git,
    changes: new GitChangesService(git),
    snapshots: { read: async (_, id) => (id === 'a' ? a : b) },
    usage: {
      all: () => {
        usageReads++
        return []
      }
    }
  })
  const file = await service.file('main', 'code.ts')
  expect(file.origins).toHaveLength(1)
  expect(file.origins[0]!.chatId).toBe('b')
  expect(file.origins[0]!.id).toBe(JSON.stringify(['collision', 2, join(dir, 'code.ts')]))
  expect(counts.get('a')).toBe(1)
  expect(counts.get('b')).toBe(2)
  expect(usageReads).toBe(1)
})
it('opens legal files past the listing cap', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init'], dir)
  await writeFile(join(dir, 'zz.ts'), 'unrecorded')
  const listedGit: Git = async (args, cwd, options) =>
    args.includes('-co')
      ? {
          code: 0,
          stdout:
            Array.from({ length: 20000 }, (_, i) => `a${i}`)
              .concat('zz.ts')
              .join('\0') + '\0'
        }
      : git(args, cwd, options)
  const meta = { id: 'main', cwd: dir } as ChatMeta
  const service = new LineageService({
    chats: { get: async () => meta, list: async () => [meta], loadItems: async () => [] },
    git: listedGit,
    changes: new GitChangesService(git),
    snapshots: { read: async () => null },
    usage: { all: () => [] }
  })
  expect((await service.files('main')).cut).toBe(true)
  expect((await service.files('main')).paths).not.toContain('zz.ts')
  expect((await service.file('main', 'zz.ts')).text).toBe('unrecorded')
})
it('reads repeated snapshots once and charges their size once', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init'], dir)
  const text = 'a'.repeat(1024 * 1024)
  await writeFile(join(dir, 'code.ts'), text)
  const meta = { id: 'main', cwd: dir, agentName: 'writer' } as ChatMeta
  const items = Array.from({ length: 30 }, (_, i) => ({
    type: 'tool',
    id: `tool${i}`,
    ts: i,
    changes: [
      {
        id: `edit${i}`,
        ts: i,
        path: join(dir, 'code.ts'),
        op: i ? 'update' : 'create',
        before: i ? 'same' : null,
        after: 'same',
        patch: null
      }
    ]
  })) as unknown as ChatItem[]
  let reads = 0
  const service = new LineageService({
    chats: { get: async () => meta, list: async () => [meta], loadItems: async () => items },
    git,
    changes: new GitChangesService(git),
    snapshots: {
      read: async () => {
        reads++
        return text
      }
    },
    usage: { all: () => [] }
  })
  const file = await service.file('main', 'code.ts')
  expect(reads).toBe(1)
  expect(file.runs[0]!.attribution).toHaveProperty('origin')
})
it('reports missing copies when unique snapshots exceed the hydration limit', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'lineage-')))
  const git = makeGit(() => process.env)
  await git(['init'], dir)
  await writeFile(join(dir, 'code.ts'), 'current')
  const meta = { id: 'main', cwd: dir } as ChatMeta
  const items = Array.from({ length: 18 }, (_, i) => ({
    type: 'tool',
    id: `tool${i}`,
    ts: i,
    changes: [
      {
        id: `edit${i}`,
        ts: i,
        path: join(dir, 'code.ts'),
        op: 'create',
        before: null,
        after: i === 17 ? null : `snapshot${i}`,
        why: i === 17 ? { after: 'not-sent' } : undefined,
        patch: null
      }
    ]
  })) as unknown as ChatItem[]
  const service = new LineageService({
    chats: { get: async () => meta, list: async () => [meta], loadItems: async () => items },
    git,
    changes: new GitChangesService(git),
    snapshots: { read: async () => 'a'.repeat(1024 * 1024) },
    usage: { all: () => [] }
  })
  const file = await service.file('main', 'code.ts')
  expect(file.runs[0]!.attribution).toEqual({ unknown: 'limit' })
  expect(file.missingCopies).toBe(1)
})
