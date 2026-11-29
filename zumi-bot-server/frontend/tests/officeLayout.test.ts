import { describe, expect, it } from 'vitest'
import {
  CORRIDOR,
  GAP,
  MIN_SCALE,
  OFFICE_H,
  OFFICE_W,
  fitScale,
  officeLayout
} from '../src/state/officeLayout'

const names = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`)

describe('officeLayout', () => {
  it('five per row at 920', () => {
    const { offices } = officeLayout({ agents: names(7), rooms: [], width: 920 })
    expect(offices.slice(0, 5).every((o) => o.y === offices[0].y)).toBe(true)
    expect(offices[5].y).toBeGreaterThan(offices[0].y)
    expect(offices[5].x).toBe(offices[0].x)
  })

  it('three per row at 560', () => {
    const { offices } = officeLayout({ agents: names(5), rooms: [], width: 560 })
    expect(offices[2].y).toBe(offices[0].y)
    expect(offices[3].y).toBeGreaterThan(offices[0].y)
  })

  it('never fewer than one per row', () => {
    const { offices } = officeLayout({ agents: names(2), rooms: [], width: 50 })
    expect(offices[1].y).toBeGreaterThan(offices[0].y)
  })

  it('same agents → same rects (stable)', () => {
    const o = { agents: names(6), rooms: [{ chatId: 'c', members: 3 }], width: 920 }
    expect(officeLayout(o)).toEqual(officeLayout({ ...o }))
  })

  it('adding an agent at the end keeps earlier rects', () => {
    const before = officeLayout({ agents: names(6), rooms: [], width: 920 })
    const after = officeLayout({ agents: names(7), rooms: [], width: 920 })
    expect(after.offices.slice(0, 6)).toEqual(before.offices)
  })

  it('keeps the given agent order and sizes', () => {
    const { offices } = officeLayout({ agents: ['z', 'a'], rooms: [], width: 920 })
    expect(offices.map((o) => o.agent)).toEqual(['z', 'a'])
    expect(offices[0]).toMatchObject({ w: OFFICE_W, h: OFFICE_H })
    expect(offices[1].x).toBe(OFFICE_W + GAP)
  })

  it('a corridor below each office row', () => {
    const { offices, corridors } = officeLayout({ agents: names(7), rooms: [], width: 920 })
    expect(corridors[0].y).toBe(offices[0].y + OFFICE_H)
    expect(corridors[1].y).toBe(offices[5].y + OFFICE_H)
    expect(offices[5].y).toBe(corridors[0].y + CORRIDOR)
  })

  it('room seats capped at 8', () => {
    const { rooms } = officeLayout({
      agents: [],
      rooms: [
        { chatId: 'a', members: 3 },
        { chatId: 'b', members: 20 }
      ],
      width: 920
    })
    expect(rooms[0].seats).toHaveLength(3)
    expect(rooms[1].seats).toHaveLength(8)
    expect(rooms[1].w).toBeGreaterThan(rooms[0].w)
  })

  it('rooms come after offices', () => {
    const f = officeLayout({ agents: names(7), rooms: [{ chatId: 'c', members: 2 }], width: 920 })
    const lastOfficeBottom = Math.max(...f.offices.map((o) => o.y + o.h))
    expect(f.rooms[0].y).toBeGreaterThanOrEqual(lastOfficeBottom + CORRIDOR)
    expect(f.height).toBeGreaterThanOrEqual(f.rooms[0].y + f.rooms[0].h)
  })

  it('wraps rooms to new rows', () => {
    const rooms = [1, 2, 3].map((i) => ({ chatId: `c${i}`, members: 8 }))
    const f = officeLayout({ agents: [], rooms, width: 400 })
    expect(f.rooms[1].y).toBeGreaterThan(f.rooms[0].y)
  })

  it('door is bottom-centre of an office, top-centre of a room', () => {
    const f = officeLayout({ agents: names(1), rooms: [{ chatId: 'c', members: 4 }], width: 920 })
    const o = f.offices[0]
    expect(o.door).toEqual({ x: o.x + o.w / 2, y: o.y + o.h })
    const r = f.rooms[0]
    expect(r.door).toEqual({ x: r.x + r.w / 2, y: r.y })
  })

  it('seat and visit points sit inside the office', () => {
    const o = officeLayout({ agents: names(1), rooms: [], width: 920 }).offices[0]
    for (const p of [o.seat, ...o.visit]) {
      expect(p.x).toBeGreaterThan(o.x)
      expect(p.x).toBeLessThan(o.x + o.w)
      expect(p.y).toBeGreaterThan(o.y)
      expect(p.y).toBeLessThan(o.y + o.h)
    }
  })

  it('points that can be occupied together keep a 62 px icon apart and inside', () => {
    const ICON = 62
    const inside = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) =>
      p.x - ICON / 2 >= r.x &&
      p.x + ICON / 2 <= r.x + r.w &&
      p.y - ICON / 2 >= r.y &&
      p.y + ICON / 2 <= r.y + r.h
    const apart = (pts: { x: number; y: number }[], min = ICON) => {
      for (let i = 0; i < pts.length; i++)
        for (let j = i + 1; j < pts.length; j++)
          expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThanOrEqual(min)
    }
    const office = officeLayout({ agents: names(1), rooms: [], width: 920 }).offices[0]
    // The icon box has margin: its drawn body is about 45 x 30 px, so visitors (above the nameplate) may overlap the seat's box, not its body.
    apart([office.seat, ...office.visit], 48)
    apart(office.visit)
    for (const p of [office.seat, ...office.visit]) expect(inside(p, office)).toBe(true)
    for (const width of [560, 920]) {
      const rooms = Array.from({ length: 8 }, (_, i) => ({ chatId: `c${i}`, members: i + 1 }))
      for (const room of officeLayout({ agents: [], rooms, width }).rooms) {
        apart(room.seats)
        for (const p of room.seats) expect(inside(p, room)).toBe(true)
      }
    }
  })

  it('floor width covers the widest row', () => {
    const f = officeLayout({ agents: names(3), rooms: [], width: 920 })
    expect(f.width).toBe(3 * OFFICE_W + 2 * GAP)
  })

  it('an empty floor is empty', () => {
    expect(officeLayout({ agents: [], rooms: [], width: 920 })).toMatchObject({
      offices: [],
      rooms: [],
      width: 0,
      height: 0
    })
  })
})

describe('fitScale', () => {
  it('1 when it fits', () => {
    expect(fitScale({ width: 800, height: 400 }, { width: 1000, height: 500 })).toBe(1)
  })
  it('ratio when not', () => {
    expect(fitScale({ width: 1000, height: 400 }, { width: 800, height: 900 })).toBe(0.8)
    expect(fitScale({ width: 400, height: 1000 }, { width: 900, height: 700 })).toBe(0.7)
  })
  it('MIN_SCALE floor', () => {
    expect(fitScale({ width: 1000, height: 1000 }, { width: 100, height: 100 })).toBe(MIN_SCALE)
  })
  it('1 for an empty floor', () => {
    expect(fitScale({ width: 0, height: 0 }, { width: 100, height: 100 })).toBe(1)
  })
})

describe('meeting room size', () => {
  it('is at least two offices wide and taller than an office, whatever the member count', () => {
    for (let members = 1; members <= 8; members++) {
      const [room] = officeLayout({ agents: ['a'], rooms: [{ chatId: 'r', members }], width: 920 }).rooms
      expect(room.w).toBeGreaterThanOrEqual(OFFICE_W * 2 + GAP)
      expect(room.h).toBeGreaterThan(OFFICE_H)
    }
  })
})
