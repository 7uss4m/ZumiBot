import { describe, expect, it } from 'vitest'
import type { RoutineRun } from '@zumibot/shared/routines'
import type { TodoItem } from '@zumibot/shared/todos'
import {
  buildQuietSummary,
  cardQuestionChats,
  quietBody,
  routineErrored,
  type QuietChat,
  type QuietInput
} from '../../src/core/notify/quietSummary'

const W = { start: 1000, end: 9000 }
const ALL = { waiting: true, replied: true, nightShift: true }

const c = (id: string, o: Partial<QuietChat> = {}): QuietChat => ({ id, title: id, routineErrored: false, ...o })
// An unread reply inside the window.
const reply = (id: string, at: number, o: Partial<QuietChat> = {}): QuietChat => c(id, { replyAt: at, seenAt: 500, ...o })

const input = (o: Partial<QuietInput> = {}): QuietInput => ({
  window: W,
  waiting: [],
  chats: [],
  inShift: () => false,
  filedShiftChats: new Set(),
  reports: [],
  toggles: ALL,
  ...o
})

describe('buildQuietSummary', () => {
  it('counts waiting chats, unread replies inside the window and a new report', () => {
    const s = buildQuietSummary(
      input({
        waiting: [
          { chatId: 'w1', since: 2000 },
          { chatId: 'w2', since: 3000 }
        ],
        chats: [c('w1'), c('w2'), reply('r1', 2000), reply('r2', 4000), reply('r3', 5000)],
        reports: [{ id: 's1', at: 6000 }]
      })
    )
    expect(s).toEqual({ waiting: 2, replies: 3, report: 's1', target: { chatId: 'w1' } })
  })

  it('a reply outside the window, or already seen, does not count', () => {
    const s = buildQuietSummary(
      input({
        chats: [
          reply('before', 999),
          reply('atEnd', 9000),
          reply('seen', 4000, { seenAt: 4500 }),
          reply('ok', 1000),
          reply('marked', 400, { mark: { at: 600, from: 1 } })
        ]
      })
    )
    expect(s?.replies).toBe(1)
    expect(s?.target).toEqual({ chatId: 'ok' })
  })

  it('excludes chats muted or removed since', () => {
    const s = buildQuietSummary(
      input({
        waiting: [
          { chatId: 'gone', since: 2000 },
          { chatId: 'm1', since: 2000 }
        ],
        chats: [c('m1', { muted: true }), reply('m2', 3000, { muted: true })]
      })
    )
    expect(s).toBeNull()
  })

  it('shift chats are excluded from both counts', () => {
    const s = buildQuietSummary(
      input({
        waiting: [{ chatId: 'a', since: 2000 }],
        chats: [c('a'), reply('b', 3000), reply('c', 3000)],
        inShift: (id) => id !== 'c'
      })
    )
    expect(s).toEqual({ waiting: 0, replies: 1, report: null, target: { chatId: 'c' } })
  })

  it('chats of a shift whose report was filed inside the window count in neither', () => {
    const s = buildQuietSummary(
      input({
        waiting: [{ chatId: 'a', since: 2000 }],
        chats: [c('a'), reply('b', 3000), reply('c', 3000)],
        filedShiftChats: new Set(['a', 'b']),
        reports: [{ id: 's1', at: 6000 }]
      })
    )
    expect(s).toEqual({ waiting: 0, replies: 1, report: 's1', target: { report: 's1' } })
  })

  it('workflow, asked and routine-errored replies are excluded', () => {
    const s = buildQuietSummary(
      input({
        chats: [
          reply('wf', 3000, { workflow: { workflowId: 'w', runId: 'r' } }),
          reply('ask', 3000, { asked: { chatId: 'x' } }),
          reply('rt', 3000, { routineErrored: true }),
          reply('plain', 3000)
        ]
      })
    )
    expect(s?.replies).toBe(1)
  })

  it('a waiting chat is not counted again as a reply', () => {
    const s = buildQuietSummary(input({ waiting: [{ chatId: 'a', since: 2000 }], chats: [reply('a', 3000)] }))
    expect(s).toEqual({ waiting: 1, replies: 0, report: null, target: { chatId: 'a' } })
  })

  it('a chat listed twice as waiting counts once, from its oldest', () => {
    const s = buildQuietSummary(
      input({
        waiting: [
          { chatId: 'a', since: 5000 },
          { chatId: 'b', since: 3000 },
          { chatId: 'a', since: 2000 }
        ],
        chats: [c('a'), c('b')]
      })
    )
    expect(s).toEqual({ waiting: 2, replies: 0, report: null, target: { chatId: 'a' } })
  })

  it('a toggle off zeroes its count', () => {
    const i = input({
      waiting: [{ chatId: 'w', since: 2000 }],
      chats: [c('w'), reply('r', 3000)],
      reports: [{ id: 's1', at: 4000 }]
    })
    expect(buildQuietSummary({ ...i, toggles: { ...ALL, waiting: false } })).toEqual({
      waiting: 0,
      replies: 1,
      report: 's1',
      target: { report: 's1' }
    })
    expect(buildQuietSummary({ ...i, toggles: { ...ALL, replied: false } })?.replies).toBe(0)
    expect(buildQuietSummary({ ...i, toggles: { ...ALL, nightShift: false } })?.report).toBeNull()
    expect(buildQuietSummary({ ...i, toggles: { waiting: false, replied: false, nightShift: false } })).toBeNull()
  })

  it('a report filed outside the window is not counted; the newest one inside is', () => {
    const s = buildQuietSummary(
      input({
        reports: [
          { id: 'old', at: 500 },
          { id: 'a', at: 2000 },
          { id: 'b', at: 3000 },
          { id: 'late', at: 9000 }
        ]
      })
    )
    expect(s).toEqual({ waiting: 0, replies: 0, report: 'b', target: { report: 'b' } })
  })

  it('all zero gives null', () => {
    expect(buildQuietSummary(input())).toBeNull()
  })

  describe('target order', () => {
    it('the oldest waiting chat first', () => {
      const s = buildQuietSummary(
        input({
          waiting: [
            { chatId: 'new', since: 4000 },
            { chatId: 'old', since: 1500 }
          ],
          chats: [c('new'), c('old'), reply('r', 3000)],
          reports: [{ id: 's1', at: 4000 }]
        })
      )
      expect(s?.target).toEqual({ chatId: 'old' })
    })

    it('else the report', () => {
      const s = buildQuietSummary(input({ chats: [reply('r', 3000)], reports: [{ id: 's1', at: 4000 }] }))
      expect(s?.target).toEqual({ report: 's1' })
    })

    it('else the newest reply chat', () => {
      const s = buildQuietSummary(input({ chats: [reply('a', 3000), reply('b', 7000), reply('c', 5000)] }))
      expect(s?.target).toEqual({ chatId: 'b' })
    })
  })
})

