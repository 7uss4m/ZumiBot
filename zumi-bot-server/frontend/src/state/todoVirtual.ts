/**
 * Pure windowing and infinite-load helpers for Kanban columns: each column loads 50 cards at a time as the user
 * scrolls, and only the visible slice (plus a small overscan buffer) is mounted in the DOM.
 */

export const COLUMN_PAGE_SIZE = 50
export const ESTIMATED_CARD_HEIGHT = 156
export const CARD_GAP = 10
export const OVERSCAN = 4
export const INITIAL_FALLBACK_COUNT = 12
export const LOAD_MORE_THRESHOLD = 320

export interface VirtualWindowInput {
  ids: readonly string[]
  heights: ReadonlyMap<string, number>
  scrollTop: number
  viewportHeight: number
  gap?: number
  estimate?: number
  overscan?: number
}

export interface VirtualSlice {
  start: number
  end: number
  topPad: number
  bottomPad: number
  totalHeight: number
}

/**
 * Computes the visible card slice `[start, end)` and top/bottom padding so `.board-col-list` keeps the exact
 * scroll height while mounting only the visible cards plus overscan.
 */
export function virtualWindow({
  ids,
  heights,
  scrollTop,
  viewportHeight,
  gap = CARD_GAP,
  estimate = ESTIMATED_CARD_HEIGHT,
  overscan = OVERSCAN
}: VirtualWindowInput): VirtualSlice {
  const n = ids.length
  if (n === 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0 }

  const offsets = new Array<number>(n)
  const sizes = new Array<number>(n)
  let y = 0
  for (let i = 0; i < n; i++) {
    offsets[i] = y
    const h = heights.get(ids[i]) ?? estimate
    sizes[i] = h
    y += h + (i < n - 1 ? gap : 0)
  }
  const totalHeight = y

  if (viewportHeight <= 0) {
    const end = Math.min(n, INITIAL_FALLBACK_COUNT)
    const renderedBottom = offsets[end - 1] + sizes[end - 1]
    return { start: 0, end, topPad: 0, bottomPad: Math.max(0, totalHeight - renderedBottom), totalHeight }
  }

  const top = Math.max(0, scrollTop)
  const bottom = top + viewportHeight

  let firstVisible = n - 1
  for (let i = 0; i < n; i++) {
    if (offsets[i] + sizes[i] >= top) {
      firstVisible = i
      break
    }
  }

  let lastVisible = firstVisible
  for (let i = firstVisible; i < n; i++) {
    if (offsets[i] > bottom) break
    lastVisible = i
  }

  const start = Math.max(0, firstVisible - overscan)
  const end = Math.min(n, lastVisible + 1 + overscan)
  const topPad = offsets[start]
  const renderedBottom = offsets[end - 1] + sizes[end - 1]
  const bottomPad = Math.max(0, totalHeight - renderedBottom)
  return { start, end, topPad, bottomPad, totalHeight }
}

/** True when the scroll viewport is near the bottom of the loaded slice and more cards remain in the column. */
export function shouldLoadMore(
  scrollTop: number,
  viewportHeight: number,
  totalHeight: number,
  loadedCount: number,
  totalCount: number,
  threshold = LOAD_MORE_THRESHOLD
): boolean {
  return loadedCount < totalCount && viewportHeight > 0 && Math.max(0, scrollTop) + viewportHeight + threshold >= totalHeight
}

/** Advances a column's loaded card cap by one page, clamped to `total`. */
export function nextPageLimit(current: number, total: number, pageSize = COLUMN_PAGE_SIZE): number {
  return Math.min(total, current + pageSize)
}
