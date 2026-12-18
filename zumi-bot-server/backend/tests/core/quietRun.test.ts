import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { Routine, RoutineRun } from '@zumibot/shared/routines'
import type { ProbeEnd } from '../../src/core/btw/sideQuestions'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { failStreakOf, lastFinding, quietOutcome, switchOffForChat } from '../../src/core/routines/quietRun'

const end = (o: Partial<ProbeEnd> = {}): ProbeEnd => ({ ok: true, answer: '', error: null, needsApproval: false, costUsd: 0, ...o })

describe('quietOutcome', () => {
  it('does not retry a tool-blocked probe as a visible model turn', () => {
    expect(quietOutcome(end({ ok: false, needsApproval: true, toolsUnavailable: true }), 0)).toMatchObject({
      status: 'failed',
      verdict: 'approval',
      turn: 'none'
    })
  })

  it('same: done, no turn, the summary kept', () => {
    expect(quietOutcome(end({ answer: 'Nothing new on the PR.\nWATCH: same' }), 0)).toEqual({
      status: 'done',
      verdict: 'same',
      summary: 'Nothing new on the PR.',
      turn: 'none',
      switchOff: false
    })
  })

  it('changed: a changed turn', () => {
    expect(quietOutcome(end({ answer: 'CI went red.\nWATCH: changed' }), 0)).toMatchObject({
      status: 'done',
      verdict: 'changed',
      summary: 'CI went red.',
      turn: 'changed',
      switchOff: false
    })
  })

  it('done: a done turn and the watch is switched off', () => {
    expect(quietOutcome(end({ answer: 'Merged.\nWATCH: done' }), 0)).toMatchObject({
      verdict: 'done',
      turn: 'done',
      switchOff: true
    })
  })

  it('needsApproval wins over everything: an approval turn, no summary', () => {
    expect(quietOutcome(end({ ok: false, needsApproval: true, answer: 'x\nWATCH: same' }), 5)).toEqual({
      status: 'done',
      verdict: 'approval',
      turn: 'approval',
      switchOff: false
    })
  })

  it('a usage limit skips the run, whatever the streak', () => {
    expect(quietOutcome(end({ ok: false, limited: true, error: 'You hit your limit' }), 3)).toMatchObject({
      status: 'skipped',
      turn: 'none',
      switchOff: false
    })
  })

  it('unclear: failed, silent for the first, a failing turn from the second in a row', () => {
    const first = quietOutcome(end({ answer: 'I looked.' }), 0)
    expect(first).toMatchObject({ status: 'failed', verdict: 'unclear', turn: 'none', switchOff: false })
    expect(first.error).toBeTruthy()
    expect(quietOutcome(end({ answer: 'I looked.' }), 1)).toMatchObject({ status: 'failed', verdict: 'unclear', turn: 'failing' })
  })

  it('a failed probe keeps its error, and tells the agent from the second failure in a row', () => {
    expect(quietOutcome(end({ ok: false, error: 'boom' }), 0)).toMatchObject({ status: 'failed', error: 'boom', turn: 'none' })
    expect(quietOutcome(end({ ok: false, error: 'boom' }), 1)).toMatchObject({ status: 'failed', error: 'boom', turn: 'failing' })
    expect(quietOutcome(end({ ok: false, error: null }), 0).error).toBeTruthy()
  })

  describe('remembered mode', () => {
    it('needsApproval becomes unclear with no turn and switches off at 3 in a row', () => {
      expect(quietOutcome(end({ ok: false, needsApproval: true, error: 'Needs approval' }), 0, true)).toMatchObject({
        status: 'failed',
        verdict: 'unclear',
        turn: 'none',
        switchOff: false
      })
      expect(quietOutcome(end({ ok: false, needsApproval: true, error: 'Needs approval' }), 2, true)).toMatchObject({
        status: 'failed',
        verdict: 'unclear',
        turn: 'none',
        switchOff: true
      })
    })

    it('unclear never posts a failing turn and switches off at the third in a row', () => {
      expect(quietOutcome(end({ answer: 'No verdict' }), 0, true)).toMatchObject({
        status: 'failed',
        verdict: 'unclear',
        turn: 'none',
        switchOff: false
      })
      expect(quietOutcome(end({ answer: 'No verdict' }), 1, true)).toMatchObject({
        status: 'failed',
        verdict: 'unclear',
        turn: 'none',
        switchOff: false
      })
      expect(quietOutcome(end({ answer: 'No verdict' }), 2, true)).toMatchObject({
        status: 'failed',
        verdict: 'unclear',
        turn: 'none',
        switchOff: true
      })
    })

    it('changed and done return turn none and strip SEEN lines from summary', () => {
      expect(quietOutcome(end({ answer: 'Release announced.\nSEEN: https://example.com/a | Post\nWATCH: changed' }), 0, true)).toEqual({
        status: 'done',
        verdict: 'changed',
        summary: 'Release announced.',
        turn: 'none',
        switchOff: false
      })
      expect(quietOutcome(end({ answer: 'Story closed.\nSEEN: https://example.com/b | Final\nWATCH: done' }), 0, true)).toEqual({
        status: 'done',
        verdict: 'done',
        summary: 'Story closed.',
        turn: 'none',
        switchOff: true
      })
    })
  })
})

