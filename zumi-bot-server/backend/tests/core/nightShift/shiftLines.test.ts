import { describe, expect, it } from 'vitest'
import type { ShiftReportEntry } from '@zumibot/shared/inbox'
import type { TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta, GitChanges } from '@zumibot/shared/types'
import { shiftLines, type ShiftLineDeps } from '../../../src/core/nightShift/shiftLines'

const card = (id: string, over: Partial<TodoItem> = {}): TodoItem =>
  ({
    id,
    text: `card ${id}`,
    group: null,
    from: { chatId: null, turn: '', itemId: null, label: '', at: 0 },
    addedBy: 'user',
    done: null,
    removed: null,
    last: { action: 'added', by: 'user', at: 0 },
    rev: 1,
    updatedAt: 1,
    assignee: 'dev',
    ...over
  }) as TodoItem

const sc = (todoId: string, over: Record<string, unknown> = {}) => ({
  todoId,
  startedAt: 1,
  chatIds: [`chat-${todoId}`],
  attempts: false,
  ciSends: 0,
  nudged: false,
  messageIds: [],
  ...over
})

const entry = (cards: ReturnType<typeof sc>[]): ShiftReportEntry =>
  ({
    kind: 'shift',
    id: 's1',
    at: 1,
    title: 'Night Shift',
    headline: 'x',
    summary: {},
    costUsd: 0,
    cards
  }) as unknown as ShiftReportEntry

const diff = (files: [number | null, number | null][], more = 0): GitChanges =>
  ({
    top: '/w',
    branch: 'b',
    head: 'abc',
    more,
    files: files.map(([added, removed], i) => ({ path: `f${i}`, kind: 'modified', staged: false, added, removed }))
  }) as unknown as GitChanges

function deps(items: TodoItem[], o: Partial<ShiftLineDeps> & { chats?: Record<string, Partial<ChatMeta>> } = {}): ShiftLineDeps {
  return {
    items: async () => items,
    chat: async (id) => (o.chats?.[id] ? ({ id, ...o.chats[id] } as ChatMeta) : null),
    isRunning: () => false,
    pending: () => ({}),
    changes: async () => null,
    scrub: (t) => t,
    ...o
  }
}

describe('shiftLines', () => {
  it('one line for each card in review, failed, blocked or attempts, in the report order, read from the live card', async () => {
    const items = [
      card('r', { status: 'review', priority: 'high', task: { agent: 'tester', chatId: 'chat-r', at: 1, review: null } }),
      card('f', { status: 'todo' }),
      card('b', { status: 'blocked' }),
      card('a', { status: 'progress', attempts: { attempts: [], folder: '/w', startedAt: 1 } as never }),
      card('d', { status: 'done', done: { at: 2, by: 'user' } }),
      card('p', { status: 'review' })
    ]
    const lines = await shiftLines(
      entry([sc('r'), sc('f'), sc('b'), sc('a', { attempts: true }), sc('d'), sc('p'), sc('gone')]),
      deps(items, { pending: () => ({ 'chat-p': 1 }) })
    )
    expect(lines.map((l) => [l.todoId, l.outcome])).toEqual([
      ['r', 'review'],
      ['f', 'failed'],
      ['b', 'blocked'],
      ['a', 'attempts']
    ])
    expect(lines[0]).toMatchObject({ title: 'card r', priority: 'high', agent: 'tester' })
    expect(lines[1].agent).toBe('dev')
  })

  it('reads the diff, the PR and its checks from the task chat; never the review summary or a path', async () => {
    const items = [
      card('r', { status: 'review', task: { agent: 'tester', chatId: 'chat-r', at: 1, review: { at: 1, summary: 'SECRET SUMMARY' } } })
    ]
    const lines = await shiftLines(
      entry([sc('r')]),
      deps(items, {
        chats: {
          'chat-r': {
            pr: {
              number: 7,
              url: 'https://github.com/o/r/pull/7',
              state: 'open',
              branch: 'b',
              at: 1,
              checks: { status: 'failing', total: 2, pending: 0, failing: [] }
            }
          }
        },
        changes: async (id) =>
          id === 'chat-r'
            ? diff([
                [30, 2],
                [10, 10],
                [null, null]
              ])
            : null
      })
    )
    expect(lines).toEqual([
      {
        todoId: 'r',
        title: 'card r',
        agent: 'tester',
        changes: '3 files · +40 −12',
        prUrl: 'https://github.com/o/r/pull/7',
        ci: 'failing',
        outcome: 'review'
      }
    ])
    expect(JSON.stringify(lines)).not.toContain('SECRET')
    expect(JSON.stringify(lines)).not.toContain('/w')
  })

  it('uses the board PR when the chat has none, and no changes when nothing is counted or the read fails', async () => {
    const items = [
      card('r', { status: 'review', pr: { number: 3, url: 'https://github.com/o/r/pull/3', state: 'open' } as never }),
      card('f', { status: 'todo' })
    ]
    const lines = await shiftLines(
      entry([sc('r'), sc('f')]),
      deps(items, {
        changes: async (id) => {
          if (id === 'chat-f') throw new Error('git failed')
          return diff([])
        }
      })
    )
    expect(lines[0]).toMatchObject({ prUrl: 'https://github.com/o/r/pull/3', ci: null, changes: null })
    expect(lines[1]).toMatchObject({ changes: null, prUrl: null })
  })

  it('scrubs the title with the vault', async () => {
    const lines = await shiftLines(
      entry([sc('r')]),
      deps([card('r', { status: 'review', text: 'rotate hunter22 now' })], { scrub: (t) => t.split('hunter22').join('[hidden by vault]') })
    )
    expect(lines[0].title).toBe('rotate [hidden by vault] now')
  })

  it('a paused card or one waiting on a usage limit is a line, never review or failed', async () => {
    const items = [
      card('p', { status: 'review', task: { agent: 'dev', chatId: 'chat-p', at: 1, review: null } }),
      card('w', { status: 'new', task: { agent: 'dev', chatId: 'chat-w', at: 1, review: null } })
    ]
    const lines = await shiftLines(
      entry([sc('p'), sc('w')]),
      deps(items, { chats: { 'chat-p': { pause: 'paused' }, 'chat-w': { resume: { at: 9, after: 'm', waits: 1 } } } })
    )
    expect(lines.map((l) => [l.todoId, l.outcome, l.changes])).toEqual([
      ['p', 'paused', null],
      ['w', 'waiting', null]
    ])
  })

  it('a card that is running is not a line yet, and a removed one is skipped without throwing', async () => {
    const items = [card('r', { status: 'progress' }), card('x', { removed: { at: 1, by: 'user' } as never })]
    const lines = await shiftLines(entry([sc('r'), sc('x')]), deps(items, { isRunning: () => true }))
    expect(lines).toEqual([])
  })
})
