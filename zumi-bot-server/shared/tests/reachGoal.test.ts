import { describe, expect, it } from 'vitest'
import { GOAL_EMPTY, GOAL_TRIES, goalError, goalLabel, goalNudge, goalPrompt, goalVerdict, type ChatGoal } from '../src/reachGoal'

const goal = (over: Partial<ChatGoal> = {}): ChatGoal => ({
  id: 'u1',
  text: 'all tests pass',
  tries: 2,
  max: 15,
  status: 'working',
  at: 0,
  ...over
})

describe('goalError', () => {
  it('needs a goal in words', () => {
    expect(goalError('all tests pass')).toBeNull()
    expect(goalError('   ')).toBe(GOAL_EMPTY)
    expect(goalError('x'.repeat(2001))).toMatch(/under 2000/)
  })
})

describe('goalPrompt and goalNudge', () => {
  it('name the goal, the tries and the two closing lines', () => {
    const p = goalPrompt('  all tests pass ')
    expect(p.startsWith('Goal: all tests pass\n')).toBe(true)
    expect(p).toContain(`up to ${GOAL_TRIES} replies`)
    expect(p).toContain('\nGoal reached.\n')
    expect(p).toContain('Goal not reached yet:')
  })
  it('the nudge says which try comes next, and the last', () => {
    expect(goalNudge(goal())).toContain('try 3 of 15.')
    expect(goalNudge(goal({ tries: 14 }))).toContain('try 15 of 15, the last one.')
    expect(goalNudge(goal())).toContain('Keep going toward the goal: all tests pass')
  })
})

describe('goalVerdict', () => {
  it('reads the last line', () => {
    expect(goalVerdict('Ran npm test: 40 passed.\n\nGoal reached.')).toEqual({ reached: true })
    expect(goalVerdict('**Goal reached.**\n')).toEqual({ reached: true })
    expect(goalVerdict('Fixed one.\nGoal not reached yet: 2 tests fail in auth.')).toEqual({ reached: false, left: '2 tests fail in auth' })
  })
  it('anything else is not reached, even "goal reached" said earlier', () => {
    expect(goalVerdict('Goal reached.\nActually one more fails.')).toEqual({ reached: false })
    expect(goalVerdict('')).toEqual({ reached: false })
  })
})

describe('goalLabel', () => {
  it('names each state, the working try as the one in progress', () => {
    expect(goalLabel(goal())).toEqual({ text: 'Working on goal · try 3/15', tone: 'busy' })
    expect(goalLabel(goal({ status: 'reached' }))).toEqual({ text: 'Goal reached', tone: 'ok' })
    expect(goalLabel(goal({ status: 'gaveUp', tries: 15 }))).toEqual({ text: 'Goal not reached after 15 tries', tone: 'bad' })
    expect(goalLabel(goal({ status: 'stopped' }))).toEqual({ text: 'Goal stopped', tone: 'idle' })
  })
})
