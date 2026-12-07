import { describe, expect, it } from 'vitest'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { runOfChat, specCardView, specShownPath } from '../src/state/autopilot'

const run = (over: Partial<AutopilotRun> = {}): AutopilotRun => ({
  id: 'r1',
  chatId: 'c1',
  agent: 'dev',
  cwd: '/repo',
  input: 'x',
  capUsd: 5,
  parallel: 1,
  night: false,
  noQuestions: false,
  stage: 'specReview',
  specPath: '/repo/docs/specs/s.md',
  specGiven: false,
  revisions: 0,
  autoFixes: 0,
  problems: [],
  startedAt: 1,
  updatedAt: 1,
  ...over
})

describe('runOfChat', () => {
  it('is the newest open run of the chat', () => {
    const runs = [
      run({ id: 'a', startedAt: 1 }),
      run({ id: 'b', startedAt: 3, stage: 'cancelled' }),
      run({ id: 'c', startedAt: 2 }),
      run({ id: 'd', chatId: 'c2', startedAt: 9 })
    ]
    expect(runOfChat(runs, 'c1')?.id).toBe('c')
    expect(runOfChat(runs, 'c3')).toBeNull()
  })
})

describe('specShownPath', () => {
  it('is relative to the chat folder when inside it', () => {
    expect(specShownPath(run())).toBe('docs/specs/s.md')
    expect(specShownPath(run({ cwd: '/repo/' }))).toBe('docs/specs/s.md')
    expect(specShownPath(run({ specPath: '/repo2/s.md' }))).toBe('/repo2/s.md')
  })
})

describe('specCardView', () => {
  it('offers every button on a spec that follows the rules', () => {
    expect(specCardView(run())).toMatchObject({ approve: true, edit: true, changes: true, cancel: true, problems: [], note: null })
  })
  it('holds Approve while the spec breaks a rule, and lists why', () => {
    const v = specCardView(run({ problems: [{ kind: 'uncheckedBehavior', item: 'B2' }] }))
    expect(v.approve).toBe(false)
    expect(v.edit).toBe(true)
    expect(v.problems[0]).toMatch(/B2 has no acceptance check/)
  })
  it('offers only Cancel while the writer works', () => {
    const v = specCardView(run({ stage: 'writing' }))
    expect(v).toMatchObject({ approve: false, edit: false, changes: false, cancel: true })
    expect(v.status).toMatch(/writing the spec/)
    expect(specCardView(run({ stage: 'writing', revisions: 1 })).status).toMatch(/revising/)
  })
  it('says planning comes next once approved', () => {
    expect(specCardView(run({ stage: 'planning' }))).toMatchObject({
      approve: false,
      edit: false,
      status: 'Spec approved. Planning comes next.'
    })
  })
})
