import { execFileSync } from 'node:child_process'
import { promises as fs, realpathSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatConflictMap } from '@zumibot/shared/conflicts'
import type { StatusEntry } from '@zumibot/shared/gitChanges'
import type { ChatItem, ChatMeta, ChatWorktree } from '@zumibot/shared/types'
import { GitChangesService } from '../../../src/core/git/changes'
import {
  ConflictRadar,
  PLAIN_CHAT_MAX_AGE_MS,
  chatActivityStamp,
  editedPathsInCheckout,
  eligibleChats,
  intersectEditedPaths,
  isEligibleChat
} from '../../../src/core/git/conflictRadar'
import { makeGit } from '../../../src/core/git/git'
import { isolatedGitEnv } from '../../support/gitEnv'

const env = isolatedGitEnv
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: env(), encoding: 'utf8' })

const tmps: string[] = []
afterEach(async () => {
  await Promise.all(tmps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

async function tmpDir(): Promise<string> {
  const d = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'zumibot-radar-')))
  tmps.push(d)
  return d
}

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(join(root, rel, '..'), { recursive: true })
    await fs.writeFile(join(root, rel), body)
  }
}

async function makeRepoWithWorktrees(
  initial: Record<string, string>,
  names: string[]
): Promise<{ repo: string; base: string; trees: Record<string, { root: string; branch: string }> }> {
  const dir = await tmpDir()
  const repo = join(dir, 'repo')
  await fs.mkdir(repo)
  sh(repo, 'init', '-q', '-b', 'main')
  sh(repo, 'config', 'user.email', 't@example.com')
  sh(repo, 'config', 'user.name', 'T')
  await write(repo, initial)
  sh(repo, 'add', '-A')
  sh(repo, 'commit', '-q', '-m', 'init')
  const base = sh(repo, 'rev-parse', 'HEAD').trim()
  const trees: Record<string, { root: string; branch: string }> = {}
  for (const name of names) {
    const root = join(dir, `repo-${name}`)
    const branch = `zumibot/${name}`
    sh(repo, 'worktree', 'add', '-q', '-b', branch, root, base)
    trees[name] = { root, branch }
  }
  return { repo, base, trees }
}

function makeChat(
  id: string,
  worktree: Partial<ChatWorktree> & { root: string; branch: string; source: string },
  extra: Partial<ChatMeta> = {}
): ChatMeta {
  return {
    id,
    agentName: 'dev',
    sessionId: null,
    cwd: worktree.root,
    title: `Chat ${id}`,
    createdAt: 1000,
    updatedAt: 1000,
    inFlight: false,
    worktree: {
      folder: worktree.source,
      links: [],
      ...worktree
    },
    ...extra
  }
}

function makePlainChat(id: string, cwd: string, extra: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id,
    agentName: 'dev',
    sessionId: null,
    cwd,
    title: `Chat ${id}`,
    createdAt: 1000,
    updatedAt: 1000,
    inFlight: false,
    ...extra
  }
}

function makeRadar(chats: ChatMeta[], itemsByChat: Record<string, ChatItem[]> = {}, now: () => number = () => 10_000) {
  const broadcasts: ChatConflictMap[] = []
  const logs: string[] = []
  const timers: { id: number; ms: number; fn: () => void; cleared: boolean }[] = []
  let nextTimer = 1
  const changes = new GitChangesService(makeGit(env))
  const radar = new ConflictRadar({
    chats: {
      list: async () => chats,
      get: async (id) => chats.find((c) => c.id === id) ?? null
    },
    changes,
    itemsOf: (id) => async () => itemsByChat[id] ?? [],
    broadcast: (c) => broadcasts.push(c),
    log: (l) => logs.push(l),
    now,
    debounceMs: 100,
    pollMs: 60_000,
    setTimer: (fn, ms) => {
      const entry = { id: nextTimer++, ms, fn, cleared: false }
      timers.push(entry)
      return entry
    },
    clearTimer: (h) => {
      ;(h as { cleared: boolean }).cleared = true
    }
  })
  return { radar, broadcasts, logs, timers }
}

