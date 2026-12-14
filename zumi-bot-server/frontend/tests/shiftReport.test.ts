import { describe, expect, it } from 'vitest'
import type { ShiftReportCard, ShiftReportEntry } from '@zumibot/shared/inbox'
import type { TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPr, GitChanges } from '@zumibot/shared/types'
import { reportRows } from '../src/state/shiftReport'

const card = (todoId: string, over: Partial<ShiftReportCard> = {}): ShiftReportCard => ({
  todoId,
  startedAt: 0,
  chatIds: ['c1'],
  attempts: false,
  ciSends: 0,
  nudged: false,
  messageIds: [],
  ...over
})
const entry = (cards: ShiftReportCard[]): ShiftReportEntry => ({
  kind: 'shift',
  id: 's1',
  at: 1,
  title: 'Night Shift · Sat 28 Nov',
  headline: 'x',
  summary: {
    review: 0,
    done: 0,
    blocked: 0,
    approval: 0,
    failed: 0,
    running: 0,
    attempts: 0,
    skipped: 0,
    notStarted: 0,
    paused: 0,
    waiting: 0
  },
  costUsd: 0,
  cards
})
const item = (over: Partial<TodoItem> = {}): TodoItem =>
  ({
    id: 'a',
    text: 'Fix the login',
    done: null,
    removed: null,
    assignee: 'zed',
    priority: 'high',
    task: { agent: 'zed', chatId: 'c1', at: 0, review: null },
    ...over
  }) as TodoItem
const maps = (i?: TodoItem, chat: Partial<ChatMeta> = {}) => ({
  items: new Map(i ? [[i.id, i]] : []),
  chats: new Map([['c1', { id: 'c1', inFlight: false, ...chat } as ChatMeta]])
})
const rows = (c: ShiftReportCard, i?: TodoItem, chat: Partial<ChatMeta> = {}, approvals: Record<string, number> = {}) => {
  const m = maps(i, chat)
  return reportRows(entry([c]), m.items, m.chats, approvals)
}
const review = item({ status: 'review', task: { agent: 'zed', chatId: 'c1', at: 0, review: { at: 1, summary: 's' } } })

