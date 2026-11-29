import { describe, expect, it } from 'vitest'
import { officeLayout, CORRIDOR } from '../src/state/officeLayout'
import { spotPoint, walkPath, STEP_MS } from '../src/state/officeWalk'

// Width 500 fits 2 offices per row: a, b / c, d. One room below.
const layout = officeLayout({ agents: ['a', 'b', 'c', 'd'], rooms: [{ chatId: 'r1', members: 3 }], width: 500 })
const [a, b, , d] = layout.offices
const room = layout.rooms[0]
const mid = (corridorIndex: number): number => layout.corridors[corridorIndex].y + CORRIDOR / 2

describe('officeWalk', () => {
  it('has a step time', () => {
    expect(STEP_MS).toBe(450)
  })

  it('office to office through both doors and the corridor', () => {
    expect(walkPath(layout, a.seat, a.door, b.seat, b.door)).toEqual([
      a.door,
      { x: a.door.x, y: mid(0) },
      { x: b.door.x, y: mid(0) },
      b.door,
      b.seat
    ])
  })

  it('same place → single point', () => {
    expect(walkPath(layout, a.seat, a.door, a.visit[0], a.door)).toEqual([a.visit[0]])
    expect(walkPath(layout, a.seat, null, a.visit[1], null)).toEqual([a.visit[1]])
  })

  it('mid-walk (fromDoor null) starts in the corridor', () => {
    const here = { x: 300, y: mid(0) }
    const path = walkPath(layout, here, null, b.seat, b.door)
    expect(path).toEqual([{ x: b.door.x, y: mid(0) }, b.door, b.seat])
  })

  it('office to meeting room enters by the room top door', () => {
    const path = walkPath(layout, a.seat, a.door, spotPoint(layout, 'a', { kind: 'meeting', chatId: 'r1' }, 0)!, room.door)
    // The room door faces the last corridor band; a's own band is the top one, so a lane joins them.
    expect(path.slice(0, 2)).toEqual([a.door, { x: a.door.x, y: mid(0) }])
    expect(path.slice(-3)).toEqual([{ x: room.door.x, y: mid(1) }, room.door, room.seats[0]])
    expect(path).toHaveLength(7)
  })

  it('office in the bottom row to a room walks straight along the shared band', () => {
    const path = walkPath(layout, d.seat, d.door, room.seats[1], room.door)
    expect(path).toEqual([d.door, { x: d.door.x, y: mid(1) }, { x: room.door.x, y: mid(1) }, room.door, room.seats[1]])
  })

  it('office in the upper row to an office in the lower row uses a free lane between columns', () => {
    const path = walkPath(layout, a.seat, a.door, d.seat, d.door)
    expect(path[0]).toEqual(a.door)
    expect(path[1]).toEqual({ x: a.door.x, y: mid(0) })
    const lane = path[2].x
    expect(lane).toBe(170) // centre of the 20 px column gap
    expect(lane >= 0 && lane <= layout.width).toBe(true)
    // The lane clears every office in the rows it crosses.
    for (const o of layout.offices.filter((o) => o.y > a.y)) expect(lane < o.x || lane > o.x + o.w).toBe(true)
    expect(path[2]).toEqual({ x: lane, y: mid(0) })
    expect(path[3]).toEqual({ x: lane, y: mid(1) })
    expect(path[4]).toEqual({ x: d.door.x, y: mid(1) })
    expect(path.slice(-2)).toEqual([d.door, d.seat])
  })

  it('room back to an office in the top row walks up through a free lane', () => {
    const path = walkPath(layout, room.seats[0], room.door, a.seat, a.door)
    const lane = path[2].x
    expect(lane).toBe(170)
    expect(lane >= 0 && lane <= layout.width).toBe(true)
    expect(path[0]).toEqual(room.door)
    expect(path[1]).toEqual({ x: room.door.x, y: mid(1) })
    expect(path[2]).toEqual({ x: lane, y: mid(1) })
    expect(path[3]).toEqual({ x: lane, y: mid(0) })
    expect(path[4]).toEqual({ x: a.door.x, y: mid(0) })
    expect(path.slice(-2)).toEqual([a.door, a.seat])
    for (const o of layout.offices.filter((o) => o.y > a.y)) expect(lane < o.x || lane > o.x + o.w).toBe(true)
  })

  it('same-column walk between rows keeps the lane on the floor', () => {
    const c = layout.offices[2]
    const path = walkPath(layout, a.seat, a.door, c.seat, c.door)
    expect(path[2]).toEqual({ x: 170, y: mid(0) })
    expect(path.every((p) => p.x >= 0 && p.x <= layout.width)).toBe(true)
  })

  it('restart mid-lane goes straight along the lane to the target band', () => {
    const lane = { x: 170, y: (mid(0) + mid(1)) / 2 } // between the bands, in the column gap
    const down = walkPath(layout, lane, null, d.seat, d.door)
    expect(down).toEqual([{ x: 170, y: mid(1) }, { x: d.door.x, y: mid(1) }, d.door, d.seat])
    const up = walkPath(layout, lane, null, a.seat, a.door)
    expect(up).toEqual([{ x: 170, y: mid(0) }, { x: a.door.x, y: mid(0) }, a.door, a.seat])
  })

  it('wide floor: lane is the nearest gap centre, ties to the smaller x', () => {
    const wide = officeLayout({ agents: ['a', 'b', 'c', 'd', 'e', 'f'], rooms: [], width: 520 }) // 3 per row
    const from = wide.offices[1] // middle column, gaps at 170 and 350 are equally near
    const to = wide.offices[4]
    const path = walkPath(wide, from.seat, from.door, to.seat, to.door)
    expect(path[2].x).toBe(170)
  })

  describe('spotPoint', () => {
    it('own office is the seat', () => {
      expect(spotPoint(layout, 'b', { kind: 'office' }, 0)).toEqual(b.seat)
    })

    it('visit uses the host visit spots', () => {
      expect(spotPoint(layout, 'b', { kind: 'visit', host: 'a' }, 0)).toEqual(a.visit[0])
      expect(spotPoint(layout, 'b', { kind: 'visit', host: 'a' }, 1)).toEqual(a.visit[1])
    })

    it('visit index 2+ → overflow uses index 1 point', () => {
      expect(spotPoint(layout, 'b', { kind: 'visit', host: 'a' }, 2)).toEqual(a.visit[1])
      expect(spotPoint(layout, 'b', { kind: 'visit', host: 'a' }, 5)).toEqual(a.visit[1])
    })

    it('unknown agent, host or room → null', () => {
      expect(spotPoint(layout, 'zzz', { kind: 'office' }, 0)).toBeNull()
      expect(spotPoint(layout, 'a', { kind: 'visit', host: 'zzz' }, 0)).toBeNull()
      expect(spotPoint(layout, 'a', { kind: 'meeting', chatId: 'nope' }, 0)).toBeNull()
    })

    it('meeting uses the room seat, clamped to the last seat', () => {
      expect(spotPoint(layout, 'a', { kind: 'meeting', chatId: 'r1' }, 1)).toEqual(room.seats[1])
      expect(spotPoint(layout, 'a', { kind: 'meeting', chatId: 'r1' }, 99)).toEqual(room.seats[room.seats.length - 1])
    })
  })
})
