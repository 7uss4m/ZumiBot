import { describe, expect, it, vi } from 'vitest'
import type { AutopilotRun } from '@zumibot/shared/autopilot'
import { createAutopilotHandlers } from '../../src/rpc/handlers/autopilotHandlers'

function setup() {
  const autopilot = {
    list: vi.fn(() => []),
    start: vi.fn(async () => ({}) as AutopilotRun),
    answerSpec: vi.fn(async () => ({}) as AutopilotRun),
    answerPlan: vi.fn(async () => ({}) as AutopilotRun),
    control: vi.fn(async () => ({}) as AutopilotRun),
    dismissReport: vi.fn(async () => ({}) as AutopilotRun),
    readSpec: vi.fn(async () => ({ path: 's.md', text: '', problems: [] })),
    saveSpec: vi.fn(async () => ({}) as AutopilotRun)
  }
  return { h: createAutopilotHandlers({ autopilot }), autopilot }
}

describe('autopilot handlers', () => {
  it('pass checked args through', async () => {
    const { h, autopilot } = setup()
    await h['autopilot:start']('c1', '/autopilot x --cap 5')
    await h['autopilot:answerSpec']('r1', { kind: 'changes', feedback: 'more' })
    await h['autopilot:answerSpec']('r1', { kind: 'approve', extra: 1 })
    await h['autopilot:saveSpec']('r1', 'text')
    expect(autopilot.start).toHaveBeenCalledWith('c1', '/autopilot x --cap 5')
    expect(autopilot.answerSpec).toHaveBeenNthCalledWith(1, 'r1', { kind: 'changes', feedback: 'more' })
    expect(autopilot.answerSpec).toHaveBeenNthCalledWith(2, 'r1', { kind: 'approve' })
    expect(autopilot.saveSpec).toHaveBeenCalledWith('r1', 'text')
  })
  it('take a plan answer, leaving the plan to the service', async () => {
    const { h, autopilot } = setup()
    await h['autopilot:answerPlan']('r1', { kind: 'approve', plan: { cards: [] } })
    await h['autopilot:answerPlan']('r1', { kind: 'replan', feedback: '' })
    expect(autopilot.answerPlan).toHaveBeenNthCalledWith(1, 'r1', { kind: 'approve', plan: { cards: [] } })
    expect(autopilot.answerPlan).toHaveBeenNthCalledWith(2, 'r1', { kind: 'replan', feedback: '' })
    expect(() => h['autopilot:answerPlan']('r1', { kind: 'approve' })).toThrow('plan must be an object')
    expect(() => h['autopilot:answerPlan']('r1', { kind: 'merge' })).toThrow(/approve, replan or cancel/)
  })
  it('take a run control, refusing any other action', async () => {
    const { h, autopilot } = setup()
    await h['autopilot:control']('r1', 'pause')
    expect(autopilot.control).toHaveBeenCalledWith('r1', 'pause')
    expect(() => h['autopilot:control']('r1', 'merge')).toThrow(/pause, resume, cancel or start/)
  })
  it('refuse bad args', () => {
    const { h } = setup()
    expect(() => h['autopilot:start'](1, 'x')).toThrow('chatId must be a string')
    expect(() => h['autopilot:answerSpec']('r1', { kind: 'merge' })).toThrow(/approve, changes or cancel/)
    expect(() => h['autopilot:answerSpec']('r1', { kind: 'changes' })).toThrow('feedback must be a string')
    expect(() => h['autopilot:answerSpec']('r1', null)).toThrow('answer must be an object')
    expect(() => h['autopilot:saveSpec']('r1', 5)).toThrow('text must be a string')
  })
})
