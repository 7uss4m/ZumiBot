import { beforeEach, describe, expect, it } from 'vitest'
import type { TurnCost } from '@zumibot/shared/missionControl'
import { TURN_COST_THROTTLE_MS, turnKey } from '@zumibot/shared/missionControl'
import { TurnCosts } from '../../../src/core/usage/turnCosts'

let clock = 1000
let timers: { fn: () => void; at: number; cleared: boolean }[] = []
let emitted: TurnCost[] = []
let costs: TurnCosts

// Fires every timer that is due and not cleared, as the clock moves forward.
const advance = (ms: number): void => {
  clock += ms
  for (const t of timers) {
    if (!t.cleared && t.at <= clock) {
      t.cleared = true
      t.fn()
    }
  }
}

beforeEach(() => {
  clock = 1000
  timers = []
  emitted = []
  costs = new TurnCosts({
    emit: (c) => emitted.push(c),
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { fn, at: clock + ms, cleared: false }
      timers.push(t)
      return { clear: () => (t.cleared = true) }
    }
  })
})

describe('TurnCosts', () => {
  it('turnKey joins chat and agent with a NUL', () => {
    expect(turnKey('c', 'a')).toBe('c\u0000a')
  })

  it('start emits zero', () => {
    costs.start('c', 'a')
    expect(emitted.at(-1)).toEqual({ chatId: 'c', agent: 'a', usd: 0, startedAt: 1000 })
  })

  it('live grows and throttles', () => {
    costs.start('c', 'a')
    emitted = []
    costs.live('c:1', 'c', 'a', 0.1)
    costs.live('c:1', 'c', 'a', 0.1)
    costs.live('c:1', 'c', 'a', 0.1)
    expect(emitted).toHaveLength(0)
    advance(TURN_COST_THROTTLE_MS)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.usd).toBeCloseTo(0.3)
  })

  it('exact replaces estimate', () => {
    costs.start('c', 'a')
    costs.live('c:1', 'c', 'a', 0.12)
    costs.exact('c:1', 'c', 'a', 0.1)
    expect(costs.list()[0]!.usd).toBeCloseTo(0.1)
  })

  it('sums attempts of one turn', () => {
    costs.start('c', 'a')
    costs.live('c:1', 'c', 'a', 0.05)
    costs.exact('c:1', 'c', 'a', 0.04)
    costs.live('c:2', 'c', 'a', 0.02)
    expect(costs.list()[0]!.usd).toBeCloseTo(0.06)
  })

  it('start resets', () => {
    costs.start('c', 'a')
    costs.live('c:1', 'c', 'a', 0.05)
    costs.exact('c:1', 'c', 'a', 0.04)
    costs.live('c:2', 'c', 'a', 0.02)
    costs.end('c', 'a')
    clock = 2000
    costs.start('c', 'a')
    const [entry] = costs.list()
    expect(entry!.usd).toBe(0)
    expect(entry!.startedAt).toBe(2000)
    expect('endedAt' in entry!).toBe(false)
  })

  it('end emits final at once', () => {
    costs.start('c', 'a')
    emitted = []
    costs.live('c:1', 'c', 'a', 0.2)
    clock += 100
    costs.end('c', 'a')
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.endedAt).toBe(1100)
    expect(emitted[0]!.usd).toBeCloseTo(0.2)
    advance(TURN_COST_THROTTLE_MS * 2)
    expect(emitted).toHaveLength(1)
  })

  it('creates an entry when start was missed', () => {
    costs.live('c:1', 'c', 'a', 0.1)
    expect(costs.list()).toHaveLength(1)
    expect(costs.list()[0]!.startedAt).toBe(1000)
    costs.exact('c:9', 'c', 'b', 0.3)
    expect(costs.list().find((c) => c.agent === 'b')!.usd).toBeCloseTo(0.3)
  })

  it('exact after end updates usd and keeps endedAt', () => {
    costs.start('c', 'a')
    costs.live('c:1', 'c', 'a', 0.1)
    clock = 2000
    costs.end('c', 'a')
    emitted = []
    costs.exact('c:1', 'c', 'a', 0.4)
    advance(TURN_COST_THROTTLE_MS)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({ chatId: 'c', agent: 'a', startedAt: 1000, endedAt: 2000 })
    expect(emitted[0]!.usd).toBeCloseTo(0.4)
    expect(costs.list()[0]).toMatchObject({ endedAt: 2000 })
  })

  it('forget drops every entry of the chat without emitting', () => {
    costs.start('c', 'a')
    costs.start('c', 'b')
    costs.start('d', 'a')
    costs.live('c:1', 'c', 'a', 0.1)
    emitted = []
    costs.forget('c')
    expect(costs.list().map((c) => c.chatId)).toEqual(['d'])
    advance(TURN_COST_THROTTLE_MS * 2)
    expect(emitted).toHaveLength(0)
  })
})
