// Pure view helpers for the Mission Control office floor: what the floor shows beyond placement and walking.
import { displayName } from '@zumibot/shared/frontmatter'
import { GAP, OFFICE_W, PER_ROW_MAX, fitScale, officeLayout, type FloorLayout } from './officeLayout'
import type { Goal } from './officeSprites'
import type { AgentSpot, OfficeRoom } from './officePlaces'
import type { MissionTile } from './missionControl'
import { spotPoint } from './officeWalk'

// The floor's margins: a little wood around the offices (the window and door stick out 6 px, the shadow 5).
export const FLOOR_PAD_TOP = 12
export const FLOOR_PAD_BOTTOM = 10
export const FLOOR_PAD_X = 12

const OFFICE_VISIT_SPOTS = 2

/**
 * The floor's layout and scale for a box. Tries every column count that fits horizontally at its resulting scale and picks the
 * highest scale (breaking ties toward more columns, so narrow viewports use their width even when scrolling vertically).
 * The offices' row width comes from the agents alone: a room starting or ending only changes the scale, never where an office stands.
 */
export function fitFloor(o: {
  agents: readonly string[]
  rooms: readonly { chatId: string; members: number }[]
  width: number
  height: number
}): { layout: FloorLayout; scale: number } {
  const lay = (w: number, rooms: typeof o.rooms): FloorLayout =>
    officeLayout({ agents: o.agents, rooms, width: Math.max(0, w - 2 * FLOOR_PAD_X) })
  const outer = (l: FloorLayout): { width: number; height: number } => ({
    width: l.width + 2 * FLOOR_PAD_X,
    height: l.height + FLOOR_PAD_TOP + FLOOR_PAD_BOTTOM
  })
  const box = { width: o.width, height: o.height }
  // The layout width is chosen without rooms.
  const maxCols = Math.max(1, Math.min(PER_ROW_MAX, o.agents.length))
  let bestWidth = o.width
  let bestScale = -1
  for (let cols = 1; cols <= maxCols; cols++) {
    const colWidth = cols * OFFICE_W + (cols - 1) * GAP + 2 * FLOOR_PAD_X
    const size = outer(lay(colWidth, []))
    const scale = fitScale(size, box)
    if (cols > 1 && size.width * scale > box.width + 0.001) continue
    if (scale >= bestScale) {
      bestScale = scale
      bestWidth = colWidth
    }
  }
  const layout = lay(Math.max(o.width, bestWidth), o.rooms)
  return { layout, scale: fitScale(outer(layout), box) }
}

/** Changes when an office moves (an agent added or removed, a resize that reflows rows), so sprites then jump instead of walking from stale spots. */
export const officeSignature = (layout: FloorLayout): string => layout.offices.map((x) => `${x.key}@${x.x},${x.y}`).join('|')

/** Waiting on the user: any of the agent's own running tiles in approval or asked, even while the agent is away. Room turns pulse their room. */
export function officeWaiting(tiles: readonly MissionTile[], agent: string): 'approval' | 'asked' | null {
  let found: 'asked' | null = null
  for (const t of tiles) {
    if (t.room || t.agent !== agent) continue
    if (t.state === 'approval') return 'approval'
    if (t.state === 'asked') found = 'asked'
  }
  return found
}

export const waitLabel = (kind: 'approval' | 'asked'): string => (kind === 'approval' ? 'Needs approval' : 'Has a question')

export interface SpotSlots {
  /** The agent's seat or visit spot index in its place. */
  index: Map<string, number>
  /** Visitors beyond an office's two spots, by host. */
  visitOverflow: Map<string, number>
  /** Seated members beyond a room's seats, by room chat. */
  roomOverflow: Map<string, number>
}

/** Who takes which visit spot (in spot order) and which seat (in the room's member order); what does not fit counts as overflow. */
export function spotSlots(spots: readonly AgentSpot[], rooms: readonly OfficeRoom[], layout: FloorLayout): SpotSlots {
  const index = new Map<string, number>()
  const visitOverflow = new Map<string, number>()
  const roomOverflow = new Map<string, number>()
  const perHost = new Map<string, number>()
  for (const s of spots) {
    if (s.place.kind !== 'visit') continue
    const n = perHost.get(s.place.host) ?? 0
    index.set(s.agent, n)
    perHost.set(s.place.host, n + 1)
  }
  for (const [host, n] of perHost) if (n > OFFICE_VISIT_SPOTS) visitOverflow.set(host, n - OFFICE_VISIT_SPOTS)
  for (const room of rooms) {
    const seated = new Set(spots.filter((s) => s.place.kind === 'meeting' && s.place.chatId === room.chatId).map((s) => s.agent))
    const order = [...room.members.filter((m) => seated.has(m)), ...[...seated].filter((a) => !room.members.includes(a))]
    order.forEach((a, i) => index.set(a, i))
    const seats = layout.rooms.find((r) => r.chatId === room.chatId)?.seats.length ?? 0
    if (order.length > seats) roomOverflow.set(room.chatId, order.length - seats)
  }
  return { index, visitOverflow, roomOverflow }
}

/** Where each agent's sprite goes; null when its place is not on the floor (it then stays where it was). */
export function spotGoals(layout: FloorLayout, spots: readonly AgentSpot[], index: ReadonlyMap<string, number>): Map<string, Goal | null> {
  const out = new Map<string, Goal | null>()
  for (const s of spots) {
    const i = index.get(s.agent) ?? 0
    const point = spotPoint(layout, s.agent, s.place, i)
    const { place } = s
    const target = place.kind === 'visit' ? place.host : place.kind === 'meeting' ? place.chatId : s.agent
    const door =
      place.kind === 'meeting' ? layout.rooms.find((r) => r.chatId === target)?.door : layout.offices.find((o) => o.agent === target)?.door
    if (!point || !door) {
      out.set(s.agent, null)
      continue
    }
    // Visit spots 1 and up share a point, so they share a key.
    out.set(s.agent, { key: `${place.kind}:${target}:${place.kind === 'visit' ? Math.min(i, 1) : i}`, point, door })
  }
  return out
}

/** The tile's line on one row, for a speech bubble. */
export const oneLine = (tile: MissionTile): string => tile.line.replace(/\s*\n\s*/g, ' ')

/** What the nameplate says under the name when the office is not showing a state of its own. */
export function stateCopy(tile: MissionTile): string {
  if (tile.pausing) return 'Pausing…'
  if (tile.compacting) return 'Compacting…'
  if (tile.tool) return tile.tool.title
  return tile.state === 'approval' || tile.state === 'asked' ? waitLabel(tile.state) : 'Working'
}

/** The nameplate's second row. */
export function officeCopy(spot: AgentSpot, endText: (t: MissionTile) => string): string {
  if (spot.place.kind === 'visit') return `Visiting ${displayName(spot.place.host)}`
  if (spot.place.kind === 'meeting') return 'In the meeting'
  if (spot.mood === 'asleep' || !spot.tile) return 'Asleep'
  if (spot.mood === 'ended') return endText(spot.tile)
  return stateCopy(spot.tile)
}

/** The room's cost: its running turns added up, else its lingering turns' final figures. */
export function roomUsd(tiles: readonly MissionTile[], chatId: string): number {
  const mine = tiles.filter((t) => t.room && t.chatId === chatId)
  const running = mine.filter((t) => t.state !== 'ended')
  return (running.length > 0 ? running : mine).reduce((s, t) => s + t.usd, 0)
}
