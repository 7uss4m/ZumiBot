import { describe, expect, it } from 'vitest'
import type { Routine, RoutineRun } from '@zumibot/shared/routines'
import type { Workflow, WorkflowRunSummary } from '@zumibot/shared/workflows'
import {
  allChatWatches,
  chatWatches,
  dayToEndsAt,
  endsAtToDay,
  endsText,
  nextText,
  rememberedFacts,
  verdictLabel
} from '../src/state/watches'

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'r1',
  name: 'Check the deploy',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'schedule', schedule: { freq: 'hourly', minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } },
  target: { kind: 'chat', chatId: 'c1' },
  prompt: 'check',
  quiet: true,
  nextRunAt: 1000,
  createdAt: 0,
  updatedAt: 0,
  ...over
})
const run = (over: Partial<RoutineRun> = {}): RoutineRun => ({
  id: 'x',
  routineId: 'r1',
  via: 'schedule',
  status: 'done',
  late: false,
  chatId: 'c1',
  messageId: null,
  startedAt: 1,
  ...over
})

describe('watches: chatWatches', () => {
  it('keeps only enabled quiet routines aimed at the chat', () => {
    const rows = chatWatches(
      [
        routine({ id: 'a' }),
        routine({ id: 'other-chat', target: { kind: 'chat', chatId: 'c2' } }),
        routine({ id: 'off', enabled: false }),
        routine({ id: 'loud', quiet: undefined }),
        routine({ id: 'new', target: { kind: 'new-chat', agent: 'A', cwd: '/x' } })
      ],
      {},
      'c1'
    )
    expect(rows.map((r) => r.id)).toEqual(['a'])
  })

  it('lists the soonest next run first, a routine with none last', () => {
    const rows = chatWatches(
      [routine({ id: 'none', nextRunAt: null }), routine({ id: 'late', nextRunAt: 900 }), routine({ id: 'soon', nextRunAt: 100 })],
      {},
      'c1'
    )
    expect(rows.map((r) => r.id)).toEqual(['soon', 'late', 'none'])
  })

  it('takes the last verdict from the newest run that has one', () => {
    const runs = {
      r1: [
        run({ id: 'old', startedAt: 10, verdict: 'changed' }),
        run({ id: 'new', startedAt: 30, verdict: 'same' }),
        run({ id: 'running', startedAt: 40, status: 'running' })
      ]
    }
    const [row] = chatWatches([routine()], runs, 'c1')
    expect(row).toMatchObject({ id: 'r1', name: 'Check the deploy', nextRunAt: 1000, endsAt: null, last: 'same' })
  })

  it('has no last verdict before a check ran, and carries the end date', () => {
    const [row] = chatWatches([routine({ endsAt: 5000 })], {}, 'c1')
    expect(row).toMatchObject({ last: null, endsAt: 5000 })
  })
})

