import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import { WELCOME_LINES_MAX } from '@zumibot/shared/welcomeBack'
import { buildDigest, lastTurnError, type DigestChat, type DigestInput } from '../../../src/core/welcome/welcomeDigest'

const since = 1_000
const until = 10_000

const chat = (id: string, o: Partial<DigestChat> = {}): DigestChat => ({ id, title: `T ${id}`, who: 'Coder', sidecar: false, ...o })

const input = (o: Partial<DigestInput> = {}): DigestInput => ({
  since,
  until,
  chats: [],
  waiting: [],
  cardsDone: [],
  reports: [],
  routineFailures: [],
  workflowFailures: [],
  cost: { totalUsd: 0, agents: [] },
  ...o
})

describe('buildDigest', () => {
  it('splits chats that turned in the window into shipped and failed, newest first, with the PR as a tag', () => {
    const d = buildDigest(
      input({
        chats: [
          chat('a', { replyAt: 2_000 }),
          chat('b', { replyAt: 5_000, pr: { number: 12, state: 'open' } }),
          chat('c', { replyAt: 4_000, error: 'boom' }),
          chat('old', { replyAt: 500 })
        ]
      })
    )
    expect(d.shipped.lines.map((l) => [l.text, l.tag])).toEqual([
      ['T b', 'PR #12 open'],
      ['T a', undefined]
    ])
    expect(d.failed.lines).toEqual([{ text: 'T c', who: 'Coder', tag: 'boom', at: 4_000, target: { kind: 'chat', chatId: 'c' } }])
  })

  it('leaves out muted chats, workflow and asked chats, and chats that wait (told under waiting instead)', () => {
    const d = buildDigest(
      input({
        chats: [chat('m', { replyAt: 2_000, muted: true }), chat('s', { replyAt: 2_000, sidecar: true }), chat('w', { replyAt: 3_000 })],
        waiting: [
          { chatId: 'w', since: 2_500 },
          { chatId: 'w', since: 2_200 },
          { chatId: 'gone', since: 1 }
        ]
      })
    )
    expect(d.shipped.lines).toEqual([])
    expect(d.waiting.lines).toEqual([{ text: 'T w', who: 'Coder', at: 2_200, target: { kind: 'chat', chatId: 'w' } }])
  })

  it('adds done cards and filed reports in the window to shipped', () => {
    const d = buildDigest(
      input({
        cardsDone: [
          { id: 'k1', text: 'Fix login', at: 3_000, by: 'Coder' },
          { id: 'k2', text: 'By hand', at: 4_000, by: 'user' },
          { id: 'k3', text: 'Before', at: 10 }
        ].map((c) => ({ by: 'user', ...c })),
        reports: [{ id: 'shift1', at: 6_000 }]
      })
    )
    expect(d.shipped.lines.map((l) => [l.text, l.who, l.target])).toEqual([
      ['Night Shift report', undefined, { kind: 'report', shiftId: 'shift1' }],
      ['By hand', undefined, { kind: 'card', todoId: 'k2' }],
      ['Fix login', 'Coder', { kind: 'card', todoId: 'k1' }]
    ])
  })

  it('tells a done card once, not again as its task chat, and leaves out what a Night Shift report speaks for', () => {
    const d = buildDigest(
      input({
        chats: [chat('task', { replyAt: 3_000, pr: { number: 7, state: 'open' } }), chat('shift', { replyAt: 3_000, sidecar: true })],
        cardsDone: [{ id: 'k', text: 'Card', at: 3_500, by: 'Coder', chatId: 'task' }]
      })
    )
    expect(d.shipped.lines.map((l) => l.target)).toEqual([{ kind: 'card', todoId: 'k' }])
  })

  it('tells a failed routine run once, as the routine, even when its chat ended on the error', () => {
    const d = buildDigest(
      input({
        chats: [chat('r', { replyAt: 3_000, error: 'boom' })],
        routineFailures: [{ routineId: 'R', name: 'Daily', chatId: 'r', at: 3_000, error: 'boom' }],
        workflowFailures: [{ workflowId: 'W', name: 'Sync', runId: 'run1', at: 4_000 }]
      })
    )
    expect(d.failed.lines.map((l) => l.target)).toEqual([
      { kind: 'run', workflowId: 'W', runId: 'run1' },
      { kind: 'routine', routineId: 'R', chatId: 'r' }
    ])
  })

  it('keeps at most WELCOME_LINES_MAX lines a section and counts the rest', () => {
    const chats = Array.from({ length: WELCOME_LINES_MAX + 3 }, (_, n) => chat(`c${n}`, { replyAt: 2_000 + n }))
    const d = buildDigest(input({ chats }))
    expect(d.shipped.lines).toHaveLength(WELCOME_LINES_MAX)
    expect(d.shipped.more).toBe(3)
  })

  it('names the top agents by cost, never a fraction of a cent', () => {
    const d = buildDigest(
      input({
        cost: {
          totalUsd: 4,
          agents: [
            { label: 'A', usd: 2 },
            { label: 'B', usd: 1 },
            { label: 'C', usd: 0.5 },
            { label: 'D', usd: 0.4 }
          ]
        }
      })
    )
    expect(d.cost.agents.map((a) => a.label)).toEqual(['A', 'B', 'C'])
    expect(buildDigest(input({ cost: { totalUsd: 0.001, agents: [{ label: 'A', usd: 0.001 }] } })).cost.agents).toEqual([])
  })
})

describe('lastTurnError', () => {
  const at = { id: 'x', ts: 1 }
  it('reads the error a turn ended on, past tools and notices', () => {
    const items = [
      { type: 'assistant', text: 'hi', ...at },
      { type: 'error', text: 'boom', ...at },
      { type: 'notice', kind: 'stopped', ...at }
    ] as unknown as ChatItem[]
    expect(lastTurnError(items)).toBe('boom')
  })
  it('is undefined after a reply, and for a usage-limit stop', () => {
    expect(
      lastTurnError([
        { type: 'error', text: 'boom', ...at },
        { type: 'assistant', text: 'ok', ...at }
      ] as unknown as ChatItem[])
    ).toBe(undefined)
    expect(lastTurnError([{ type: 'error', text: 'limit', limit: { resetsAt: null }, ...at }] as unknown as ChatItem[])).toBe(undefined)
  })
})
