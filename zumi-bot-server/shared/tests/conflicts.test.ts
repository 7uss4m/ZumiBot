import { describe, expect, it } from 'vitest'
import { CONFLICT_FILES_MAX, conflictsKey, conflictsRecord, findConflicts, mergeOrder, type ChatFiles } from '@zumibot/shared/conflicts'

const entry = (overrides: Partial<ChatFiles> & { chatId: string }): ChatFiles => ({
  repo: '/repo',
  root: `/repo-${overrides.chatId}`,
  branch: `zumibot/${overrides.chatId}`,
  files: [],
  ...overrides
})

describe('mergeOrder', () => {
  it('recommends the branch with fewer changed files first', () => {
    const a = entry({ chatId: 'a', branch: 'feat/small', files: ['x.ts', 'y.ts'], startedAt: 200 })
    const b = entry({ chatId: 'b', branch: 'feat/big', files: ['x.ts', 'z.ts', 'w.ts', 'v.ts'], startedAt: 100 })
    const expected = {
      first: 'a',
      then: 'b',
      firstBranch: 'feat/small',
      thenBranch: 'feat/big',
      reason: 'fewer changed files (2 vs 4)'
    }
    expect(mergeOrder(a, b)).toEqual(expected)
    expect(mergeOrder(b, a)).toEqual(expected)
  })

  it('breaks equal file counts by earlier startedAt', () => {
    const a = entry({ chatId: 'a', branch: 'b1', files: ['x.ts', 'y.ts'], startedAt: 500 })
    const b = entry({ chatId: 'b', branch: 'b2', files: ['x.ts', 'z.ts'], startedAt: 100 })
    const expected = {
      first: 'b',
      then: 'a',
      firstBranch: 'b2',
      thenBranch: 'b1',
      reason: 'same number of changed files (2); started earlier'
    }
    expect(mergeOrder(a, b)).toEqual(expected)
    expect(mergeOrder(b, a)).toEqual(expected)
  })

  it('breaks a full tie deterministically by chatId', () => {
    const a = entry({ chatId: 'chat-a', branch: 'b1', files: ['x.ts'] })
    const b = entry({ chatId: 'chat-b', branch: 'b2', files: ['x.ts'] })
    const expected = {
      first: 'chat-a',
      then: 'chat-b',
      firstBranch: 'b1',
      thenBranch: 'b2',
      reason: 'same number of changed files (1)'
    }
    expect(mergeOrder(a, b)).toEqual(expected)
    expect(mergeOrder(b, a)).toEqual(expected)
  })

  it('counts unique files when duplicates are present', () => {
    const a = entry({ chatId: 'a', files: ['x.ts', 'x.ts', 'x.ts'] })
    const b = entry({ chatId: 'b', files: ['x.ts', 'y.ts'] })
    expect(mergeOrder(a, b).first).toBe('a')
    expect(mergeOrder(a, b).reason).toBe('fewer changed files (1 vs 2)')
  })
})