describe('reportRows', () => {
  it("reads a hub report's outcome from the hub and opens none of its chats", () => {
    const m = maps(review, { inFlight: true })
    const failed = item({ id: 'b', status: 'new' })
    const items = new Map([...m.items, ['b', failed]])
    const e = { ...entry([card('a', { outcome: 'review' }), card('b', { outcome: 'failed' })]), hub: 'office' }
    const [a, b] = reportRows(e, items, m.chats, {})
    expect(a).toMatchObject({ outcome: 'review', chatId: null, actions: ['approve', 'retry', 'reply'] })
    expect(b).toMatchObject({ outcome: 'failed', chatId: null, actions: ['retry'] })
  })

  it('gives approve/retry/reply for an In review card', () => {
    const [r] = rows(card('a'), review)
    expect(r).toMatchObject({ todoId: 'a', title: 'Fix the login', priority: 'high', agent: 'zed', outcome: 'review' })
    expect(r.actions).toEqual(['approve', 'retry', 'reply'])
  })

  it('a paused In review card is Paused: no Approve, no Retry, only Open', () => {
    const [r] = rows(card('a'), review, { pause: 'paused' })
    expect(r.outcome).toBe('paused')
    expect(r.actions).toEqual(['open'])
  })

  it('a card whose chat waits on a usage limit is Waiting: no Retry, only Open', () => {
    const [r] = rows(card('a'), item({ status: 'new' }), { resume: { at: 9, after: 'm', waits: 1 } })
    expect(r.outcome).toBe('waiting')
    expect(r.actions).toEqual(['open'])
  })

  it("only the card's current chat decides: an older chat's pause is not the card's", () => {
    const m = maps(review, {})
    m.chats.set('old', { id: 'old', pause: 'paused' } as ChatMeta)
    const [r] = reportRows(entry([card('a', { chatIds: ['old', 'c1'] })]), m.items, m.chats, {})
    expect(r.outcome).toBe('review')
  })

  it('gives answer for a blocked one', () => {
    const q = { id: 'q', text: '?', options: [], by: 'zed', at: 1, answer: null }
    const [r] = rows(card('a'), item({ status: 'blocked', questions: [q] }))
    expect(r.outcome).toBe('blocked')
    expect(r.actions).toEqual(['answer'])
  })

  it('gives retry and open for a failed one', () => {
    const [r] = rows(card('a'), item({ status: 'new' }))
    expect(r.outcome).toBe('failed')
    expect(r.actions).toEqual(['retry', 'open'])
  })

  it('gives compare for an attempts card', () => {
    const attempts = { id: 'x', at: 0, base: null, folder: '/w', prompt: 'p', attempts: [{}, {}, {}] }
    const [r] = rows(card('a', { attempts: true, chatIds: ['c1', 'c2'] }), item({ status: 'new', attempts } as Partial<TodoItem>))
    expect(r.outcome).toBe('attempts')
    expect(r.actions).toEqual(['compare'])
    expect(r.attemptCount).toBe(3)
  })

  it('reads a removed card as Card removed with no actions', () => {
    const tomb = item({ removed: { at: 1, by: 'user' } as never })
    for (const [c, i] of [
      [card('a', { pr: { state: 'opened' }, removed: true }), undefined],
      [card('a'), tomb]
    ] as const) {
      const [r] = rows(c, i)
      expect(r).toMatchObject({ title: 'Card removed', outcome: 'gone', actions: [], pr: null, agent: null })
    }
  })

  it('does not call a card removed unless the server said so', () => {
    const [r] = rows(card('a', { title: 'Fix the login' }), undefined)
    expect(r).toMatchObject({ title: 'Fix the login', outcome: 'unknown', actions: [] })
    expect(rows(card('a'), undefined)[0].title).not.toBe('Card removed')
  })

  it('shows a done card the board no longer holds from the entry, with its title', () => {
    const [r] = rows(card('a', { title: 'Fix the login', done: true }), undefined)
    expect(r).toMatchObject({ title: 'Fix the login', outcome: 'done', actions: [], changes: null })
  })

  it('reads from the entry alone while the board is not loaded, with no live actions', () => {
    const m = maps(review)
    const c = [card('a', { title: 'Fix the login' }), card('b', { title: 'Old', done: true }), card('c', { removed: true })]
    const out = reportRows(entry(c), null, m.chats, {})
    expect(out.map((r) => [r.title, r.outcome, r.actions])).toEqual([
      ['Fix the login', 'unknown', []],
      ['Old', 'done', []],
      ['Card removed', 'gone', []]
    ])
  })

  it('shows an approved card as done with no actions', () => {
    const [r] = rows(card('a'), item({ status: 'done', done: { at: 2, by: 'user' } as never }))
    expect(r.outcome).toBe('done')
    expect(r.actions).toEqual([])
  })

  it('carries a refused PR line', () => {
    const [r] = rows(card('a', { pr: { state: 'refused', line: 'gh: not logged in' } }), review)
    expect(r.prLine).toBe('gh: not logged in')
    expect(r.pr).toBeNull()
  })

  it('reads the PR and its checks from the chat, else the card copy', () => {
    const pr: ChatPr = {
      number: 7,
      url: 'https://x/7',
      state: 'open',
      branch: 'b',
      at: 0,
      checks: { status: 'failing', total: 2, pending: 0, failing: [{ name: 'ci' }] }
    }
    const [a] = rows(card('a'), review, { pr })
    expect(a.pr).toEqual({ number: 7, url: 'https://x/7', state: 'open' })
    expect(a.ci).toBe('failing')
    const copy = { ...review, pr: { number: 9, url: 'https://x/9', state: 'merged' as const, chatId: 'c1' } }
    const [b] = rows(card('a'), copy)
    expect(b.pr).toEqual({ number: 9, url: 'https://x/9', state: 'merged' })
    expect(b.ci).toBeNull()
  })

  it('uses live state: a running chat or a waiting approval is not In review', () => {
    expect(rows(card('a'), review, { inFlight: true })[0].outcome).toBe('running')
    const [r] = rows(card('a'), review, {}, { c1: 1 })
    expect(r.outcome).toBe('approval')
    expect(r.actions).toEqual(['open'])
  })

  it('labels the diff from the diffs it is given, null without them', () => {
    const m = maps(review)
    const diff: GitChanges = { files: [{ path: 'a', kind: 'modified', added: 4, removed: 1 }], more: 0 } as GitChanges
    expect(reportRows(entry([card('a')]), m.items, m.chats, {})[0].changes).toBeNull()
    expect(reportRows(entry([card('a')]), m.items, m.chats, {}, new Map([['c1', diff]]))[0].changes).toBe('1 file · +4 −1')
    expect(reportRows(entry([card('a')]), m.items, m.chats, {}, new Map())[0].changes).toBe('…')
  })

  it('names why a card could not start', () => {
    const [r] = rows(card('a', { skipped: 'Night Shift skips this: assign an agent' }), item({ status: 'new' }))
    expect(r.outcome).toBe('skipped')
    expect(r.note).toBe('Night Shift skips this: assign an agent')
    expect(r.actions).toEqual([])
  })
})