describe('watches: allChatWatches', () => {
  const flow = (over: Partial<Workflow> = {}): Workflow => ({
    id: 'f1',
    name: 'Release then merge',
    enabled: true,
    timeZone: 'Asia/Baghdad',
    trigger: { kind: 'manual' },
    steps: [],
    edges: [],
    watch: { agent: 'ann', chatId: 'c1', createdAt: 0, goalStep: 'g' },
    endsAt: 9000,
    nextRunAt: 500,
    createdAt: 0,
    updatedAt: 0,
    ...over
  })

  it("adds the chat's watch workflows that are on to its quiet routines, soonest first, with the newest run's status", () => {
    const runs = {
      f1: [
        { id: 'a', startedAt: 1, status: 'done' },
        { id: 'b', startedAt: 5, status: 'waiting' }
      ] as WorkflowRunSummary[]
    }
    const rows = allChatWatches(
      [routine({ id: 'r', nextRunAt: 1000 })],
      {},
      {
        workflows: [
          flow(),
          flow({ id: 'off', enabled: false }),
          flow({ id: 'other', watch: { agent: 'ann', chatId: 'c2', createdAt: 0, goalStep: 'g' } }),
          flow({ id: 'plain', watch: undefined })
        ],
        runs
      },
      'c1'
    )
    expect(rows.map((r) => [r.kind, r.id])).toEqual([
      ['workflow', 'f1'],
      ['routine', 'r']
    ])
    expect(rows[0]).toMatchObject({ timeZone: 'Asia/Baghdad', endsAt: 9000, last: null, lastRun: 'waiting' })
    expect(rows[1]).toMatchObject({ lastRun: null })
  })

  it('lists a remembered routine with its remembered field beside explicit ones', () => {
    const remembered = {
      subject: 'Lisbon fares',
      cared: 'c',
      lastState: 's',
      askedAt: 5,
      sourceItemId: 'i',
      seen: [],
      lastNewAt: 5
    }
    const rows = allChatWatches(
      [
        routine({ id: 'explicit', nextRunAt: 200, watch: { agent: 'ann', chatId: 'c1', createdAt: 1 } }),
        routine({ id: 'rem', nextRunAt: 100, watch: { agent: 'ann', chatId: 'c1', createdAt: 77, remembered } })
      ],
      {},
      null,
      'c1'
    )
    expect(rows.map((r) => r.id)).toEqual(['rem', 'explicit'])
    expect(rows[0].remembered).toEqual({ subject: 'Lisbon fares', since: 77 })
    expect(rows[1].remembered).toBeUndefined()
  })

  it('formats a remembered row as since and next check weekday', () => {
    const row = chatWatches(
      [
        routine({
          timeZone: 'UTC',
          nextRunAt: Date.UTC(2026, 2, 10, 12),
          watch: {
            agent: 'a',
            chatId: 'c1',
            createdAt: Date.UTC(2026, 2, 4, 12),
            remembered: { subject: 'x', cared: 'c', lastState: 's', askedAt: 0, sourceItemId: 'i', seen: [], lastNewAt: 0 }
          }
        })
      ],
      {},
      'c1'
    )[0]
    expect(rememberedFacts(row)).toBe('since Mar 4 · next check Tue')
  })

  it('works before the workflows have loaded', () => {
    expect(allChatWatches([routine()], {}, null, 'c1').map((r) => r.id)).toEqual(['r1'])
  })
})

describe('watches: verdictLabel', () => {
  it('names each verdict', () => {
    expect(verdictLabel('same')).toBe('No change')
    expect(verdictLabel('changed')).toBe('Changed')
    expect(verdictLabel('done')).toBe('Goal met')
    expect(verdictLabel('approval')).toBe('Needed approval')
    expect(verdictLabel('unclear')).toBe('Unclear')
  })
})

describe('watches: end date', () => {
  it('turns a picked day into the end of that day in the zone, and back', () => {
    const ms = dayToEndsAt('2026-12-19', 'UTC') as number
    expect(new Date(ms).toISOString()).toBe('2026-12-19T23:59:00.000Z')
    expect(endsAtToDay(ms, 'UTC')).toBe('2026-12-19')
    expect(endsAtToDay(dayToEndsAt('2026-12-19', 'Asia/Tokyo') as number, 'Asia/Tokyo')).toBe('2026-12-19')
  })

  it('reads an empty or broken day as no end', () => {
    expect(dayToEndsAt('', 'UTC')).toBeNull()
    expect(dayToEndsAt('nope', 'UTC')).toBeNull()
    expect(endsAtToDay(null, 'UTC')).toBe('')
  })

  it('words the end and the next check', () => {
    const ms = dayToEndsAt('2026-12-19', 'UTC') as number
    expect(endsText(ms, 'UTC')).toBe('ends Dec 19')
    expect(nextText(null, 0)).toBe('no next check')
    expect(nextText(60_000 * 150, 0)).toBe('next in 2h')
  })
})