describe('findConflicts', () => {
  it('returns an empty map when files are disjoint or only one chat exists', () => {
    expect(findConflicts([]).size).toBe(0)
    expect(findConflicts([entry({ chatId: 'a', files: ['a.ts'] })]).size).toBe(0)
    expect(findConflicts([entry({ chatId: 'a', files: ['a.ts'] }), entry({ chatId: 'b', files: ['b.ts'] })]).size).toBe(0)
  })

  it('reports overlapping files symmetrically on both chats, sorted', () => {
    const a = entry({ chatId: 'a', branch: 'br-a', files: ['z.ts', 'a.ts', 'only-a.ts'], startedAt: 10 })
    const b = entry({ chatId: 'b', branch: 'br-b', files: ['a.ts', 'z.ts'], startedAt: 20 })
    const got = findConflicts([a, b])

    expect(got.size).toBe(2)
    expect(got.get('a')).toEqual([
      {
        chatId: 'a',
        otherChatId: 'b',
        branch: 'br-a',
        otherBranch: 'br-b',
        files: ['a.ts', 'z.ts'],
        count: 2,
        fileCount: 3,
        otherFileCount: 2,
        order: {
          first: 'b',
          then: 'a',
          firstBranch: 'br-b',
          thenBranch: 'br-a',
          reason: 'fewer changed files (2 vs 3)'
        }
      }
    ])
    expect(got.get('b')).toEqual([
      {
        chatId: 'b',
        otherChatId: 'a',
        branch: 'br-b',
        otherBranch: 'br-a',
        files: ['a.ts', 'z.ts'],
        count: 2,
        fileCount: 2,
        otherFileCount: 3,
        order: {
          first: 'b',
          then: 'a',
          firstBranch: 'br-b',
          thenBranch: 'br-a',
          reason: 'fewer changed files (2 vs 3)'
        }
      }
    ])
  })

  it('ignores pairs in different repos', () => {
    const got = findConflicts([
      entry({ chatId: 'a', repo: '/repo-1', files: ['src/index.ts'] }),
      entry({ chatId: 'b', repo: '/repo-2', files: ['src/index.ts'] })
    ])
    expect(got.size).toBe(0)
  })

  it('ignores pairs that share the same worktree root', () => {
    const got = findConflicts([
      entry({ chatId: 'a', repo: '/repo', root: '/repo-shared', files: ['src/index.ts'] }),
      entry({ chatId: 'b', repo: '/repo', root: '/repo-shared', files: ['src/index.ts'] })
    ])
    expect(got.size).toBe(0)
  })

  it('never counts the same conflicting root twice when multiple chats share that root', () => {
    const a1 = entry({ chatId: 'a1', repo: '/repo', root: '/repo-main', files: ['src/x.ts'], startedAt: 100, updatedAt: 1000 })
    const a2 = entry({ chatId: 'a2', repo: '/repo', root: '/repo-main', files: ['src/x.ts'], startedAt: 200, updatedAt: 2000 })
    const b = entry({ chatId: 'b', repo: '/repo', root: '/repo-wt2', files: ['src/x.ts'], startedAt: 150, updatedAt: 1500 })

    const got = findConflicts([a1, a2, b])
    // b sees /repo-main only once (represented by the more recently active chat a2), not twice.
    expect(got.get('b')?.map((c) => c.otherChatId)).toEqual(['a2'])
    expect(got.get('a1')?.map((c) => c.otherChatId)).toEqual(['b'])
    expect(got.get('a2')?.map((c) => c.otherChatId)).toEqual(['b'])
    // Deterministic regardless of input order.
    expect(conflictsKey(conflictsRecord(got))).toBe(conflictsKey(conflictsRecord(findConflicts([b, a2, a1]))))
  })

  it('caps overlapping file lists at CONFLICT_FILES_MAX while preserving total count', () => {
    const many = Array.from({ length: CONFLICT_FILES_MAX + 12 }, (_, i) => `f-${String(i).padStart(3, '0')}.ts`)
    const got = findConflicts([entry({ chatId: 'a', files: many }), entry({ chatId: 'b', files: [...many].reverse() })])
    const row = got.get('a')![0]!
    expect(row.files).toHaveLength(CONFLICT_FILES_MAX)
    expect(row.count).toBe(CONFLICT_FILES_MAX + 12)
    expect(row.files[0]).toBe('f-000.ts')
    expect(row.files.at(-1)).toBe(`f-${String(CONFLICT_FILES_MAX - 1).padStart(3, '0')}.ts`)
  })

  it('sorts multiple conflicts per chat by overlap count descending then chatId', () => {
    const got = findConflicts([
      entry({ chatId: 'a', files: ['1.ts', '2.ts', '3.ts'] }),
      entry({ chatId: 'b', files: ['1.ts'] }),
      entry({ chatId: 'c', files: ['1.ts', '2.ts'] })
    ])
    expect(got.get('a')!.map((c) => c.otherChatId)).toEqual(['c', 'b'])
  })
})

describe('conflictsRecord and conflictsKey', () => {
  it('produces identical keys regardless of input chat ordering and changes when files change', () => {
    const a = entry({ chatId: 'a', files: ['a.ts', 'b.ts'] })
    const b = entry({ chatId: 'b', files: ['b.ts'] })
    const k1 = conflictsKey(conflictsRecord(findConflicts([a, b])))
    const k2 = conflictsKey(conflictsRecord(findConflicts([b, a])))
    expect(k1).toBe(k2)
    const k3 = conflictsKey(conflictsRecord(findConflicts([a, entry({ chatId: 'b', files: ['a.ts', 'b.ts'] })])))
    expect(k3).not.toBe(k1)
  })
})
