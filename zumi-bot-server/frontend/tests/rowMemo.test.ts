import { describe, expect, it } from 'vitest'
import type { ChatRating } from '@zumibot/shared/ratings'
import type { AgentItem } from '../src/state/messageGroups'
import { same, sameGroup, sameHandlers, sameProps, stableHandlers } from '../src/state/rowMemo'

const reply = (id: string, text = 'hi'): AgentItem => ({ type: 'assistant', id, text, ts: 1 })
const tool = (id: string, extra: object = {}): AgentItem =>
  ({ type: 'tool', id, name: 'Bash', input: {}, result: 'x', isError: false, blocked: false, ts: 1, ...extra }) as AgentItem
const approval = (id: string): AgentItem =>
  ({
    type: 'approval',
    id,
    toolUseId: null,
    toolName: 'Bash',
    input: {},
    description: null,
    reason: null,
    status: 'pending',
    ts: 1
  }) as AgentItem

describe('stableHandlers', () => {
  it('keeps a function its identity and calls the latest one', () => {
    const stable = stableHandlers()
    const a = stable({ go: () => 'old', n: 1 })
    const b = stable({ go: () => 'new', n: 2 })
    expect(b.go).toBe(a.go)
    expect(a.go()).toBe('new')
    expect(b.n).toBe(2)
  })
  it('passes arguments and the result through', () => {
    const { add } = stableHandlers()({ add: (x: number, y: number) => x + y })
    expect(add(2, 3)).toBe(5)
  })
  it('leaves an absent handler absent, so what depends on it hides', () => {
    const stable = stableHandlers()
    const on = stable<{ go: (() => void) | null }>({ go: () => {} })
    expect(stable<{ go: (() => void) | null }>({ go: null }).go).toBeNull()
    expect('go' in stable({})).toBe(false)
    // A click that was already on its way when the handler went away does nothing.
    expect(() => on.go?.()).not.toThrow()
    expect(stable<{ go: (() => void) | null }>({ go: () => {} }).go).toBe(on.go)
  })
})

describe('same', () => {
  it('compares lists, sets, maps and plain objects by what they hold, to the depth given', () => {
    const x = {}
    expect(same([x], [x], 1)).toBe(true)
    expect(same([x], [{}], 1)).toBe(false)
    expect(same([x], [x, x], 1)).toBe(false)
    expect(same(new Set(['a']), new Set(['a']), 1)).toBe(true)
    expect(same(new Set(['a']), new Set(['b']), 1)).toBe(false)
    expect(same(new Map([['a', x]]), new Map([['a', x]]), 1)).toBe(true)
    expect(same(new Map([['a', x]]), new Map([['a', { y: 1 }]]), 1)).toBe(false)
    expect(same({ a: [1] }, { a: [1] }, 2)).toBe(true)
    expect(same({ a: [1] }, { a: [1] }, 1)).toBe(false)
  })
  it('tells a missing key from an undefined one, and different kinds apart', () => {
    expect(same({ a: undefined }, { b: undefined }, 1)).toBe(false)
    expect(same([], {}, 1)).toBe(false)
    expect(same(null, {}, 1)).toBe(false)
    expect(same(new Map(), new Set(), 1)).toBe(false)
  })
})

describe('sameProps', () => {
  it('is false for a prop added, taken away or changed', () => {
    expect(sameProps({ a: 1 }, { a: 1 })).toBe(true)
    expect(sameProps({ a: 1 }, { a: 1, b: 2 })).toBe(false)
    expect(sameProps({ a: 1, b: 2 }, { a: 1 })).toBe(false)
    expect(sameProps({ a: 1 }, { a: 2 })).toBe(false)
  })
})

const fn = (): void => {}
type Handlers = Parameters<typeof sameHandlers>[0]
const handlers = (over: Partial<Handlers> = {}): Handlers => ({
  reactions: {},
  resendOf: () => null,
  busy: new Set<string>(),
  onReply: fn,
  ...over
})