describe('ConflictRadar', () => {
  it('detects a conflict when one worktree commits a change and another leaves it uncommitted', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n', 'b.txt': 'v0\n' }, ['one', 'two'])
    // Chat 1 commits its edit to a.txt and also edits b.txt
    await write(trees.one!.root, { 'a.txt': 'from one\n', 'b.txt': 'extra\n' })
    sh(trees.one!.root, 'commit', '-qam', 'one edits a and b')
    // Chat 2 leaves its edit to a.txt uncommitted
    await write(trees.two!.root, { 'a.txt': 'from two\n' })

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }, { createdAt: 100 }),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base }, { createdAt: 200 })
    ]
    const { radar, broadcasts } = makeRadar(chats)
    const got = await radar.refresh()

    expect(Object.keys(got)).toEqual(['c1', 'c2'])
    expect(got.c1).toEqual([
      {
        chatId: 'c1',
        otherChatId: 'c2',
        branch: 'zumibot/one',
        otherBranch: 'zumibot/two',
        files: ['a.txt'],
        count: 1,
        fileCount: 2,
        otherFileCount: 1,
        order: {
          first: 'c2',
          then: 'c1',
          firstBranch: 'zumibot/two',
          thenBranch: 'zumibot/one',
          reason: 'fewer changed files (1 vs 2)'
        }
      }
    ])
    expect(got.c2![0]!.otherChatId).toBe('c1')
    expect(got.c2![0]!.files).toEqual(['a.txt'])
    expect(got.c2![0]!.order).toEqual(got.c1![0]!.order)
    expect(broadcasts).toHaveLength(1)

    // Unchanged pass does not broadcast again.
    await radar.refresh()
    expect(broadcasts).toHaveLength(1)
  })

  it('drops files whose work already landed on main, even squash-merged, so a chat started after the merge sees no conflict', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n', 'b.txt': 'v0\n' }, ['one'])
    // Chat 1 commits a.txt; it is squash-merged to main (a new commit, not chat 1's own).
    await write(trees.one!.root, { 'a.txt': 'from one\n' })
    sh(trees.one!.root, 'commit', '-qam', 'one edits a')
    await write(repo, { 'a.txt': 'from one\n' })
    sh(repo, 'commit', '-qam', 'squash one')
    const merged = sh(repo, 'rev-parse', 'HEAD').trim()
    // Chat 2 starts from the merged main and edits a.txt again.
    const twoRoot = join(repo, '..', 'repo-two')
    sh(repo, 'worktree', 'add', '-q', '-b', 'zumibot/two', twoRoot, merged)
    await write(twoRoot, { 'a.txt': 'from two\n' })

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }),
      makeChat('c2', { root: twoRoot, branch: 'zumibot/two', source: repo, base: merged })
    ]
    const { radar } = makeRadar(chats)
    expect(await radar.refresh()).toEqual({})

    // Chat 1 edits a.txt again after the merge: that work is not on main, so the overlap is back.
    await write(trees.one!.root, { 'a.txt': 'one again\n' })
    const again = await radar.refresh()
    expect(again.c2?.[0]?.files).toEqual(['a.txt'])
  })

  it('reports no conflict for disjoint files', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n', 'b.txt': 'v0\n' }, ['one', 'two'])
    await write(trees.one!.root, { 'a.txt': 'one\n' })
    await write(trees.two!.root, { 'b.txt': 'two\n' })

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base })
    ]
    const { radar, broadcasts } = makeRadar(chats)
    expect(await radar.refresh()).toEqual({})
    expect(broadcasts).toHaveLength(0)
  })

  it('ignores archived chats and clears prior conflicts once one is archived', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'two'])
    await write(trees.one!.root, { 'a.txt': 'one\n' })
    await write(trees.two!.root, { 'a.txt': 'two\n' })

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base })
    ]
    const { radar, broadcasts } = makeRadar(chats)
    expect(Object.keys(await radar.refresh())).toEqual(['c1', 'c2'])
    expect(broadcasts).toHaveLength(1)

    // Archive c2 -> conflict clears and broadcasts empty map.
    chats[1] = { ...chats[1]!, archivedAt: 5000 }
    expect(await radar.refresh()).toEqual({})
    expect(broadcasts).toHaveLength(2)
    expect(broadcasts[1]).toEqual({})
  })

  it('ignores two chats sharing the same worktree root', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['shared'])
    await write(trees.shared!.root, { 'a.txt': 'edited\n' })

    const chats = [
      makeChat('c1', { root: trees.shared!.root, branch: trees.shared!.branch, source: repo, base }),
      makeChat('c2', { root: trees.shared!.root, branch: trees.shared!.branch, source: repo, base })
    ]
    const { radar, broadcasts } = makeRadar(chats)
    expect(await radar.refresh()).toEqual({})
    expect(broadcasts).toHaveLength(0)
  })

  it('ignores removed worktrees and leaves out ZumiBot node_modules links', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'two'])
    const nm = await tmpDir()
    await fs.symlink(nm, join(trees.one!.root, 'node_modules'))
    await fs.symlink(nm, join(trees.two!.root, 'node_modules'))

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base, links: ['node_modules'] }),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base, links: ['node_modules'] })
    ]
    const { radar } = makeRadar(chats)
    expect(await radar.refresh()).toEqual({})

    // Also verify removed flag skips chat.
    await write(trees.one!.root, { 'a.txt': 'one\n' })
    await write(trees.two!.root, { 'a.txt': 'two\n' })
    chats[1] = makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base, removed: true })
    expect(await radar.refresh()).toEqual({})
  })

  it('falls back to uncommitted files when a worktree has no base commit', async () => {
    const { repo, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'two'])
    await write(trees.one!.root, { 'a.txt': 'one\n' })
    await write(trees.two!.root, { 'a.txt': 'two\n' })

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo }),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo })
    ]
    const { radar } = makeRadar(chats)
    const got = await radar.refresh()
    expect(got.c1?.[0]?.files).toEqual(['a.txt'])
  })

  it("follows an agent's own worktree when it moved there", async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'two', 'agent'])
    await write(trees.one!.root, { 'a.txt': 'from one\n' })
    await write(trees.agent!.root, { 'a.txt': 'from agent tree\n' })
    sh(trees.agent!.root, 'commit', '-qam', 'agent commit')

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }),
      // c2's own worktree is clean, but its last Edit tool call worked in `trees.agent`
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base })
    ]
    const itemsByChat: Record<string, ChatItem[]> = {
      c2: [
        {
          type: 'tool',
          id: 't1',
          name: 'Edit',
          input: { file_path: join(trees.agent!.root, 'a.txt') },
          result: 'ok',
          isError: false,
          blocked: false,
          ts: 100
        }
      ]
    }
    const { radar } = makeRadar(chats, itemsByChat)
    const got = await radar.refresh()
    expect(got.c1?.[0]?.files).toEqual(['a.txt'])
    expect(got.c1?.[0]?.otherBranch).toBe('zumibot/agent')
  })

  it('arms the 60s poll timer only while a worktree chat is running and debounces rapid triggers', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'two'])
    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }, { inFlight: false }),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base }, { inFlight: false })
    ]
    const { radar, timers } = makeRadar(chats)

    // No chat running -> no poll timer armed after refresh.
    await radar.refresh()
    expect(timers.filter((t) => t.ms === 60_000 && !t.cleared)).toHaveLength(0)

    // Chat starts running -> poll timer armed.
    chats[0] = { ...chats[0]!, inFlight: true }
    radar.metaChanged(chats[0]!)
    expect(timers.filter((t) => t.ms === 60_000 && !t.cleared)).toHaveLength(1)

    // Debounce coalesces multiple schedule() calls into one active timer.
    radar.schedule()
    radar.schedule()
    const activeDebounce = timers.filter((t) => t.ms === 100 && !t.cleared)
    expect(activeDebounce).toHaveLength(1)

    // Once chat stops running and refresh runs, poll timer is disarmed.
    chats[0] = { ...chats[0]!, inFlight: false }
    await radar.refresh()
    expect(timers.filter((t) => t.ms === 60_000 && !t.cleared)).toHaveLength(0)

    radar.stop()
  })

  it('never throws on git errors and keeps the last known result', async () => {
    const chats = [
      makeChat('c1', { root: '/wt1', branch: 'b1', source: '/repo', base: 'abc' }),
      makeChat('c2', { root: '/wt2', branch: 'b2', source: '/repo', base: 'abc' })
    ]
    let fail = false
    const changedPaths = vi.fn(async (meta: ChatMeta) => {
      if (fail) throw new Error('git timed out')
      return { repo: '/repo/.git', root: meta.worktree!.root, branch: meta.worktree!.branch, files: ['shared.ts'] }
    })
    const logs: string[] = []
    const radar = new ConflictRadar({
      chats: { list: async () => chats, get: async (id) => chats.find((c) => c.id === id) ?? null },
      changes: { changedPaths },
      itemsOf: () => async () => [],
      broadcast: () => {},
      log: (l) => logs.push(l)
    })

    const first = await radar.refresh()
    expect(first.c1?.[0]?.files).toEqual(['shared.ts'])

    fail = true
    const afterErr = await radar.refresh()
    expect(afterErr.c1?.[0]?.files).toEqual(['shared.ts'])
    expect(logs.length).toBeGreaterThan(0)
  })

  it('includes room chats that have a worktree and scans lazily on get()', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['solo', 'room'])
    await write(trees.solo!.root, { 'a.txt': 'solo\n' })
    await write(trees.room!.root, { 'a.txt': 'room\n' })

    const chats = [
      makeChat('c1', { root: trees.solo!.root, branch: trees.solo!.branch, source: repo, base }),
      makeChat(
        'r1',
        { root: trees.room!.root, branch: trees.room!.branch, source: repo, base },
        {
          agentName: '',
          group: { members: ['a', 'b'], sessions: {}, seen: {}, role: '', active: [], queue: [] }
        }
      )
    ]
    const { radar } = makeRadar(chats)
    const got = await radar.get()
    expect(Object.keys(got)).toEqual(['c1', 'r1'])
    expect(got.r1?.[0]?.otherChatId).toBe('c1')
  })

  it('detects conflict between a plain chat using an agent-own worktree and a ZumiBot worktree chat', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'agent'])
    await write(trees.one!.root, { 'a.txt': 'from zumibot wt\n' })
    await write(trees.agent!.root, { 'a.txt': 'from agent wt\n' })
    sh(trees.agent!.root, 'commit', '-qam', 'agent commit')

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }),
      // Plain chat (no meta.worktree) opened in main checkout whose agent edited in its own worktree.
      makePlainChat('c2', repo)
    ]
    const itemsByChat: Record<string, ChatItem[]> = {
      c2: [
        {
          type: 'tool',
          id: 't1',
          name: 'Edit',
          input: { file_path: join(trees.agent!.root, 'a.txt') },
          result: 'ok',
          isError: false,
          blocked: false,
          ts: 100
        }
      ]
    }
    const { radar } = makeRadar(chats, itemsByChat)
    const got = await radar.refresh()
    expect(Object.keys(got)).toEqual(['c1', 'c2'])
    expect(got.c1?.[0]?.otherChatId).toBe('c2')
    expect(got.c1?.[0]?.otherBranch).toBe('zumibot/agent')
    expect(got.c1?.[0]?.files).toEqual(['a.txt'])
    expect(got.c2?.[0]?.otherChatId).toBe('c1')
    expect(got.c2?.[0]?.files).toEqual(['a.txt'])
  })

  it('detects conflict between a plain main-checkout chat with an uncommitted edit and a worktree chat', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one'])
    await write(repo, { 'a.txt': 'uncommitted in main\n' })
    await write(trees.one!.root, { 'a.txt': 'edited in wt\n' })

    const chats = [
      makePlainChat('main-chat', repo),
      makeChat('wt-chat', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base })
    ]
    const itemsByChat: Record<string, ChatItem[]> = {
      'main-chat': [
        {
          type: 'tool',
          id: 't1',
          name: 'Edit',
          input: { file_path: join(repo, 'a.txt') },
          result: 'ok',
          isError: false,
          blocked: false,
          ts: 100
        }
      ]
    }
    const { radar } = makeRadar(chats, itemsByChat)
    const got = await radar.refresh()
    expect(Object.keys(got)).toEqual(['main-chat', 'wt-chat'])
    expect(got['main-chat']?.[0]?.otherChatId).toBe('wt-chat')
    expect(got['main-chat']?.[0]?.files).toEqual(['a.txt'])
    expect(got['wt-chat']?.[0]?.otherChatId).toBe('main-chat')
    expect(got['wt-chat']?.[0]?.branch).toBe('zumibot/one')
    expect(got['wt-chat']?.[0]?.otherBranch).toBe('main')
    expect(got['wt-chat']?.[0]?.files).toEqual(['a.txt'])
  })

  it('attributes only files edited by a plain chat in the main checkout, ignoring user edits', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n', 'b.txt': 'v0\n' }, ['one'])
    // Both a.txt (user edit) and b.txt (plain chat's Edit tool call) are uncommitted in main checkout.
    await write(repo, { 'a.txt': 'user edit in main\n', 'b.txt': 'chat edit in main\n' })
    // Worktree chat edits both.
    await write(trees.one!.root, { 'a.txt': 'wt edit a\n', 'b.txt': 'wt edit b\n' })

    const chats = [
      makePlainChat('main-chat', repo),
      makeChat('wt-chat', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base })
    ]
    const itemsByChat: Record<string, ChatItem[]> = {
      'main-chat': [
        {
          type: 'tool',
          id: 't1',
          name: 'Edit',
          input: { file_path: join(repo, 'b.txt') },
          result: 'ok',
          isError: false,
          blocked: false,
          ts: 100
        }
      ]
    }
    const { radar } = makeRadar(chats, itemsByChat)
    const got = await radar.refresh()

    expect(Object.keys(got)).toEqual(['main-chat', 'wt-chat'])
    expect(got['wt-chat']?.[0]?.otherChatId).toBe('main-chat')
    expect(got['wt-chat']?.[0]?.files).toEqual(['b.txt'])
    expect(got['wt-chat']?.[0]?.count).toBe(1)
    expect(got['wt-chat']?.[0]?.otherFileCount).toBe(1)
    expect(got['main-chat']?.[0]?.files).toEqual(['b.txt'])
    expect(got['main-chat']?.[0]?.fileCount).toBe(1)
  })

  it('contributes no conflict when a plain chat has an empty intersection with uncommitted files', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n', 'b.txt': 'v0\n' }, ['one'])
    // Only a.txt is uncommitted in main (made by the user); plain chat only ever read a.txt or edited clean b.txt.
    await write(repo, { 'a.txt': 'user edit\n' })
    await write(trees.one!.root, { 'a.txt': 'wt edit\n' })

    const chats = [
      makePlainChat('main-chat', repo),
      makeChat('wt-chat', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base })
    ]
    const itemsByChat: Record<string, ChatItem[]> = {
      'main-chat': [
        {
          type: 'tool',
          id: 't1',
          name: 'Read',
          input: { file_path: join(repo, 'a.txt') },
          result: 'v0',
          isError: false,
          blocked: false,
          ts: 100
        },
        {
          type: 'tool',
          id: 't2',
          name: 'Edit',
          input: { file_path: join(repo, 'b.txt') },
          result: 'ok',
          isError: false,
          blocked: false,
          ts: 101
        }
      ]
    }
    const { radar } = makeRadar(chats, itemsByChat)
    expect(await radar.refresh()).toEqual({})
  })

  it('drops a plain-checkout conflict on the next pass after the file is committed, without new chat activity or item reloads', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n', 'b.txt': 'v0\n' }, ['one', 'idle'])
    await write(repo, { 'a.txt': 'user edit\n', 'b.txt': 'plain chat edit\n' })
    await write(trees.one!.root, { 'b.txt': 'wt edit\n' })

    const chats = [
      makePlainChat('main-chat', repo, { updatedAt: 5000, inFlight: false }),
      makeChat('wt-chat', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }, { updatedAt: 5000, inFlight: true }),
      makeChat('idle-wt', { root: trees.idle!.root, branch: trees.idle!.branch, source: repo, base }, { updatedAt: 5000, inFlight: false })
    ]
    const mainItems: ChatItem[] = [
      {
        type: 'tool',
        id: 't1',
        name: 'Edit',
        input: { file_path: join(repo, 'b.txt') },
        result: 'ok',
        isError: false,
        blocked: false,
        ts: 100
      }
    ]
    const itemLoads: Record<string, number> = {}
    const realChanges = new GitChangesService(makeGit(env))
    const changedPathsSpy = vi.spyOn(realChanges, 'changedPaths')
    const broadcasts: ChatConflictMap[] = []
    const timers: { ms: number; fn: () => void; cleared: boolean }[] = []

    const radar = new ConflictRadar({
      chats: {
        list: async () => chats,
        get: async (id) => chats.find((c) => c.id === id) ?? null
      },
      changes: realChanges,
      itemsOf: (id) => async () => {
        itemLoads[id] = (itemLoads[id] ?? 0) + 1
        return id === 'main-chat' ? mainItems : []
      },
      broadcast: (c) => broadcasts.push(c),
      log: () => {},
      now: () => 10_000,
      debounceMs: 100,
      pollMs: 60_000,
      setTimer: (fn, ms) => {
        const t = { ms, fn, cleared: false }
        timers.push(t)
        return t
      },
      clearTimer: (h) => {
        ;(h as { cleared: boolean }).cleared = true
      }
    })

    const initial = await radar.get()
    expect(initial['wt-chat']?.[0]?.files).toEqual(['b.txt'])
    expect(itemLoads['main-chat']).toBe(1)

    // Commit b.txt in main checkout while main-chat stays idle (no stamp change).
    sh(repo, 'add', 'b.txt')
    sh(repo, 'commit', '-q', '-m', 'commit b')

    const idleWtCallsBefore = changedPathsSpy.mock.calls.filter(([m]) => m.id === 'idle-wt').length
    const poll = timers.find((t) => t.ms === 60_000 && !t.cleared)!
    expect(poll).toBeDefined()
    poll.fn()

    await vi.waitFor(() => expect(radar.snapshot()).toEqual({}))
    expect(broadcasts.at(-1)).toEqual({})
    // Idle plain chat did NOT reload items on the poll pass.
    expect(itemLoads['main-chat']).toBe(1)
    // Idle ZumiBot worktree chat still had zero git spawns on the poll pass.
    const idleWtCallsAfter = changedPathsSpy.mock.calls.filter(([m]) => m.id === 'idle-wt').length
    expect(idleWtCallsAfter).toBe(idleWtCallsBefore)

    radar.stop()
  })

  it.runIf(process.platform !== 'win32')('resolves symlinked checkout paths for plain-checkout attribution', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'b.txt': 'v0\n' }, ['one'])
    const aliasDir = await tmpDir()
    const repoLink = join(aliasDir, 'repo-link')
    await fs.symlink(repo, repoLink)

    await write(repo, { 'b.txt': 'edited via symlink\n' })
    await write(trees.one!.root, { 'b.txt': 'edited in wt\n' })

    const chats = [
      makePlainChat('main-chat', repoLink),
      makeChat('wt-chat', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base })
    ]
    const itemsByChat: Record<string, ChatItem[]> = {
      'main-chat': [
        {
          type: 'tool',
          id: 't1',
          name: 'Edit',
          input: { file_path: join(repoLink, 'sub', '..', 'b.txt') },
          result: 'ok',
          isError: false,
          blocked: false,
          ts: 100
        }
      ]
    }
    const { radar } = makeRadar(chats, itemsByChat)
    const got = await radar.refresh()
    expect(got['wt-chat']?.[0]?.files).toEqual(['b.txt'])
  })

  it('excludes chats outside a git repo and asked chats sharing their asker root', async () => {
    const { repo, base, trees } = await makeRepoWithWorktrees({ 'a.txt': 'v0\n' }, ['one', 'two'])
    const nonGit = await tmpDir()
    await write(trees.one!.root, { 'a.txt': 'one\n' })
    await write(trees.two!.root, { 'a.txt': 'two\n' })

    const chats = [
      makeChat('c1', { root: trees.one!.root, branch: trees.one!.branch, source: repo, base }),
      makeChat(
        'c1-asked',
        { root: trees.one!.root, branch: trees.one!.branch, source: repo, base },
        {
          asked: { by: 'dev', from: 'c1', fromTitle: 'Chat c1', chain: ['dev'] }
        }
      ),
      makeChat('c2', { root: trees.two!.root, branch: trees.two!.branch, source: repo, base }),
      makePlainChat('outside', nonGit)
    ]
    const { radar } = makeRadar(chats)
    const got = await radar.refresh()
    expect(Object.keys(got)).toEqual(['c1', 'c2'])
    // c2 sees c1 once, never c1-asked.
    expect(got.c2?.map((c) => c.otherChatId)).toEqual(['c1'])
  })

  it('caches idle chats across poll passes, re-reads when stamp changes, and skips old plain chats', async () => {
    const NOW = 100 * 24 * 60 * 60 * 1000
    const c1 = makeChat('c1', { root: '/wt1', branch: 'b1', source: '/repo', base: 'abc' }, { updatedAt: NOW - 1000, inFlight: true })
    const c2 = makeChat('c2', { root: '/wt2', branch: 'b2', source: '/repo', base: 'abc' }, { updatedAt: NOW - 1000, inFlight: false })
    const oldWt = makeChat(
      'old-wt',
      { root: '/wt3', branch: 'b3', source: '/repo', base: 'abc' },
      { updatedAt: NOW - 30 * 24 * 60 * 60 * 1000, inFlight: false }
    )
    const oldPlain = makePlainChat('old-plain', '/repo', { updatedAt: NOW - PLAIN_CHAT_MAX_AGE_MS - 1 })
    const recentNonGit = makePlainChat('non-git', '/tmp/scratch', { updatedAt: NOW - 1000 })
    const chats = [c1, c2, oldWt, oldPlain, recentNonGit]

    const callsByChat: Record<string, number> = {}
    const changedPaths = vi.fn(async (meta: ChatMeta) => {
      callsByChat[meta.id] = (callsByChat[meta.id] ?? 0) + 1
      if (meta.id === 'non-git') return null
      return {
        repo: '/repo/.git',
        root: meta.worktree?.root ?? meta.cwd,
        branch: meta.worktree?.branch ?? 'main',
        files: ['shared.ts']
      }
    })
    const timers: { ms: number; fn: () => void; cleared: boolean }[] = []
    const radar = new ConflictRadar({
      chats: { list: async () => chats, get: async (id) => chats.find((c) => c.id === id) ?? null },
      changes: { changedPaths },
      itemsOf: () => async () => [],
      broadcast: () => {},
      log: () => {},
      now: () => NOW,
      debounceMs: 100,
      pollMs: 60_000,
      setTimer: (fn, ms) => {
        const t = { ms, fn, cleared: false }
        timers.push(t)
        return t
      },
      clearTimer: (h) => {
        ;(h as { cleared: boolean }).cleared = true
      }
    })

    // Initial lazy pass via get(): reads every eligible chat once; old plain chat is skipped; old worktree chat is included.
    await radar.get()
    expect(callsByChat).toEqual({ c1: 1, c2: 1, 'old-wt': 1, 'non-git': 1 })
    expect(callsByChat['old-plain']).toBeUndefined()

    // Poll pass while c1 is inFlight and c2 / old-wt / non-git are idle: ONLY c1 is re-read!
    const poll1 = timers.find((t) => t.ms === 60_000 && !t.cleared)!
    expect(poll1).toBeDefined()
    poll1.fn()
    await vi.waitFor(() => expect(callsByChat.c1).toBe(2))
    expect(callsByChat).toEqual({ c1: 2, c2: 1, 'old-wt': 1, 'non-git': 1 })

    // Stamp changes on c2 (updatedAt bumped): next poll pass re-reads c1 (inFlight) AND c2 (stamp changed), still not old-wt or non-git.
    chats[1] = { ...chats[1]!, updatedAt: NOW }
    const poll2 = timers.filter((t) => t.ms === 60_000 && !t.cleared).at(-1)!
    poll2.fn()
    await vi.waitFor(() => expect(callsByChat.c2).toBe(2))
    expect(callsByChat).toEqual({ c1: 3, c2: 2, 'old-wt': 1, 'non-git': 1 })

    // Forced triggers: chatChanged('old-wt') re-reads old-wt without re-reading idle c2 or non-git.
    chats[0] = { ...chats[0]!, inFlight: false }
    radar.chatChanged('old-wt')
    const debounce = timers.filter((t) => t.ms === 100 && !t.cleared).at(-1)!
    debounce.fn()
    await vi.waitFor(() => expect(callsByChat['old-wt']).toBe(2))
    // c1 also re-read once because its inFlight flipped true -> false; idle c2 and non-git stay cached.
    expect(callsByChat).toEqual({ c1: 4, c2: 2, 'old-wt': 2, 'non-git': 1 })

    // Explicit refresh() forces re-read of every eligible chat.
    await radar.refresh()
    expect(callsByChat).toEqual({ c1: 5, c2: 3, 'old-wt': 3, 'non-git': 2 })

    radar.stop()
  })

  it('triggers on turnEnded and arms polling on metaChanged for plain chats too', async () => {
    const NOW = 10_000
    const chats = [
      makePlainChat('p1', '/repo', { updatedAt: NOW - 100, inFlight: false }),
      makePlainChat('p2', '/repo-wt', { updatedAt: NOW - 100, inFlight: false })
    ]
    const callsByChat: Record<string, number> = {}
    const timers: { ms: number; fn: () => void; cleared: boolean }[] = []
    const radar = new ConflictRadar({
      chats: { list: async () => chats, get: async (id) => chats.find((c) => c.id === id) ?? null },
      changes: {
        changedPaths: async (meta) => {
          callsByChat[meta.id] = (callsByChat[meta.id] ?? 0) + 1
          return { repo: '/repo/.git', root: meta.cwd, branch: 'main', files: ['a.ts'] }
        }
      },
      itemsOf: () => async () => [],
      broadcast: () => {},
      log: () => {},
      now: () => NOW,
      debounceMs: 100,
      pollMs: 60_000,
      setTimer: (fn, ms) => {
        const t = { ms, fn, cleared: false }
        timers.push(t)
        return t
      },
      clearTimer: (h) => {
        ;(h as { cleared: boolean }).cleared = true
      }
    })

    await radar.get()
    expect(callsByChat).toEqual({ p1: 1, p2: 1 })

    // Plain chat starting a turn arms the 60s poll timer.
    chats[0] = { ...chats[0]!, inFlight: true }
    radar.metaChanged(chats[0]!)
    expect(timers.filter((t) => t.ms === 60_000 && !t.cleared)).toHaveLength(1)

    // Plain chat finishing a turn schedules a debounced pass that re-reads p1 only (not idle p2).
    chats[0] = { ...chats[0]!, inFlight: false }
    radar.turnEnded('p1')
    await vi.waitFor(() => expect(timers.filter((t) => t.ms === 100 && !t.cleared)).toHaveLength(1))
    timers.filter((t) => t.ms === 100 && !t.cleared)[0]!.fn()
    await vi.waitFor(() => expect(callsByChat.p1).toBe(2))
    expect(callsByChat).toEqual({ p1: 2, p2: 1 })

    radar.stop()
  })
})

