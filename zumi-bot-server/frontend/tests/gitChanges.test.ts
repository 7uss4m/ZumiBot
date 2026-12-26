import { describe, expect, it } from 'vitest'
import type { ChatWorktree, GitChangedFile, GitChanges, GitFileDiff } from '@zumibot/shared/types'
import { changeRows, copyText, filesLine, lineTotals, pathLine, sinceStart } from '../src/state/gitChanges'

const diff = (before: GitFileDiff['before'], after: GitFileDiff['after']): GitFileDiff => ({ path: 'a.ts', before, after })
const file = (path: string, extra: Partial<GitChangedFile> = {}): GitChangedFile => ({
  path,
  kind: 'modified',
  staged: false,
  added: 1,
  removed: 1,
  ...extra
})
const kinds = (rows: ReturnType<typeof changeRows>): string[] => rows.map((r) => r.kind)

describe('changeRows', () => {
  it('diffs the two texts', () => {
    const rows = changeRows(diff({ text: 'a\nb\n' }, { text: 'a\nc\n' }), 'diff')
    expect(kinds(rows)).toEqual(['hunk', 'ctx', 'del', 'add'])
  })
  it('shows a new file as all added and a deleted one as all removed', () => {
    expect(kinds(changeRows(diff({ miss: 'absent' }, { text: 'x\ny\n' }), 'diff'))).toEqual(['hunk', 'add', 'add'])
    expect(kinds(changeRows(diff({ text: 'x\n' }, { miss: 'absent' }), 'diff'))).toEqual(['hunk', 'del'])
  })
  it('says why there is no diff: binary, too big, a submodule, no text change, an empty new file', () => {
    expect(changeRows(diff({ text: 'a' }, { miss: 'binary' }), 'diff')).toEqual([{ kind: 'miss', text: 'Binary file' }])
    expect(changeRows(diff({ miss: 'too-big' }, { text: 'a' }), 'diff')).toEqual([{ kind: 'miss', text: 'File over 1 MB' }])
    expect(changeRows(diff({ miss: 'submodule' }, { miss: 'submodule' }), 'diff')).toEqual([
      { kind: 'miss', text: 'Submodule: no text to show' }
    ])
    expect(changeRows(diff({ text: 'a\n' }, { text: 'a\n' }), 'diff')).toEqual([{ kind: 'same', text: 'No changes to its text' }])
    expect(changeRows(diff({ miss: 'absent' }, { text: '' }), 'diff')).toEqual([{ kind: 'same', text: 'Empty file' }])
    expect(changeRows(diff({ miss: 'absent' }, { miss: 'absent' }), 'diff')).toEqual([{ kind: 'same', text: 'No changes' }])
  })
  it('shows either whole side, numbered on its own side', () => {
    const d = diff({ text: 'a\nb\n' }, { miss: 'absent' })
    expect(changeRows(d, 'old')).toEqual([
      { kind: 'ctx', text: 'a', oldNo: 1, newNo: null },
      { kind: 'ctx', text: 'b', oldNo: 2, newNo: null }
    ])
    expect(changeRows(d, 'new')).toEqual([{ kind: 'miss', text: 'Deleted from the folder' }])
    expect(changeRows(diff({ miss: 'absent' }, { text: 'z\n' }), 'old')).toEqual([{ kind: 'miss', text: 'Not in the last commit' }])
    expect(changeRows(diff({ miss: 'absent' }, { text: '' }), 'new')).toEqual([{ kind: 'same', text: 'Empty file' }])
  })
})

describe('copyText', () => {
  it('copies the old file in Old and the file now otherwise; nothing without text', () => {
    const d = diff({ text: 'old' }, { text: 'new' })
    expect(copyText(d, 'old')).toBe('old')
    expect(copyText(d, 'new')).toBe('new')
    expect(copyText(d, 'diff')).toBe('new')
    expect(copyText(diff({ text: 'old' }, { miss: 'absent' }), 'diff')).toBeNull()
  })
})

describe('list helpers', () => {
  const changes = (files: GitChangedFile[], more = 0): GitChanges => ({ top: '/r', branch: 'main', head: 'abc1234', files, more })

  it('totals the counted lines', () => {
    expect(
      lineTotals([file('a', { added: 3, removed: 1 }), file('b', { added: null, removed: null }), file('c', { added: 2, removed: 0 })])
    ).toEqual({ added: 5, removed: 1 })
  })
  it('counts files, the ones past the cap too', () => {
    expect(filesLine(changes([]))).toBe('No uncommitted changes')
    expect(filesLine(changes([file('a')]))).toBe('1 file changed')
    expect(filesLine(changes([file('a'), file('b')], 3))).toBe('5 files changed')
  })
  it("names a rename's old path", () => {
    expect(pathLine(file('new.ts', { kind: 'renamed', from: 'old.ts' }))).toBe('old.ts → new.ts')
    expect(pathLine(file('a.ts'))).toBe('a.ts')
  })
})

describe('sinceStart', () => {
  const wt = (base?: string): ChatWorktree => ({
    root: '/r-x',
    branch: 'zumibot/x',
    source: '/r',
    folder: '/r',
    links: [],
    ...(base ? { base } : {})
  })
  const listed = (extra: Partial<GitChanges> = {}): GitChanges => ({
    top: '/r',
    branch: 'main',
    head: 'abc1234',
    files: [],
    more: 0,
    ...extra
  })

  it("shows on the chat's worktree, measuring from its base", () => {
    expect(sinceStart(wt('b1'), undefined)).toMatchObject({ show: true, base: 'b1' })
    expect(sinceStart(wt('b1'), listed({ base: 'b1' }))).toMatchObject({ show: true, base: 'b1' })
    expect(sinceStart(wt(), listed())).toMatchObject({ show: true, base: undefined, missing: expect.stringContaining('before base diffs') })
  })

  it('hides on a plain chat', () => {
    expect(sinceStart(undefined, undefined).show).toBe(false)
    expect(sinceStart(undefined, listed()).show).toBe(false)
    expect(sinceStart(undefined, null).show).toBe(false)
  })

  it("shows on the agent's own worktree, measuring from where its branch started, even in a plain chat", () => {
    expect(sinceStart(undefined, listed({ agentTree: '/tmp/wt', base: 's1' }))).toMatchObject({ show: true, base: 's1' })
    // The chat worktree's base belongs to another folder.
    expect(sinceStart(wt('b1'), listed({ agentTree: '/tmp/wt' }))).toMatchObject({
      show: true,
      base: undefined,
      missing: expect.stringContaining("agent's worktree")
    })
  })
})
