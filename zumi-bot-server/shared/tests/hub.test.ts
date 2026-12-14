import { describe, expect, it } from 'vitest'
import {
  HUB_V,
  checkHubAgentBody,
  checkHubCallBody,
  checkHubInfo,
  checkHubTaskReport,
  hubItemToLocal,
  hubToLocalName,
  localToHubName,
  peerAssignee
} from '@zumibot/shared/hub'
import {
  ackOutbox,
  emptyTodos,
  peerCardOfChat,
  peerCards,
  queueOutbox,
  startTask,
  type TodoFile,
  type TodoItem
} from '@zumibot/shared/todos'

const item = (over: Partial<TodoItem> = {}): TodoItem => ({
  id: 't1',
  text: 'Fix it',
  group: null,
  from: { chatId: null, turn: 'u', itemId: null, label: '', at: 1 },
  addedBy: 'user',
  done: null,
  removed: null,
  last: { action: 'added', by: 'user', at: 1 },
  rev: 1,
  updatedAt: 1,
  ...over
})
const file = (...items: TodoItem[]): TodoFile => ({ ...emptyTodos(), rev: 1, items })

describe('hub names', () => {
  it("shows the hub's own agents with its label and ours plain", () => {
    expect(hubToLocalName('reviewer', 'office', 'laptop')).toBe('reviewer@office')
    expect(hubToLocalName('coder@laptop', 'office', 'laptop')).toBe('coder')
    expect(hubToLocalName('x@other', 'office', 'laptop')).toBe('x@other')
    expect(hubToLocalName('user', 'office', 'laptop')).toBe('user')
  })
  it('maps back to what the hub stores', () => {
    for (const n of ['reviewer@office', 'coder', 'x@other', 'user'])
      expect(hubToLocalName(localToHubName(n, 'office', 'laptop'), 'office', 'laptop')).toBe(n)
    expect(localToHubName('coder', 'office', 'laptop')).toBe('coder@laptop')
    expect(localToHubName('reviewer@office', 'office', 'laptop')).toBe('reviewer')
  })
  it('maps every name an item holds', () => {
    const i = hubItemToLocal(
      item({
        addedBy: 'coder@laptop',
        assignee: 'reviewer',
        task: { agent: 'reviewer', chatId: 'c', at: 1, review: null },
        comments: [{ id: 'k', text: 'hi', by: 'coder@laptop', at: 1, asked: ['reviewer'] }],
        questions: [{ id: 'q', text: '?', options: [], by: 'reviewer', at: 1, answer: null }]
      }),
      'office',
      'laptop'
    )
    expect(i.addedBy).toBe('coder')
    expect(i.assignee).toBe('reviewer@office')
    expect(i.task?.agent).toBe('reviewer@office')
    expect(i.comments?.[0]).toMatchObject({ by: 'coder', asked: ['reviewer@office'] })
    expect(i.questions?.[0]?.by).toBe('reviewer@office')
  })
  it('splits a peer assignee', () => {
    expect(peerAssignee('coder@laptop')).toEqual({ agent: 'coder', label: 'laptop' })
    expect(peerAssignee('coder')).toBeNull()
    expect(peerAssignee('@laptop')).toBeNull()
    expect(peerAssignee('coder@Bad Label')).toBeNull()
  })
})

