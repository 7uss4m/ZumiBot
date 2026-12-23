import { describe, expect, it } from 'vitest'
import {
  PILE_COL,
  PILE_FILL_SECONDS,
  brushOff,
  cornerDrop,
  deposit,
  grow,
  heightAt,
  pileCap,
  pileHang,
  pileOf,
  pileShapes,
  snowOn,
  snowValue,
  windAt,
  type Piles,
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

describe('pile shapes', () => {
  const corners = { left: 24, right: 24 }
  const hang = pileHang(seeded(5))
  const full = (n: number, v: number) => Array.from({ length: n }, (_, i) => (i === 0 || i === n - 1 ? 0 : v))

  it('follows the rounded corners of the panel, and is flat between them', () => {
    expect(cornerDrop(200, 400, corners)).toBe(0)
    expect(cornerDrop(24, 400, corners)).toBe(0)
    expect(cornerDrop(4, 400, corners)).toBeCloseTo(24 - Math.sqrt(24 * 24 - 20 * 20))
    expect(cornerDrop(396, 400, corners)).toBeCloseTo(cornerDrop(4, 400, corners))
    expect(cornerDrop(0, 400, { left: 0, right: 0 })).toBe(0)
  })

  it.each([4, 60])('leaves no gap over the border, corners included, with %i px of snow', (tall) => {
    const shapes = pileShapes(full(101, tall), 400, corners, hang)
    expect(shapes).toHaveLength(1)
    for (const p of shapes[0].under) {
      // The last 2 px turn up into the rounded end.
      const over = p.x < 2 || p.x > 398 ? 0 : 3
      expect(p.y).toBeGreaterThan(cornerDrop(p.x, 400, corners) + over)
    }
  })

  it('covers the panel from side to side, a little past both, without a wall at either end', () => {
    const [{ top }] = pileShapes(full(101, 6), 400, corners, hang)
    const end = top[top.length - 1]
    expect(top[0].x).toBeLessThan(0)
    expect(end.x).toBeGreaterThan(400)
    // The ends come down onto the corner, below the flat top edge.
    expect(top[0].y).toBeGreaterThan(5)
    expect(end.y).toBeGreaterThan(5)
  })

  it('splits where the snow was brushed off, each side thinning to nothing', () => {
    const h = full(101, 20)
    brushOff(h, 50, 8, 0)
    const shapes = pileShapes(h, 400, corners, hang)
    expect(shapes).toHaveLength(2)
    const cut = shapes[0].top[shapes[0].top.length - 1]
    expect(cut.y).toBeGreaterThan(-0.8)
  })

  it('gives each pile its own underside, always over the border and never far down', () => {
    const line = (seed: number) => Array.from({ length: 200 }, (_, i) => pileHang(seeded(seed))(i * 4))
    expect(line(1)).not.toEqual(line(2))
    for (const seed of [1, 2, 3, 4]) {
      for (const v of line(seed)) {
        expect(v).toBeGreaterThan(4)
        expect(v).toBeLessThan(12)
      }
    }
  })

  it('draws nothing for a bare panel', () => {
    expect(pileShapes(full(101, 0), 400, corners, hang)).toEqual([])
  })
})

describe('whose pile', () => {
  const panel = () => ({ isConnected: true }) as { isConnected: boolean } & Element
  const none = (): Piles => ({ all: [], of: new WeakMap() })
  const cap = () => [0, 10, 0]

  it('gives panels in a column their own snow, though left and width are the same', () => {
    const held = none()
    const [a, b] = [panel(), panel()]
    const first = pileOf(held, a, 'card:0:400', cap)
    const second = pileOf(held, b, 'card:0:400', cap)
    expect(second).not.toBe(first)
    first.h[1] = 5
    expect(second.h[1]).toBe(0)
    expect(pileOf(held, a, 'card:0:400', cap)).toBe(first)
    expect(pileOf(held, b, 'card:0:400', cap)).toBe(second)
  })

  it('hands the snow on when a panel is drawn again', () => {
    const held = none()
    const old = panel()
    const pile = pileOf(held, old, 'box:0:400', cap)
    Object.assign(old, { isConnected: false })
    expect(pileOf(held, panel(), 'box:0:400', cap)).toBe(pile)
  })

  it('gives a panel back its snow when it returns to an earlier width', () => {
    const held = none()
    const a = panel()
    const wide = pileOf(held, a, 'box:0:400', cap)
    expect(pileOf(held, a, 'box:0:300', cap)).not.toBe(wide)
    expect(pileOf(held, a, 'box:0:400', cap)).toBe(wide)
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