describe('quietBody', () => {
  it('plural parts, the report line last', () => {
    expect(quietBody({ waiting: 2, replies: 3, report: 's1', target: null })).toBe('2 waiting · 3 replies · Night Shift report ready')
  })

  it('singular forms', () => {
    expect(quietBody({ waiting: 1, replies: 1, report: null, target: null })).toBe('1 waiting · 1 reply')
  })

  it('zero parts are left out', () => {
    expect(quietBody({ waiting: 0, replies: 2, report: null, target: null })).toBe('2 replies')
    expect(quietBody({ waiting: 0, replies: 0, report: 's1', target: null })).toBe('Night Shift report ready')
    expect(quietBody({ waiting: 3, replies: 0, report: 's1', target: null })).toBe('3 waiting · Night Shift report ready')
  })
})

describe('cardQuestionChats', () => {
  const q = (at: number, answered = false) => ({
    id: `q${at}`,
    text: 't',
    options: [],
    by: 'a',
    at,
    answer: answered ? { text: 'x', at } : null
  })
  const item = (o: Partial<TodoItem>): TodoItem => ({ id: 'i', text: 't', removed: null, done: null, ...o }) as TodoItem
  it('task chats whose card has unanswered questions, from the oldest one', () => {
    expect(
      cardQuestionChats([
        item({ task: { chatId: 'c1' } as TodoItem['task'], questions: [q(300), q(200), q(100, true)] }),
        item({ task: { chatId: 'c2' } as TodoItem['task'], questions: [q(100, true)] }),
        item({ task: { chatId: 'c3' } as TodoItem['task'], questions: [q(50)], removed: { at: 1, by: 'user' } as TodoItem['removed'] }),
        item({ task: { chatId: 'c4' } as TodoItem['task'], questions: [q(50)], done: { at: 1, by: 'user' } as TodoItem['done'] }),
        item({ questions: [q(50)] })
      ])
    ).toEqual([{ chatId: 'c1', since: 200 }])
  })
})

describe('routineErrored', () => {
  const run = (o: Partial<RoutineRun>): RoutineRun =>
    ({
      id: 'r',
      routineId: 'x',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c1',
      messageId: null,
      startedAt: 1,
      ...o
    }) as RoutineRun
  it("a chat whose routine's latest run failed, until a later reply", () => {
    const errored = routineErrored({
      a: [run({ chatId: 'c1', status: 'done', startedAt: 1 }), run({ chatId: 'c1', status: 'failed', startedAt: 2, endedAt: 50 })],
      b: [run({ chatId: 'c2', status: 'failed', startedAt: 1, endedAt: 10 }), run({ chatId: 'c2', status: 'done', startedAt: 5 })],
      c: [run({ chatId: 'c3', status: 'failed', startedAt: 1, endedAt: 10 })],
      d: [run({ chatId: null, status: 'failed', startedAt: 1 })]
    })
    expect(errored({ id: 'c1', replyAt: 50 })).toBe(true)
    expect(errored({ id: 'c2', replyAt: 50 })).toBe(false) // a later run went fine
    expect(errored({ id: 'c3', replyAt: 20 })).toBe(false) // the user's own turn replied after the failure
    expect(errored({ id: 'c3' })).toBe(true)
    expect(errored({ id: 'nope', replyAt: 1 })).toBe(false)
  })
})