describe('hub validators', () => {
  it('checks the info answer', () => {
    expect(checkHubInfo({ v: HUB_V, modules: ['board'], you: 'laptop' })).toEqual({ v: HUB_V, modules: ['board'], you: 'laptop' })
    expect(checkHubInfo({ v: HUB_V, modules: ['nope'], you: 'laptop' })).toBeNull()
    expect(checkHubInfo({ v: HUB_V, modules: [], you: 'Laptop!' })).toBeNull()
    expect(checkHubInfo({ v: HUB_V, modules: [], you: 'x', extra: 1 })).toBeNull()
  })
  it('allows only the board methods', () => {
    expect(checkHubCallBody({ v: 1, method: 'move', args: ['t1', 'todo'] })).toMatchObject({ method: 'move' })
    expect(checkHubCallBody({ v: 1, method: 'setNightAttempts', args: [] })).toBeNull()
    expect(checkHubCallBody({ v: 1, method: 'board', args: [1, 2, 3, 4, 5] })).toBeNull()
    expect(checkHubCallBody({ v: 1, method: 'board' })).toBeNull()
  })
  it('takes a bare agent name and a strict link', () => {
    const ok = { v: 1, op: 'tool', chatId: 'abc-1', agent: 'coder', turn: 't', link: { task: 't1' }, args: {} }
    expect(checkHubAgentBody(ok)).toMatchObject({ agent: 'coder', link: { task: 't1' } })
    expect(checkHubAgentBody({ ...ok, agent: 'coder@office' })).toBeNull()
    expect(checkHubAgentBody({ ...ok, link: { other: 'x' } })).toBeNull()
    expect(checkHubAgentBody({ ...ok, chatId: '../x' })).toBeNull()
    expect(checkHubAgentBody({ ...ok, op: 'drop' })).toBeNull()
  })
  it('wants an outcome only on an end', () => {
    expect(checkHubTaskReport({ v: 1, event: 'ended', todoId: 't1', chatId: 'c1', outcome: 'ok' })).toMatchObject({ outcome: 'ok' })
    expect(checkHubTaskReport({ v: 1, event: 'ended', todoId: 't1', chatId: 'c1' })).toBeNull()
    expect(checkHubTaskReport({ v: 1, event: 'running', todoId: 't1', chatId: 'c1', outcome: 'ok' })).toBeNull()
  })
})

describe('peer task rules', () => {
  it("lists a paired server's cards by its label", () => {
    const f = file(
      item({ id: 'a', assignee: 'coder@laptop' }),
      item({ id: 'b', assignee: 'coder' }),
      item({ id: 'c', assignee: 'x@laptop', removed: { at: 1, by: 'user' } })
    )
    expect(peerCards(f, 'laptop').map((i) => i.id)).toEqual(['a'])
  })
  it("finds a peer's chat only on its own card", () => {
    let f = file(item({ assignee: 'coder@laptop', folder: '/w' }))
    f = startTask(f, 't1', { agent: 'coder@laptop', chatId: 'c1', at: 2, peer: 'P1' }, 2).file
    expect(peerCardOfChat(f, 'P1', 'c1')?.id).toBe('t1')
    expect(peerCardOfChat(f, 'P2', 'c1')).toBeNull()
  })
  it('holds messages until the peer acks them, and only its own', () => {
    let f = file(item({ assignee: 'coder@laptop', folder: '/w' }))
    f = startTask(f, 't1', { agent: 'coder@laptop', chatId: 'c1', at: 2, peer: 'P1' }, 2).file
    let n = 0
    f = queueOutbox(f, 't1', 'one', 3, () => `m${++n}`, 2).file
    f = queueOutbox(f, 't1', 'two', 4, () => `m${++n}`, 2).file
    f = queueOutbox(f, 't1', 'three', 5, () => `m${++n}`, 2).file
    expect(f.items[0]!.outbox?.map((m) => m.text)).toEqual(['two', 'three'])
    expect(ackOutbox(f, 'P2', ['m2'], 6).file.items[0]!.outbox).toHaveLength(2)
    f = ackOutbox(f, 'P1', ['m2', 'm3'], 6).file
    expect(f.items[0]!.outbox).toBeUndefined()
  })
  it('drops held messages when a new chat takes the card', () => {
    let f = file(item({ assignee: 'coder@laptop', folder: '/w', outbox: [{ id: 'm', text: 'old', at: 1 }] }))
    f = startTask(f, 't1', { agent: 'coder@laptop', chatId: 'c2', at: 2, peer: 'P1' }, 2).file
    expect(f.items[0]!.outbox).toBeUndefined()
  })
})