describe('eligibleChats and chatActivityStamp', () => {
  const NOW = 20 * 24 * 60 * 60 * 1000

  it('applies eligibility rules purely for archived, removed, asked, worktree age, and plain chat 7-day bound', () => {
    const wt = makeChat('wt', { root: '/r-wt', branch: 'b1', source: '/r' }, { updatedAt: NOW - 10 * PLAIN_CHAT_MAX_AGE_MS })
    const archived = makeChat('arch', { root: '/r-a', branch: 'b2', source: '/r' }, { archivedAt: NOW - 100 })
    const removed = makeChat('rem', { root: '/r-r', branch: 'b3', source: '/r', removed: true })
    const askedSame = makeChat(
      'ask-same',
      { root: '/r-wt', branch: 'b1', source: '/r' },
      {
        asked: { by: 'dev', from: 'wt', fromTitle: 'Chat wt', chain: ['dev'] }
      }
    )
    const askedDiff = makePlainChat('ask-diff', '/r-other', {
      updatedAt: NOW - 1000,
      asked: { by: 'dev', from: 'wt', fromTitle: 'Chat wt', chain: ['dev'] }
    })
    const freshPlain = makePlainChat('plain-fresh', '/r', { updatedAt: NOW - PLAIN_CHAT_MAX_AGE_MS })
    const stalePlain = makePlainChat('plain-stale', '/r', { updatedAt: NOW - PLAIN_CHAT_MAX_AGE_MS - 1 })
    const runningStalePlain = makePlainChat('plain-run', '/r', {
      updatedAt: NOW - PLAIN_CHAT_MAX_AGE_MS - 1000,
      inFlight: true
    })

    const all = [wt, archived, removed, askedSame, askedDiff, freshPlain, stalePlain, runningStalePlain]
    expect(eligibleChats(all, NOW).map((c) => c.id)).toEqual(['wt', 'ask-diff', 'plain-fresh', 'plain-run'])
    expect(isEligibleChat(wt, NOW)).toBe(true)
    expect(isEligibleChat(stalePlain, NOW)).toBe(false)
    expect(chatActivityStamp(freshPlain)).not.toBe(chatActivityStamp({ ...freshPlain, updatedAt: freshPlain.updatedAt + 1 }))
  })
})