const run = (id: string, o: Partial<RoutineRun> = {}): RoutineRun => ({
  id,
  routineId: 'r1',
  via: 'schedule',
  status: 'done',
  late: false,
  chatId: null,
  messageId: null,
  startedAt: 1,
  ...o
})

describe('failStreakOf', () => {
  it('counts the latest unclear runs, skipping the run itself', () => {
    const runs = [
      run('cur', { status: 'running' }),
      run('b', { status: 'failed', verdict: 'unclear' }),
      run('a', { status: 'failed', verdict: 'unclear' }),
      run('z', { status: 'done', verdict: 'same' }),
      run('y', { status: 'failed', verdict: 'unclear' })
    ]
    expect(failStreakOf(runs, 'cur')).toBe(2)
  })

  it('resets only on a successful verdict: same, changed, done and approval all end the streak', () => {
    for (const verdict of ['same', 'changed', 'done', 'approval'] as const) {
      expect(failStreakOf([run('a', { status: 'done', verdict }), run('b', { status: 'failed', verdict: 'unclear' })], 'x')).toBe(0)
    }
    // A visible turn that failed after a finding is still a finding, not a failed check.
    expect(
      failStreakOf([run('a', { status: 'failed', verdict: 'changed' }), run('b', { status: 'failed', verdict: 'unclear' })], 'x')
    ).toBe(0)
  })

  it('a run that posted the failing turn is part of the streak, so the next failure is not the second again', () => {
    const runs = [
      run('c', { status: 'done', verdict: 'unclear', messageId: 'm1' }), // the failing turn's run
      run('b', { status: 'failed', verdict: 'unclear' })
    ]
    expect(failStreakOf(runs, 'x')).toBe(2)
  })

  it('skips runs that were not checks: a usage limit, a cap, a run with no verdict', () => {
    const runs = [
      run('d', { status: 'skipped', verdict: 'unclear' }),
      run('c', { status: 'skipped' }),
      run('b', { status: 'failed' }),
      run('a', { status: 'failed', verdict: 'unclear' })
    ]
    expect(failStreakOf(runs, 'x')).toBe(1)
  })
})

describe('quietOutcome failing turn once per streak', () => {
  it('posts the failing turn at the second failure only, not at the third or later', () => {
    const bad = end({ ok: false, error: 'boom' })
    expect(quietOutcome(bad, 0).turn).toBe('none')
    expect(quietOutcome(bad, 1).turn).toBe('failing')
    expect(quietOutcome(bad, 2).turn).toBe('none')
    expect(quietOutcome(bad, 9).turn).toBe('none')
  })
})

describe('lastFinding', () => {
  it('is the newest run with a summary, its date in the routine time zone', () => {
    const runs = [
      run('c', { status: 'failed' }),
      run('b', { summary: 'two PRs open', startedAt: Date.parse('2026-10-27T23:30:00Z') }),
      run('a', { summary: 'one PR open', startedAt: Date.parse('2026-10-20T10:00:00Z') })
    ]
    expect(lastFinding(runs, 'Asia/Baghdad')).toEqual({ at: 'Oct 28', summary: 'two PRs open' })
    expect(lastFinding([run('a')], 'UTC')).toBeNull()
  })
})

describe('switchOffForChat', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-quiet-run-'))
  })
  afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

  const routine = (id: string, target: Routine['target']): Routine => ({
    id,
    name: id,
    enabled: true,
    timeZone: 'UTC',
    trigger: { kind: 'manual' },
    target,
    prompt: 'p',
    nextRunAt: 123,
    createdAt: 1,
    updatedAt: 1
  })

  it('turns off only the routines targeting that chat and counts them', async () => {
    const store = new RoutineStore(dir)
    await store.put(routine('a', { kind: 'chat', chatId: 'c1' }))
    await store.put(routine('b', { kind: 'chat', chatId: 'c1' }))
    await store.put(routine('c', { kind: 'chat', chatId: 'c2' }))
    await store.put(routine('d', { kind: 'new-chat', agent: 'alpha', cwd: '/w' }))
    expect(await switchOffForChat(store, 'c1')).toBe(2)
    const rows = Object.fromEntries((await store.list()).map((r) => [r.id, r]))
    expect(rows.a).toMatchObject({ enabled: false, nextRunAt: null })
    expect(rows.b).toMatchObject({ enabled: false, nextRunAt: null })
    expect(rows.c).toMatchObject({ enabled: true, nextRunAt: 123 })
    expect(rows.d).toMatchObject({ enabled: true, nextRunAt: 123 })
    expect(await switchOffForChat(store, 'none')).toBe(0)
  })
})
