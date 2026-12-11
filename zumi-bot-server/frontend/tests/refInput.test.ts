import { describe, expect, it } from 'vitest'
import type { ChatMeta } from '@zumibot/shared/types'
import type { TodoItem } from '@zumibot/shared/todos'
import { refOf, refOptions, refQuery, refTitle, type RefSource } from '../src/state/refInput'

const chat = (id: string, o: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName: 'coder',
  sessionId: null,
  cwd: '/tmp',
  title: id,
  createdAt: 1,
  updatedAt: 1,
  inFlight: false,
  ...o
})
const card = (id: string, o: Partial<TodoItem> = {}): TodoItem => ({
  id,
  text: id,
  group: null,
  from: { chatId: null } as unknown as TodoItem['from'],
  addedBy: 'user',
  done: null,
  removed: null,
  last: { action: 'added', by: 'user', at: 1 } as unknown as TodoItem['last'],
  rev: 1,
  updatedAt: 1,
  ...o
})
const src = (chats: ChatMeta[], cards: TodoItem[] = [], current: string | null = null): RefSource => ({ chats, cards, current })

describe('refQuery', () => {
  it('finds the #text before the caret', () => {
    expect(refQuery('#')).toEqual({ start: 0, query: '' })
    expect(refQuery('see #fix lo')).toEqual({ start: 4, query: 'fix lo' })
  })

  it('ignores C#, glued, numeric, spaced, doubled and too long text', () => {
    for (const s of ['C#', 'a#b', '#123', '# heading', '##', 'x #a#b', '#' + 'x'.repeat(61)]) expect(refQuery(s)).toBeNull()
    expect(refQuery('#' + 'x'.repeat(60))?.query).toHaveLength(60)
  })
})

describe('refOptions and a website visitor chat', () => {
  it("never lists it: a visitor's words are not the owner's to hand to an agent", () => {
    const rows = refOptions('', src([chat('mine'), chat('visitor', { embed: { embedId: 'e', visitorId: 'v' } })]))
    expect(rows.map((r) => (r.kind === 'chat' ? r.chat.id : r.card.id))).toEqual(['mine'])
    expect(refOptions('visitor', src([chat('visitor', { embed: { embedId: 'e', visitorId: 'v' } })]))).toEqual([])
  })
})

describe('refOptions chats', () => {
  it('leaves out archived chats and the current one, newest first', () => {
    const chats = [
      chat('old', { updatedAt: 1 }),
      chat('new', { updatedAt: 9 }),
      chat('gone', { archivedAt: 5 }),
      chat('here', { updatedAt: 99 })
    ]
    const out = refOptions('', src(chats, [], 'here'))
    expect(out.map((o) => refOf(o).id)).toEqual(['new', 'old'])
  })

  it('matches when every query word prefixes a title word, in any order, ignoring case', () => {
    const chats = [chat('a', { title: 'Fix the login page' })]
    for (const q of ['fix lo', 'lo fix', 'FIX']) expect(refOptions(q, src(chats))).toHaveLength(1)
    expect(refOptions('xyz', src(chats))).toEqual([])
    expect(refOptions('fix xyz', src(chats))).toEqual([])
  })

  it('also matches a single chat by its agent display name', () => {
    const chats = [chat('a', { title: 'Untitled', agentName: 'code-reviewer' })]
    expect(refOptions('reviewer', src(chats))).toHaveLength(1)
    expect(refOptions('reviewer untitled', src(chats))).toHaveLength(1)
  })

  it('matches a room by its title only', () => {
    const room = chat('r', { agentName: '', title: 'Planning room', group: {} as unknown as ChatMeta['group'] })
    expect(refOptions('plan', src([room]))).toHaveLength(1)
    expect(refOptions('coder', src([room]))).toEqual([])
  })

  it('caps the list: 5 for an empty query, 8 for a query', () => {
    const chats = Array.from({ length: 12 }, (_, i) => chat(`c${i}`, { title: `topic ${i}`, updatedAt: i }))
    expect(refOptions('', src(chats))).toHaveLength(5)
    expect(refOptions('topic', src(chats))).toHaveLength(8)
  })
})

describe('refOptions cards', () => {
  it('leaves out removed cards, lists open before done, newest first, after the chats', () => {
    const cards = [
      card('done-new', { done: { at: 1, by: 'user' } as unknown as TodoItem['done'], updatedAt: 50 }),
      card('open-old', { updatedAt: 1 }),
      card('open-new', { updatedAt: 9 }),
      card('removed', { removed: { at: 1, by: 'user' } as unknown as TodoItem['removed'] })
    ]
    const out = refOptions('', src([chat('c')], cards))
    expect(out.map(refOf)).toEqual([
      { kind: 'chat', id: 'c' },
      { kind: 'card', id: 'open-new' },
      { kind: 'card', id: 'open-old' },
      { kind: 'card', id: 'done-new' }
    ])
  })

  it('matches by the card title and caps like chats', () => {
    const cards = Array.from({ length: 12 }, (_, i) => card(`k${i}`, { text: `Task ${i}`, updatedAt: i }))
    expect(refOptions('', src([], cards))).toHaveLength(5)
    expect(refOptions('task', src([], cards))).toHaveLength(8)
    expect(refOptions('nope', src([], cards))).toEqual([])
  })
})

describe('refOf and refTitle', () => {
  it('reads the kind, id and title off an option', () => {
    const [c, k] = refOptions('', src([chat('c', { title: 'My chat' })], [card('k', { text: 'My card' })]))
    expect(refOf(c)).toEqual({ kind: 'chat', id: 'c' })
    expect(refTitle(c)).toBe('My chat')
    expect(refOf(k)).toEqual({ kind: 'card', id: 'k' })
    expect(refTitle(k)).toBe('My card')
  })
})
