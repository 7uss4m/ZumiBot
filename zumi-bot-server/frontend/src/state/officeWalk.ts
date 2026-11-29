// Pure walking for the Mission Control office floor: where an agent stands in a place, and the waypoints it walks through.
import { CORRIDOR, type FloorLayout, type Point } from './officeLayout'
import type { Place } from './officePlaces'

export const STEP_MS = 450

/** Seat, visit spot [index] (spot 1 takes the overflow, the chip is the component's) or room seat [index]; null for an unknown agent or room. */
export function spotPoint(layout: FloorLayout, agent: string, place: Place, index: number): Point | null {
  const i = Math.max(0, index)
  if (place.kind === 'office') return layout.offices.find((o) => o.agent === agent)?.seat ?? null
  if (place.kind === 'visit') return layout.offices.find((o) => o.agent === place.host)?.visit[Math.min(i, 1)] ?? null
  const seats = layout.rooms.find((r) => r.chatId === place.chatId)?.seats ?? []
  return seats.length > 0 ? seats[Math.min(i, seats.length - 1)] : null
}

// An office door is the bottom edge of its corridor band, a room's top door the top edge of the next one's.
function bandMid(layout: FloorLayout, y: number): number {
  let best = layout.corridors[0]?.y ?? y
  let gap = Infinity
  for (const c of layout.corridors) {
    const d = Math.min(Math.abs(c.y - y), Math.abs(c.y + CORRIDOR - y), Math.abs(c.y + CORRIDOR / 2 - y))
    if (d < gap) {
      gap = d
      best = c.y
    }
  }
  return best + CORRIDOR / 2
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

// A vertical lane between two bands that no office or room covers: the centre of a gap between the blockers
// (sprites are drawn above walls), the gap nearest `x`, ties to the smaller |dx| then the smaller x. Always on the floor.
function freeLane(layout: FloorLayout, x: number, y1: number, y2: number): number {
  const lo = Math.min(y1, y2)
  const hi = Math.max(y1, y2)
  const blockers = [...layout.offices, ...layout.rooms].filter((r) => r.y < hi && r.y + r.h > lo)
  const blocked = (lx: number): boolean => blockers.some((r) => lx >= r.x && lx <= r.x + r.w)
  const start = clamp(x, 0, layout.width)
  if (!blocked(start)) return start
  // Merge the blockers' x spans, then take the free stretches between them and at the floor's edges.
  const spans = blockers.map((r) => [r.x, r.x + r.w]).sort((a, b) => a[0] - b[0])
  const merged: number[][] = []
  for (const s of spans) {
    const last = merged[merged.length - 1]
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1])
    else merged.push([s[0], s[1]])
  }
  const free: number[] = []
  let from = 0
  for (const [a, b] of merged) {
    if (a > from) free.push((from + a) / 2)
    from = Math.max(from, b)
  }
  if (layout.width > from) free.push((from + layout.width) / 2)
  if (free.length === 0) return clamp(x < layout.width / 2 ? 0 : layout.width, 0, layout.width)
  return free.reduce((best, lx) => {
    const d = Math.abs(lx - start)
    const bd = Math.abs(best - start)
    return d < bd || (d === bd && lx < best) ? lx : best
  })
}

const bandOf = (layout: FloorLayout, y: number): { y: number } | undefined =>
  layout.corridors.find((c) => y >= c.y && y <= c.y + CORRIDOR)

/**
 * Waypoints from `from` (not included) to `to`: out of the door, along the corridor (a free lane when the
 * two doors face different bands), in by the other door. fromDoor null means the sprite is outside any office
 * (in a corridor band, or on a lane between bands); inside an office the caller passes that office's door.
 * A null toDoor means the target is already in the corridor.
 */
export function walkPath(layout: FloorLayout, from: Point, fromDoor: Point | null, to: Point, toDoor: Point | null): Point[] {
  if (fromDoor && toDoor && fromDoor.x === toDoor.x && fromDoor.y === toDoor.y) return [to]
  if (!fromDoor && !toDoor) return [to]

  const path: Point[] = []
  let x = from.x
  let y = from.y
  let laneRestart = false
  if (fromDoor) {
    x = fromDoor.x
    y = bandMid(layout, fromDoor.y)
    path.push(fromDoor, { x, y })
  } else {
    const band = bandOf(layout, from.y)
    // Mid-lane: go straight along the lane to the target band, no backtracking to the band just left.
    if (band) y = band.y + CORRIDOR / 2
    else laneRestart = true
  }
  if (toDoor) {
    const toY = bandMid(layout, toDoor.y)
    if (laneRestart) path.push({ x, y: toY })
    else if (toY !== y) {
      const lane = freeLane(layout, x, y, toY)
      path.push({ x: lane, y }, { x: lane, y: toY })
    }
    path.push({ x: toDoor.x, y: toY }, toDoor)
  }
  path.push(to)
  return path
}
