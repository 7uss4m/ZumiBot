import { describe, expect, it } from 'vitest'
import type { BranchNode, BranchTree, ChatItem } from '@zumibot/shared/types'
import { branchCount, branchRows, compareBranches, jumpOf, nodeTag, toggleCompare } from '../src/state/branchMap'

const node = (key: string, parent: string | null, extra: Partial<BranchNode> = {}): BranchNode => ({
  key,
  parent,
  chatId: key.split('/')[0],
  kind: parent === null || !key.includes('/') ? 'chat' : 'version',
  label: key,
  path: [],
  onScreen: false,
  at: 0,
  ...extra
})

const tree: BranchTree = {
  nodes: [
    node('c', null),
    node('c/m:0', 'c', { index: 0, count: 2 }),
    node('c/m:1', 'c', { index: 1, count: 2, path: [{ root: 'm', index: 1 }] }),
    node('f', 'c/m:0'),
    node('c/m:1/x:0', 'c/m:1', { index: 0, count: 2 })
  ],
  focus: 'f'
}

describe('branchMap', () => {
  it('lays rows out depth first with rails, and marks the way to the focused branch', () => {
    const rows = branchRows(tree)
    expect(rows.map((r) => [r.node.key, r.depth, r.last, r.onPath, r.focus])).toEqual([
      ['c', 0, true, true, false],
      ['c/m:0', 1, false, true, false],
      ['f', 2, true, true, true],
      ['c/m:1', 1, true, false, false],
      ['c/m:1/x:0', 2, true, false, false]
    ])
    // Under m:0 the rail of its later sibling m:1 keeps going.
    expect(rows[2].rails).toEqual([false, true])
    expect(rows[4].rails).toEqual([false, false])
  })

  it('counts leaves as branches', () => {
    expect(branchCount(tree)).toBe(2)
    expect(branchCount({ nodes: [node('c', null)], focus: 'c' })).toBe(1)
  })

  it('keeps two picks for compare, dropping the oldest', () => {
    expect(toggleCompare([], 'a')).toEqual(['a'])
    expect(toggleCompare(['a', 'b'], 'c')).toEqual(['b', 'c'])
    expect(toggleCompare(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('tags and jumps', () => {
    expect(nodeTag(tree.nodes[2])).toBe('v2/2')
    expect(nodeTag(tree.nodes[0])).toBe('Start')
    expect(nodeTag(tree.nodes[3])).toBe('Fork')
    expect(jumpOf(tree.nodes[2], 'c')).toEqual({ open: null, path: [{ root: 'm', index: 1 }] })
    expect(jumpOf(tree.nodes[3], 'c')).toEqual({ open: 'f', path: [] })
  })

  it('compares after the shared start, leaving out tool rows and Run results', () => {
    const u = (id: string): ChatItem => ({ type: 'user', id, text: id, ts: 1 })
    const a = (id: string): ChatItem => ({ type: 'assistant', id, text: id, ts: 1 })
    const run = { type: 'user', id: 'run', text: 'r', ts: 1, run: {} } as unknown as ChatItem
    const tool = { type: 'tool', id: 't' } as unknown as ChatItem
    const r = compareBranches([u('1'), tool, a('2'), u('3'), a('4')], [u('1'), a('2'), run, u('5')])
    expect(r.shared).toBe(2)
    expect(r.left.map((i) => i.id)).toEqual(['3', '4'])
    expect(r.right.map((i) => i.id)).toEqual(['5'])
  })
})
