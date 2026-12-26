import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitChangedFile, GitChangeKind } from '@zumibot/shared/types'
import {
  canDiscard,
  changeGroups,
  commitBlock,
  diffArea,
  discardAsk,
  flatRows,
  loadMessage,
  saveMessage,
  shownRow
} from '../src/state/commitBox'

const side = (kind: GitChangeKind) => ({ kind, added: 1, removed: 0 })
const file = (path: string, index?: GitChangeKind, work?: GitChangeKind, extra: Partial<GitChangedFile> = {}): GitChangedFile => ({
  path,
  kind: index ?? work ?? 'conflicted',
  staged: index !== undefined,
  added: 2,
  removed: 0,
  ...(index ? { index: side(index) } : {}),
  ...(work ? { work: side(work) } : {}),
  ...extra
})
const files = [file('both.ts', 'added', 'modified'), file('clash.ts'), file('new.ts', undefined, 'untracked'), file('ready.ts', 'modified')]
const rowsOf = (fs: GitChangedFile[]) => changeGroups(fs).flatMap((g) => g.rows)

describe('changeGroups', () => {
  it('puts conflicts first, then staged, then the rest, with a file edited after staging in both', () => {
    expect(changeGroups(files).map((g) => [g.label, g.rows.map((r) => [r.file.path, r.kind])])).toEqual([
      ['Merge Changes', [['clash.ts', 'conflicted']]],
      [
        'Staged Changes',
        [
          ['both.ts', 'added'],
          ['ready.ts', 'modified']
        ]
      ],
      [
        'Changes',
        [
          ['both.ts', 'modified'],
          ['new.ts', 'untracked']
        ]
      ]
    ])
    const keys = rowsOf(files).map((r) => r.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('leaves out empty groups', () => {
    expect(changeGroups([file('a', undefined, 'modified')]).map((g) => g.id)).toEqual(['work'])
    expect(changeGroups([])).toEqual([])
  })
})

describe('shownRow', () => {
  it('keeps the picked side, follows a file to its other group, else shows the first', () => {
    const rows = rowsOf(files)
    expect(shownRow(rows, { path: 'both.ts', area: 'work' })?.key).toBe('work:both.ts')
    expect(shownRow(rows, { path: 'ready.ts', area: 'work' })?.key).toBe('index:ready.ts')
    expect(shownRow(rows, { path: 'new.ts' })?.key).toBe('work:new.ts')
    expect(shownRow(rows, { path: 'gone.ts' })?.file.path).toBe('clash.ts')
    expect(shownRow(rows, null)?.file.path).toBe('clash.ts')
    expect(shownRow([], null)).toBeNull()
  })
})

it('names a part to diff only for a file with both', () => {
  expect(rowsOf(files).map(diffArea)).toEqual([undefined, 'index', undefined, 'work', undefined])
  expect(flatRows(files).map(diffArea)).toEqual([undefined, undefined, undefined, undefined])
})

describe('discard', () => {
  it('is offered only for what the server can put back or delete', () => {
    const of = (f: GitChangedFile) => rowsOf([f]).map(canDiscard)
    expect(of(file('a', undefined, 'modified'))).toEqual([true])
    expect(of(file('a', 'modified'))).toEqual([false])
    expect(of(file('a'))).toEqual([false])
    expect(of(file('a', undefined, 'added'))).toEqual([false])
    expect(of(file('repo/', undefined, 'untracked'))).toEqual([false])
    expect(of(file('sub', undefined, 'modified', { submodule: true }))).toEqual([false])
  })

  it('says when a file is deleted for good', () => {
    const work = changeGroups([
      file('d/a.ts', undefined, 'modified'),
      file('d/n.ts', undefined, 'untracked'),
      file('s.ts', 'modified', 'modified')
    ])
    const [a, n, s] = work.find((g) => g.id === 'work')!.rows
    expect(discardAsk([a])).toMatchObject({ title: 'Discard changes in a.ts?', message: expect.stringContaining('last commit') })
    expect(discardAsk([s]).message).toContain('staged version')
    expect(discardAsk([n])).toMatchObject({ title: 'Delete n.ts?', confirm: 'Delete file' })
    expect(discardAsk([a, n, s]).message).toBe(
      'Changes in 2 files are discarded. 1 file git does not track yet is deleted for good. This cannot be undone.'
    )
    expect(discardAsk([a, s]).message).toBe('Changes in 2 files are discarded. This cannot be undone.')
  })
})

it('blocks a commit with conflicts or without a message', () => {
  const clean = changeGroups([file('a', 'modified')])
  expect(commitBlock('Say it', clean)).toBeNull()
  expect(commitBlock(' \n', clean)).toMatch(/message/)
  expect(commitBlock('Say it', changeGroups(files))).toMatch(/conflicts/)
})

describe('the kept message', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('is kept per chat, dropped once empty, and survives a missing storage', () => {
    const m = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => m.set(k, v),
      removeItem: (k: string) => m.delete(k)
    })
    saveMessage('c1', 'Half a mess')
    expect([loadMessage('c1'), loadMessage('c2')]).toEqual(['Half a mess', ''])
    saveMessage('c1', '')
    expect(m.size).toBe(0)
    vi.unstubAllGlobals()
    expect(() => saveMessage('c1', 'x')).not.toThrow()
    expect(loadMessage('c1')).toBe('')
  })
})
