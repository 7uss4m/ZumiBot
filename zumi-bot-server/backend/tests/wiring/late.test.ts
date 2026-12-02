import { describe, expect, it } from 'vitest'
import { late } from '../../src/wiring/late'

describe('late', () => {
  it('get throws with the slot name until it is set, peek reads undefined', () => {
    const s = late<number>('runner')
    expect(() => s.get()).toThrow('runner used before it was wired')
    expect(s.peek()).toBeUndefined()
    s.set(3)
    expect(s.get()).toBe(3)
    expect(s.peek()).toBe(3)
  })
})
