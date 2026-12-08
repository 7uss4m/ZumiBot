// Where the island's strip and popup sit. The shell places them with this and the island page slides them with it while
// the strip is dragged, so both land on the same pixels.
import type { IslandDock, IslandLayout, IslandRect } from './island'

export const STRIP_WIDTH = 58
export const ICON = 38
export const ICON_GAP = 12
export const STRIP_PAD = 12
export const CURVE = 22
export const POPUP_WIDTH = 360
export const POPUP_HEIGHT = 520
export const POPUP_GAP = 12
/** The island window's width: the popup, the gap and the strip. */
export const ISLAND_WIDTH = POPUP_WIDTH + POPUP_GAP + STRIP_WIDTH

/** The strip's height; 0 for no icon (a voice-only island has a popup and no strip). */
export function stripHeight(icons: number): number {
  if (icons < 1) return 0
  return 2 * CURVE + 2 * STRIP_PAD + icons * ICON + (icons - 1) * ICON_GAP
}

/** The strip's top, kept inside the area; null centres it. */
export function clampTop(top: number | null, height: number, area: IslandRect): number {
  const max = area.y + area.height - height
  const want = top === null ? area.y + (area.height - height) / 2 : top
  return Math.max(area.y, Math.min(max, want))
}

/** The strip's left (when docked to top), kept inside the area; null centres it. */
export function clampLeft(left: number | null, width: number, area: IslandRect): number {
  const max = area.x + area.width - width
  const want = left === null ? area.x + (area.width - width) / 2 : left
  return Math.max(area.x, Math.min(max, want))
}

/** A layout that carries the strip's track, as every layout from shells whose window never moves does. */
export type SlidingLayout = IslandLayout & { track: IslandRect }

/**
 * The layout with the strip positioned at `pos` along its track (window coordinates, whole pixels) and the popup aligned with it:
 * vertical (`y`) when docked on the right, horizontal (`x`) when docked on the top.
 */
export function slideLayout(l: SlidingLayout, pos: number): SlidingLayout {
  if (l.dock === 'top') {
    const strip = { ...l.strip, x: Math.round(clampLeft(pos, l.strip.width, l.track)) }
    const popup = l.popup && {
      ...l.popup,
      x: Math.round(clampLeft(Math.round(strip.x + strip.width / 2 - l.popup.width / 2), l.popup.width, l.track))
    }
    return { strip, popup, track: l.track, dock: 'top' }
  }
  const strip = { ...l.strip, y: Math.round(clampTop(pos, l.strip.height, l.track)) }
  const popup = l.popup && {
    ...l.popup,
    y: Math.round(clampTop(Math.round(strip.y + strip.height / 2 - l.popup.height / 2), l.popup.height, l.track))
  }
  return { strip, popup, track: l.track, ...(l.dock ? { dock: l.dock } : {}) }
}

/**
 * The island window for the work area and the strip and popup inside it. Layout rects are relative to the window; `top`
 * is the clamped strip position on screen (`y` for right dock, `x` for top dock), for the caller to save.
 */
export function islandBounds(o: { area: IslandRect; top: number | null; left?: number | null; icons: number; open: boolean; dock?: IslandDock }): {
  window: IslandRect
  layout: SlidingLayout
  top: number
  left?: number
} {
  const area = { x: Math.round(o.area.x), y: Math.round(o.area.y), width: Math.round(o.area.width), height: Math.round(o.area.height) }
  const height = stripHeight(o.icons)
  if (o.dock === 'top') {
    const stripW = Math.min(height, area.width)
    const stripH = stripW > 0 ? STRIP_WIDTH : 0
    const popupW = Math.min(POPUP_WIDTH, area.width)
    const winH = Math.min(area.height, STRIP_WIDTH + POPUP_GAP + POPUP_HEIGHT)
    const popupH = Math.max(0, Math.min(POPUP_HEIGHT, winH - STRIP_WIDTH - POPUP_GAP))
    const track: IslandRect = { x: 0, y: 0, width: area.width, height: STRIP_WIDTH }
    const base: SlidingLayout = {
      strip: { x: 0, y: 0, width: stripW, height: stripH },
      popup: o.open ? { x: 0, y: STRIP_WIDTH + POPUP_GAP, width: popupW, height: popupH } : null,
      track,
      dock: 'top'
    }
    const wantX = o.left === undefined || o.left === null ? (area.width - stripW) / 2 : o.left - area.x
    const layout = slideLayout(base, wantX)
    return {
      window: { x: area.x, y: area.y, width: area.width, height: winH },
      layout: { ...layout, dock: 'top' },
      top: area.y,
      left: area.x + layout.strip.x
    }
  }
  const track = { x: POPUP_WIDTH + POPUP_GAP, y: 0, width: STRIP_WIDTH, height: area.height }
  const base: SlidingLayout = {
    strip: { x: track.x, y: 0, width: STRIP_WIDTH, height },
    popup: o.open ? { x: 0, y: 0, width: POPUP_WIDTH, height: Math.min(POPUP_HEIGHT, area.height) } : null,
    track,
    dock: 'right'
  }
  const layout = slideLayout(base, o.top === null ? (area.height - height) / 2 : o.top - area.y)
  return {
    window: { x: area.x + area.width - ISLAND_WIDTH, y: area.y, width: ISLAND_WIDTH, height: area.height },
    layout: { ...layout, dock: 'right' },
    top: area.y + layout.strip.y
  }
}
