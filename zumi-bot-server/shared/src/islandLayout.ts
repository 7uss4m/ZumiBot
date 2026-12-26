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
/** A top-docked strip dragged this close to the centre lands on it, and is then saved as centred (`left` null). */
export const SNAP_PX = 24
/** The hidden island's bar (an app is maximized under it): one status dot per agent. */
export const BAR_HEIGHT = 10
export const BAR_DOT_PITCH = 17
export const BAR_MIN_WIDTH = 60
/** The bar while it peeks (an agent started waiting for the user): the agent's icon and a short label. */
export const PEEK_HEIGHT = 24
export const PEEK_WIDTH = 240
/** What the hidden island shows: the dot bar, or the bar grown for a peek. */
export type IslandBarMode = 'bar' | 'peek'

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
    const centre = l.track.x + (l.track.width - l.strip.width) / 2
    const at = Math.abs(pos - centre) <= SNAP_PX ? centre : pos
    const strip = { ...l.strip, x: Math.round(clampLeft(at, l.strip.width, l.track)) }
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

/** True when a top-docked strip sits on its track's centre (to the pixel slideLayout rounds to). */
export function stripCentred(l: SlidingLayout): boolean {
  return Math.abs(l.strip.x - Math.round(l.track.x + (l.track.width - l.strip.width) / 2)) <= 1
}

/**
 * Where the hidden island's bar sits, in window coordinates: at the top of the track, centred on the strip. The shell
 * makes it the only hit area and the page draws the dots in it, so both use this. A peek is wider and taller.
 */
export function islandBarRect(l: Pick<SlidingLayout, 'strip' | 'track'>, icons: number, mode: IslandBarMode): IslandRect {
  const width = mode === 'peek' ? PEEK_WIDTH : Math.max(BAR_MIN_WIDTH, Math.max(1, icons) * BAR_DOT_PITCH + 20)
  const w = Math.min(width, l.track.width)
  const centre = l.strip.x + l.strip.width / 2
  const x = Math.round(Math.max(l.track.x, Math.min(l.track.x + l.track.width - w, centre - w / 2)))
  return { x, y: l.track.y, width: w, height: mode === 'peek' ? PEEK_HEIGHT : BAR_HEIGHT }
}

/**
 * The top dock as a Dynamic Island: a black pill floating FLOAT_GAP below the edge whose size follows what it shows. The page
 * picks the size (`pillSize`) and sends it with setShape; the shell makes that rect the hit area, and both place it with
 * `islandPillRect`, centred on the strip (whose position drags and the centre snap keep).
 */
export const FLOAT_GAP = 10
export const PILL_ICON = 34
export const PILL_ICON_GAP = 10
export type IslandPillKind = 'rest' | 'working' | 'listening' | 'ask' | 'all'
export interface IslandSize {
  width: number
  height: number
}
export const PILL_MAX: IslandSize = { width: 420, height: 64 }

/** The pill's size for what it shows; `icons` counts every button the expanded pill draws (agents and the voice orb). */
export function pillSize(kind: IslandPillKind, icons: number): IslandSize {
  const n = Math.max(1, icons)
  const rest = Math.max(72, n * 15 + 30)
  switch (kind) {
    case 'rest':
      return { width: rest, height: 30 }
    case 'working':
      // Just wider than rest, so it reads as the same pill splitting (icon left, spinner right), not a wide bar with an empty middle.
      return { width: rest + 12, height: 30 }
    case 'listening':
      return { width: 190, height: 30 }
    case 'ask':
      return { width: 380, height: 52 }
    case 'all':
      return { width: n * PILL_ICON + (n - 1) * PILL_ICON_GAP + 20, height: PILL_ICON + 12 }
  }
}

/** A size from the page, whole pixels inside PILL_MAX; null when it is not one. */
export function cleanIslandSize(v: unknown): IslandSize | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const { width, height } = v as Record<string, unknown>
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width < 1 || height < 1) return null
  return { width: Math.round(Math.min(width, PILL_MAX.width)), height: Math.round(Math.min(height, PILL_MAX.height)) }
}

/** Where the pill of that size sits (window coordinates): FLOAT_GAP below the track's top, centred on the strip, inside the track. */
export function islandPillRect(l: Pick<SlidingLayout, 'strip' | 'track'>, size: IslandSize): IslandRect {
  const w = Math.min(size.width, l.track.width)
  const centre = l.strip.x + l.strip.width / 2
  const x = Math.round(Math.max(l.track.x, Math.min(l.track.x + l.track.width - w, centre - w / 2)))
  return { x, y: l.track.y + FLOAT_GAP, width: w, height: size.height }
}
