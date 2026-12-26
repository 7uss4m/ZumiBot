import { describe, expect, it } from 'vitest'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { boardPrompt, emptyBoard } from '@zumibot/shared/whiteboard'
import { branchLine, buildBranchTree, familyOf, nextSwitch } from '../../src/core/chat/branchTree'
import { branch, switchTo, type UserItem, type Versions } from '../../src/core/chat/versions'

const user = (id: string, text = id): UserItem => ({ type: 'user', id, text, ts: 1 })
const reply = (id: string): ChatItem => ({ type: 'assistant', id, text: id, ts: 2 })
const ids = (items: readonly ChatItem[]) => items.map((i) => i.id)
const meta = (id: string, extra: Partial<ChatMeta> = {}): ChatMeta =>
  ({ id, agentName: 'a', sessionId: null, cwd: '/', title: id, createdAt: 1, updatedAt: 1, inFlight: false, ...extra }) as ChatMeta

/** a, a1, m (edited to m2), then in m2's branch: x (edited to x2). */
function nested(): { items: ChatItem[]; versions: Versions } {
  const one = branch([user('a'), reply('a1'), user('m'), reply('m1')], {}, 'm', user('m2'))
  const two = [...one.items, reply('r2'), user('x'), reply('x1')]
  const three = branch(two, one.versions, 'x', user('x2'))
  return { items: [...three.items, reply('y1')], versions: three.versions }
}

describe('branchTree', () => {
  it('maps every version, nested ones under the branch that holds them, and focuses the shown one', () => {
    const { items, versions } = nested()
    const t = buildBranchTree([{ meta: meta('c'), items, versions }], 'c')
    expect(t.nodes.map((n) => [n.key, n.parent, n.onScreen])).toEqual([
      ['c', null, true],
      ['c/m:0', 'c', false],
      ['c/m:1', 'c', true],
      ['c/m:1/x:0', 'c/m:1', false],
      ['c/m:1/x:1', 'c/m:1', true]
    ])
    expect(t.focus).toBe('c/m:1/x:1')
    expect(t.nodes[1]).toMatchObject({ kind: 'version', label: 'm', index: 0, count: 2 })
  })

  it('labels a sent whiteboard by its note', () => {
    const first = user('m', boardPrompt(emptyBoard(), 'Build this'))
    const { items, versions } = branch([first, reply('m1')], {}, 'm', user('m2'))
    expect(buildBranchTree([{ meta: meta('c'), items, versions }], 'c').nodes[1].label).toBe('Build this')
  })

  it('walks a hidden version that has versions of its own', () => {
    const { items, versions } = nested()
    // Show m's first version: x's set now sits in a hidden tail.
    const back = switchTo(items, versions, 'm2', 0)
    const t = buildBranchTree([{ meta: meta('c'), items: back.items, versions: back.versions }], 'c')
    expect(t.nodes.map((n) => n.key)).toEqual(['c', 'c/m:0', 'c/m:1', 'c/m:1/x:0', 'c/m:1/x:1'])
    expect(t.focus).toBe('c/m:0')
    expect(t.nodes.find((n) => n.key === 'c/m:1/x:1')?.onScreen).toBe(false)
  })

  it('reads a branch line without storing anything, and names the next switch', () => {
    const { items, versions } = nested()
    const back = switchTo(items, versions, 'm2', 0)
    const path = [
      { root: 'm', index: 1 },
      { root: 'x', index: 0 }
    ]
    expect(ids(branchLine(back.items, back.versions, path))).toEqual(['a', 'a1', 'm2', 'r2', 'x', 'x1'])
    expect(ids(back.items)).toEqual(['a', 'a1', 'm', 'm1'])
    expect(nextSwitch(back.items, path)).toEqual({ itemId: 'm', index: 1 })
    expect(nextSwitch(items, [{ root: 'm', index: 1 }])).toBeNull()
    expect(() => branchLine(items, versions, [{ root: 'nope', index: 0 }])).toThrow('Branch not found')
  })

  it('hangs forks under the branch holding their message; a fork at a version starts before it', () => {
    const { items, versions } = nested()
    const family = [
      { meta: meta('c'), items, versions },
      { meta: meta('f1', { forkedFrom: { chatId: 'c', itemId: 'r2' }, createdAt: 2 }), items: [], versions: {} },
      { meta: meta('f2', { forkedFrom: { chatId: 'c', itemId: 'x2' }, createdAt: 3 }), items: [], versions: {} },
      { meta: meta('f3', { forkedFrom: { chatId: 'c', itemId: 'gone' }, createdAt: 4 }), items: [], versions: {} }
    ]
    const t = buildBranchTree(family, 'f1')
    const parent = (k: string) => t.nodes.find((n) => n.key === k)?.parent
    expect(parent('f1')).toBe('c/m:1')
    expect(parent('f2')).toBe('c/m:1')
    expect(parent('f3')).toBe('c')
    expect(t.focus).toBe('f1')
  })

  it('finds the family from any member, skipping loops and other chats', () => {
    const all = [
      meta('root'),
      meta('k1', { forkedFrom: { chatId: 'root', itemId: 'i' }, createdAt: 3 }),
      meta('k2', { forkedFrom: { chatId: 'root', itemId: 'i' }, createdAt: 2 }),
      meta('g', { forkedFrom: { chatId: 'k1', itemId: 'i' } }),
      meta('other'),
      meta('loopA', { forkedFrom: { chatId: 'loopB', itemId: 'i' } }),
      meta('loopB', { forkedFrom: { chatId: 'loopA', itemId: 'i' } })
    ]
    expect(familyOf('g', all).map((m) => m.id)).toEqual(['root', 'k2', 'k1', 'g'])
    expect(
      familyOf('loopA', all)
        .map((m) => m.id)
        .sort()
    ).toEqual(['loopA', 'loopB'])
    expect(familyOf('missing', all)).toEqual([])
  })
})
