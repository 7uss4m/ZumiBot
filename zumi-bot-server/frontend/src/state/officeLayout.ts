// Pure layout of the Mission Control office floor. All points are in floor
// coordinates (px, before the fit-to-window scale).

export const OFFICE_W = 160
export const OFFICE_H = 150
export const GAP = 20
export const CORRIDOR = 44
export const PER_ROW_MAX = 5
export const MIN_SCALE = 0.6

const ROOM_H = 220
const ROOM_SEATS_MAX = 8
// Agent icons are 62 px: seats keep well over that pitch, and a margin from the walls, so a meeting reads as a room.
const SEAT_PITCH = 100
const SEAT_MARGIN = 56
// A meeting room is at least two offices wide, so its title and screen have room.
const ROOM_MIN_W = OFFICE_W * 2 + GAP
// Visitors stand between the seat and the nameplate at the bottom wall, so neither hides the other.
const VISIT_Y = 0.62

export interface Point {
  x: number
  y: number
}

export interface OfficeRect {
  key: string
  agent: string
  x: number
  y: number
  w: number
  h: number
  seat: Point
  door: Point
  visit: [Point, Point]
}

export interface RoomRect {
  chatId: string
  x: number
  y: number
  w: number
  h: number
  door: Point
  seats: Point[]
}

export interface FloorLayout {
  offices: OfficeRect[]
  rooms: RoomRect[]
  corridors: { y: number }[]
  width: number
  height: number
}

// Seats sit on the table's two long sides; the room is wide enough for the longer side.
function roomWidth(n: number): number {
  return Math.max(ROOM_MIN_W, SEAT_PITCH * Math.ceil(n / 2) + 2 * (SEAT_MARGIN - SEAT_PITCH / 2))
}

function roomSeats(x: number, y: number, w: number, n: number): Point[] {
  const top = Math.ceil(n / 2)
  const row = (count: number, py: number): Point[] =>
    Array.from({ length: count }, (_, i) => ({
      x: count === 1 ? x + w / 2 : x + SEAT_MARGIN + (i * (w - 2 * SEAT_MARGIN)) / (count - 1),
      y: py
    }))
  return [...row(top, y + ROOM_H * 0.33), ...row(n - top, y + ROOM_H * 0.8)]
}

export function officeLayout(o: {
  agents: readonly string[]
  rooms: readonly { chatId: string; members: number }[]
  width: number
}): FloorLayout {
  const perRow = Math.max(1, Math.min(PER_ROW_MAX, Math.floor((o.width + GAP) / (OFFICE_W + GAP))))
  const offices: OfficeRect[] = []
  const rooms: RoomRect[] = []
  const corridors: { y: number }[] = []
  let width = 0

  o.agents.forEach((agent, i) => {
    const x = (i % perRow) * (OFFICE_W + GAP)
    const y = Math.floor(i / perRow) * (OFFICE_H + CORRIDOR)
    offices.push({
      key: `office:${agent}`,
      agent,
      x,
      y,
      w: OFFICE_W,
      h: OFFICE_H,
      seat: { x: x + OFFICE_W / 2, y: y + OFFICE_H * 0.42 },
      door: { x: x + OFFICE_W / 2, y: y + OFFICE_H },
      visit: [
        { x: x + OFFICE_W * 0.25, y: y + OFFICE_H * VISIT_Y },
        { x: x + OFFICE_W * 0.75, y: y + OFFICE_H * VISIT_Y }
      ]
    })
    width = Math.max(width, x + OFFICE_W)
  })

  // Each office row is followed by a corridor band; rooms start below the last one.
  const officeRows = Math.ceil(o.agents.length / perRow)
  for (let r = 0; r < officeRows; r++) corridors.push({ y: r * (OFFICE_H + CORRIDOR) + OFFICE_H })

  // Rooms wrap at the page width; a room wider than the page is kept whole (the floor scrolls).
  const limit = Math.max(OFFICE_W, o.width)
  let rowX = 0
  let rowTop = officeRows * (OFFICE_H + CORRIDOR)
  let rowCount = 0
  for (const room of o.rooms) {
    const n = Math.min(room.members, ROOM_SEATS_MAX)
    const w = roomWidth(n)
    if (rowCount > 0 && rowX + w > limit) {
      // Wrap: a corridor band separates the room rows so top doors face one.
      corridors.push({ y: rowTop + ROOM_H })
      rowTop += ROOM_H + CORRIDOR
      rowX = 0
      rowCount = 0
    }
    rooms.push({
      chatId: room.chatId,
      x: rowX,
      y: rowTop,
      w,
      h: ROOM_H,
      door: { x: rowX + w / 2, y: rowTop },
      seats: roomSeats(rowX, rowTop, w, n)
    })
    width = Math.max(width, rowX + w)
    rowX += w + GAP
    rowCount++
  }
  // Without rooms the last corridor band stays in the height, for the runners.
  const height = rooms.length > 0 ? rowTop + ROOM_H : officeRows * (OFFICE_H + CORRIDOR)

  return { offices, rooms, corridors, width, height }
}

export function fitScale(
  floor: { width: number; height: number },
  box: { width: number; height: number }
): number {
  if (floor.width <= 0 || floor.height <= 0) return 1
  const s = Math.min(1, box.width / floor.width, box.height / floor.height)
  return Math.max(MIN_SCALE, s)
}