describe('editedPathsInCheckout and intersectEditedPaths', () => {
  const posix = process.platform !== 'win32'
  let n = 0
  const tool = (name: string, input: unknown): ChatItem => ({
    type: 'tool',
    id: `t${++n}`,
    name,
    input,
    result: 'ok',
    isError: false,
    blocked: false,
    ts: n
  })
  const msg = (text: string): ChatItem => ({ type: 'assistant', id: `a${++n}`, text, ts: n })

  it.runIf(posix)('extracts repo-relative paths for Write, Edit, MultiEdit, and NotebookEdit inside top, handling .. and ~', () => {
    const home = '/home/dev'
    const top = '/home/dev/repo'
    const items: ChatItem[] = [
      tool('Edit', { file_path: '/home/dev/repo/src/a.ts' }),
      tool('Write', { file_path: '/home/dev/repo/sub/../b.ts' }),
      tool('MultiEdit', { file_path: '~/repo/c.ts' }),
      tool('NotebookEdit', { notebook_path: '$HOME/repo/nb/d.ipynb' }),
      tool('Edit', { file_path: '/home/dev/repo/..dotfile' })
    ]
    const got = editedPathsInCheckout(items, top, { home })
    expect([...got].sort()).toEqual(['..dotfile', 'b.ts', 'c.ts', 'nb/d.ipynb', 'src/a.ts'])
  })

  it.runIf(posix)('ignores paths outside top, relative paths, top itself, and non-writing tools', () => {
    const top = '/work/repo'
    const items: ChatItem[] = [
      tool('Edit', { file_path: '/work/repo-other/a.ts' }),
      tool('Write', { file_path: '/work/repo/../outside.ts' }),
      tool('Edit', { file_path: '/other/file.ts' }),
      tool('Edit', { file_path: '/work/repo' }),
      tool('Edit', { file_path: 'relative/a.ts' }),
      tool('Read', { file_path: '/work/repo/read.ts' }),
      tool('Grep', { path: '/work/repo/grep.ts' }),
      tool('Glob', { path: '/work/repo' }),
      tool('Bash', { command: 'sed -i s/a/b/ /work/repo/shell.ts' }),
      tool('Edit', { file_path: 42 }),
      tool('Write', null),
      msg('/work/repo/msg.ts')
    ]
    expect([...editedPathsInCheckout(items, top)]).toEqual([])
  })

  it.runIf(posix)('handles a symlinked top via the realpath resolver (pure and real symlink)', async () => {
    // Pure resolver mapping a symlinked top to its real path.
    const pureReal = (p: string) => (p.startsWith('/link/repo') ? '/real/repo' + p.slice('/link/repo'.length) : p)
    const pureGot = editedPathsInCheckout(
      [
        tool('Edit', { file_path: '/link/repo/src/a.ts' }),
        tool('Write', { file_path: '/real/repo/b.ts' }),
        tool('Edit', { file_path: '/link/repo/../outside.ts' })
      ],
      '/link/repo',
      { real: pureReal }
    )
    expect([...pureGot].sort()).toEqual(['b.ts', 'src/a.ts'])

    // Real filesystem symlinked top with realpathSync.
    const dir = await tmpDir()
    const realTop = join(dir, 'real-repo')
    const linkTop = join(dir, 'link-repo')
    await write(realTop, { 'src/x.ts': 'x\n' })
    await fs.symlink(realTop, linkTop)
    const fsGot = editedPathsInCheckout([tool('Edit', { file_path: join(linkTop, 'src', 'x.ts') })], linkTop, {
      real: (p) => realpathSync(p)
    })
    expect([...fsGot]).toEqual(['src/x.ts'])
  })

  it('intersects edited paths with status paths and StatusEntry items (including renames)', () => {
    const edited = new Set(['b.txt', 'old.ts'])
    expect(intersectEditedPaths(['a.txt', 'b.txt', 'c.txt'], edited)).toEqual(['b.txt'])

    const entries: StatusEntry[] = [
      { path: 'a.txt', kind: 'modified', staged: false, submodule: false },
      { path: 'b.txt', kind: 'untracked', staged: false, submodule: false },
      { path: 'new.ts', from: 'old.ts', kind: 'renamed', staged: true, submodule: false }
    ]
    expect(intersectEditedPaths(entries, edited)).toEqual(['b.txt', 'old.ts'])
    expect(intersectEditedPaths(entries, new Set(['clean.ts']))).toEqual([])
    expect(intersectEditedPaths(entries, new Set())).toEqual([])
  })
})
