import { describe, expect, it } from 'vitest'
import {
  CARD_GAP,
  COLUMN_PAGE_SIZE,
  ESTIMATED_CARD_HEIGHT,
  INITIAL_FALLBACK_COUNT,
  nextPageLimit,
  shouldLoadMore,
  virtualWindow
} from '../src/state/todoVirtual'

const makeIds = (n: number): string[] => Array.from({ length: n }, (_, i) => `t${i}`)

describe('virtualWindow', () => {
  it('returns an empty slice for an empty column', () => {
    expect(virtualWindow({ ids: [], heights: new Map(), scrollTop: 0, viewportHeight: 600 })).toEqual({
      start: 0,
      end: 0,
      topPad: 0,
      bottomPad: 0,
      totalHeight: 0
    })
  })

  it('falls back to rendering the initial batch when viewportHeight is not yet measured', () => {
    const ids = makeIds(50)
    const slice = virtualWindow({ ids, heights: new Map(), scrollTop: 0, viewportHeight: 0 })
    expect(slice.start).toBe(0)
    expect(slice.end).toBe(INITIAL_FALLBACK_COUNT)
    expect(slice.topPad).toBe(0)
    expect(slice.bottomPad).toBeGreaterThan(0)
  })

  it('renders only visible cards plus overscan and preserves exact total height with measured heights', () => {
    const ids = makeIds(50)
    const heights = new Map<string, number>([
      ['t0', 200],
      ['t1', 120]
    ])
    const slice = virtualWindow({
      ids,
      heights,
      scrollTop: 2000,
      viewportHeight: 600,
      gap: CARD_GAP,
      estimate: ESTIMATED_CARD_HEIGHT,
      overscan: 2
    })
    expect(slice.start).toBeGreaterThan(0)
    expect(slice.end).toBeLessThan(50)
    expect(slice.end - slice.start).toBeLessThan(15)

    // Verify topPad + rendered height + bottomPad === totalHeight
    let rendered = 0
    for (let i = slice.start; i < slice.end; i++) {
      rendered += heights.get(ids[i]) ?? ESTIMATED_CARD_HEIGHT
      if (i < slice.end - 1) rendered += CARD_GAP
    }
    expect(slice.topPad + rendered + slice.bottomPad).toBe(slice.totalHeight)
  })

  it('triggers infinite load near the bottom and advances by COLUMN_PAGE_SIZE', () => {
    expect(COLUMN_PAGE_SIZE).toBe(50)
    expect(shouldLoadMore(0, 600, 5000, 50, 120)).toBe(false)
    expect(shouldLoadMore(4200, 600, 5000, 50, 120)).toBe(true)
    expect(shouldLoadMore(4500, 600, 5000, 120, 120)).toBe(false)
    expect(nextPageLimit(50, 120)).toBe(100)
    expect(nextPageLimit(100, 120)).toBe(120)
  })
})
