import { describe, expect, it } from 'vitest'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { runOfChat } from '../src/state/autopilot'
import { costLines, runHeadline, runRows, showsRun } from '../src/state/autopilotRun'

const run = (over: Partial<AutopilotRun> = {}): AutopilotRun =>
  ({
    id: 'r',
    chatId: 'c',
    stage: 'running',
    startedAt: 1,
    plan: {
      cards: [
        { key: 'a', title: 'API' },
        { key: 'b', title: 'UI' },
        { key: 'c', title: 'Docs' },
        { key: 'd', title: 'More' }
      ],
      tools: []
    },
    cards: [
      { key: 'a', todoId: 't1', status: 'done', chatId: 'x1', pr: { number: 7, url: 'https://pr/7' } },
      { key: 'b', todoId: 't2', status: 'running', phase: 'fixing', chatId: 'x2' },
      { key: 'c', todoId: 't3', status: 'blocked', chatId: 'x3', reason: 'Check failed.', question: 'Allow Bash: curl?' },
      { key: 'd', todoId: 't4', status: 'skipped', waitingOn: ['c'] }
    ],
    ...over
  }) as AutopilotRun

describe('run card', () => {
  it('shows each card in words, with its PR, chat and reason', () => {
    expect(runRows(run()).map((r) => [r.title, r.status, r.tone, r.detail, r.pr?.number ?? null, r.chatId])).toEqual([
      ['API', 'PR opened', 'ok', null, 7, 'x1'],
      ['UI', 'Fixing review findings', 'busy', null, null, 'x2'],
      ['Docs', 'Blocked', 'bad', 'Check failed. Allow Bash: curl?', null, 'x3'],
      ['More', 'Skipped', 'muted', 'Waits on Docs.', null, null]
    ])
    expect(runHeadline(run())).toBe('1 of 4 cards done, 1 blocked.')
  })
  it('sums the report up and lists every cost', () => {
    const report = {
      prs: [{ key: 'a', title: 'API', url: 'u' }],
      blocked: [{ key: 'c', title: 'Docs', reason: 'x' }],
      skipped: [{ key: 'd', title: 'More', waitingOn: ['c'] }],
      undelivered: [],
      costs: { spec: 0.25, plan: 0.5, cards: [{ key: 'a', usd: 2 }], total: 2.75 },
      chats: []
    }
    const r = run({ stage: 'reported', report })
    expect(runHeadline(r)).toBe('Finished: 1 PR opened, 1 blocked, 1 skipped. Total $2.75.')
    expect(costLines(r)).toEqual([
      { label: 'Spec', usd: '$0.25' },
      { label: 'Plan', usd: '$0.50' },
      { label: 'API', usd: '$2.00' },
      { label: 'Total', usd: '$2.75' }
    ])
  })
  it('keeps a report over the composer until dismissed', () => {
    expect(runOfChat([run({ stage: 'reported' })], 'c')?.id).toBe('r')
    expect(runOfChat([run({ stage: 'reported', dismissedAt: 5 })], 'c')).toBeNull()
    expect(showsRun({ stage: 'reported' })).toBe(true)
    expect(showsRun({ stage: 'planReview' })).toBe(false)
  })
})

describe('run controls', () => {
  it('offers Pause on an open run, Resume on a paused one, nothing on a closed one', async () => {
    const { pauseControl } = await import('../src/state/autopilot')
    expect(pauseControl(run())).toMatchObject({ action: 'pause' })
    expect(pauseControl(run({ pausedAt: 5 }))).toMatchObject({ action: 'resume', note: expect.stringMatching(/Paused/) })
    expect(pauseControl(run({ stage: 'reported' }))).toBeNull()
  })
  it('says when the run stopped at its cap', () => {
    const report = {
      prs: [],
      blocked: [],
      skipped: [],
      undelivered: [],
      costs: { spec: 1, plan: 1, cards: [], total: 2 },
      chats: [],
      capHit: { spentUsd: 15.2, limitUsd: 15 }
    }
    expect(runHeadline(run({ stage: 'reported', report }))).toMatch(/Stopped at its spend cap \(\$15\.20 of \$15\.00\)\./)
  })
})
