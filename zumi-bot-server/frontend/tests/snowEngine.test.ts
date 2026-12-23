import { describe, expect, it } from 'vitest'
import {
  PILE_COL,
  PILE_FILL_SECONDS,
  brushOff,
  deposit,
  grow,
  heightAt,
  pileCap,
  snowOn,
  snowValue,
  windAt,
  type WindPhases
} from '../src/snowEngine'

// A repeatable stand-in for Math.random.
function seeded(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

describe('snow preference', () => {
  it('is on until this browser turns it off', () => {
    expect(snowOn(null)).toBe(true)
    expect(snowOn('junk')).toBe(true)
    expect(snowOn('off')).toBe(false)
    expect(snowOn(snowValue(false))).toBe(false)
    expect(snowOn(snowValue(true))).toBe(true)
  })
})

describe('snow piles', () => {
  it('caps a pile at maxH, with a column every PILE_COL px and low ends', () => {
    const cap = pileCap(400, 90, seeded(1))
    expect(cap).toHaveLength(Math.ceil(400 / PILE_COL) + 1)
    expect(Math.max(...cap)).toBeLessThanOrEqual(90)
    expect(Math.max(...cap)).toBeGreaterThan(40)
    expect(cap[0]).toBeLessThan(1)
    expect(cap[cap.length - 1]).toBeLessThan(1)
  })

  it('gives each panel its own random shape', () => {
    expect(pileCap(400, 90, seeded(1))).not.toEqual(pileCap(400, 90, seeded(2)))
  })

  it('never piles past the cap', () => {
    const cap = [0, 10, 10, 10, 0]
    const h = [0, 0, 0, 0, 0]
    deposit(h, cap, 2, 100, 2)
    expect(h).toEqual(cap)
  })

  it('grows over time to about its full height, not before', () => {
    const rand = seeded(3)
    const cap = pileCap(300, 80, rand)
    const h = cap.map(() => 0)
    const full = cap.reduce((a, b) => a + b, 0)
    const fill = () => h.reduce((a, b) => a + b, 0) / full
    for (let t = 0; t < PILE_FILL_SECONDS / 10; t += 0.05) grow(h, cap, 0.05, rand)
    expect(fill()).toBeGreaterThan(0.05)
    expect(fill()).toBeLessThan(0.5)
    for (let t = 0; t < PILE_FILL_SECONDS * 3; t += 0.05) grow(h, cap, 0.05, rand)
    expect(fill()).toBeGreaterThan(0.9)
    h.forEach((v, i) => expect(v).toBeLessThanOrEqual(cap[i]))
  })

  it('brushes snow away under the brush, less toward its edge, and says how much', () => {
    const h = [20, 20, 20, 20, 20, 20, 20, 20, 20]
    const removed = brushOff(h, 4, 3, 0)
    expect(h[4]).toBe(0)
    expect(h[3]).toBeGreaterThan(0)
    expect(h[3]).toBeLessThan(20)
    expect(h[0]).toBe(20)
    expect(h[8]).toBe(20)
    expect(removed[4]).toBe(20)
    expect(removed[0]).toBe(0)
  })

  it('leaves snow under a brush that passes over it', () => {
    const h = [20, 20, 20]
    expect(brushOff(h, 1, 2, 30)).toEqual([0, 0, 0])
    expect(h).toEqual([20, 20, 20])
  })

  it('reads heights between columns', () => {
    expect(heightAt([0, 10], 0.5)).toBe(5)
    expect(heightAt([4, 10], -3)).toBe(4)
    expect(heightAt([4, 10], 9)).toBe(10)
  })
})

describe('wind', () => {
  const p: WindPhases = [0.3, 1.7, 4.2]
  const minute = Array.from({ length: 600 }, (_, i) => windAt(i / 2, p))

  it('blows both ways, slow to medium, never fast', () => {
    expect(Math.min(...minute)).toBeLessThan(-10)
    expect(Math.max(...minute)).toBeGreaterThan(10)
    for (const w of minute) expect(Math.abs(w)).toBeLessThanOrEqual(39)
  })

  it('changes smoothly, without sudden jerks', () => {
    for (let i = 1; i < minute.length; i++) expect(Math.abs(minute[i] - minute[i - 1])).toBeLessThan(3)
  })
})