describe('sameHandlers', () => {
  const items = [reply('a'), tool('t')]
  const changed = (over: Partial<Handlers>, from: Partial<Handlers> = {}): boolean => !sameHandlers(handlers(from), handlers(over), items)

  it('ignores a new object holding the same for these items', () => {
    expect(changed({})).toBe(false)
    expect(changed({ reactions: { a: ['👍'] } }, { reactions: { a: ['👍'], z: ['🎉'] } })).toBe(false)
    expect(changed({ busy: new Set(['fork:z', 'resend:z']) })).toBe(false)
  })
  it("sees this row's reaction, Resend, busy mark, revert, rating and reminder change", () => {
    expect(changed({ reactions: { a: ['👍'] } })).toBe(true)
    expect(changed({ resendOf: (id) => (id === 'a' ? 'u' : null) })).toBe(true)
    expect(changed({ busy: new Set(['fork:a']) })).toBe(true)
    const resendOf = (): string => 'u'
    expect(changed({ resendOf, busy: new Set(['resend:u']) }, { resendOf })).toBe(true)
    expect(
      changed({ revertOf: () => ({ label: 'Revert', disabled: false }) }, { revertOf: () => ({ label: 'Revert', disabled: true }) })
    ).toBe(true)
    const rating = { itemId: 'a', rating: 'up', note: null } as unknown as ChatRating
    const onRate = async (): Promise<void> => {}
    expect(changed({ rate: { byItem: new Map([['a', rating]]), onRate } }, { rate: { byItem: new Map(), onRate } })).toBe(true)
    expect(changed({ rate: { byItem: new Map([['z', rating]]), onRate } }, { rate: { byItem: new Map(), onRate } })).toBe(false)
    const reminder = { id: 'r' } as never
    expect(changed({ remind: { chatId: 'c', byItem: new Map([['a', reminder]]) } }, { remind: { chatId: 'c', byItem: new Map() } })).toBe(
      true
    )
  })
  it('sees an action come or go, and any handler it does not know', () => {
    expect(changed({ onFork: fn })).toBe(true)
    expect(changed({ readOnly: true })).toBe(true)
    expect(changed({ later: 1 } as Partial<Handlers>)).toBe(true)
    expect(sameHandlers(undefined, handlers(), items)).toBe(false)
    expect(sameHandlers(undefined, undefined, items)).toBe(true)
  })
})

describe('sameGroup', () => {
  type Group = Parameters<typeof sameGroup>[0]
  const group = (over: object = {}): Group => ({ items: [REPLY], chatRunning: false, streaming: '', ...over })
  const REPLY = reply('a')

  it('ignores a new list of the same items', () => {
    expect(sameGroup(group(), group())).toBe(true)
  })
  it('sees an item added or replaced, and any other prop change', () => {
    expect(sameGroup(group(), group({ items: [REPLY, tool('t')] }))).toBe(false)
    expect(sameGroup(group(), group({ items: [reply('a', 'more')] }))).toBe(false)
    expect(sameGroup(group(), group({ streaming: 'x' }))).toBe(false)
    expect(sameGroup(group(), group({ dimmed: true }))).toBe(false)
    expect(sameGroup(group(), group({ handlers: handlers({ reactions: { a: ['👍'] } }) }))).toBe(false)
  })
  it('redraws on a run starting or ending only where a card shows it', () => {
    expect(sameGroup(group(), group({ chatRunning: true }))).toBe(true)
    for (const items of [[approval('p')], [tool('t', { blockedBy: 'classifier' })]])
      expect(sameGroup(group({ items }), group({ items, chatRunning: true }))).toBe(false)
  })
  it("reads the chat and its items only for a refused command's Allow card and an approval", () => {
    const allow = (): object => ({ chat: {}, items: [] })
    expect(sameGroup(group({ allow: allow() }), group({ allow: allow() }))).toBe(true)
    const items = [tool('t', { blockedBy: 'classifier' })]
    expect(sameGroup(group({ items, allow: { chat: { a: 1 } } }), group({ items, allow: { chat: { a: 2 } } }))).toBe(false)
    expect(sameGroup(group({ allow: allow() }), group())).toBe(false)
  })
})
