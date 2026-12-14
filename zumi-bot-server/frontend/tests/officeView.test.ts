import { describe, expect, it } from 'vitest'
import type { MissionTile } from '../src/state/missionControl'
import { MIN_SCALE, officeLayout } from '../src/state/officeLayout'
import type { AgentSpot, OfficeRoom, Place } from '../src/state/officePlaces'
import {
  FLOOR_PAD_BOTTOM,
  FLOOR_PAD_TOP,
  FLOOR_PAD_X,
  fitFloor,
  officeSignature,
  officeCopy,
  officeWaiting,
  oneLine,
  roomUsd,
  spotGoals,
  spotSlots,
  stateCopy
} from '../src/state/officeView'

const tile = (o: Partial<MissionTile> = {}): MissionTile => ({
  key: 'k',
  chatId: 'c1',
  agent: 'a',
  title: 't',
  room: false,
  state: 'working',
  pausing: false,
  compacting: false,
  line: 'Working…',
  tool: null,
  startedAt: 1,
  usd: 0,
  ...o
})
const spot = (agent: string, place: Place, o: Partial<AgentSpot> = {}): AgentSpot => ({
  agent,
  place,
  mood: 'working',
  tile: null,
  more: 0,
  usd: 0,
  openChatId: null,
  temp: false,
  ...o
})
const room = (chatId: string, members: string[], o: Partial<OfficeRoom> = {}): OfficeRoom => ({
  chatId,
  title: chatId,
  members,
  tile: null,
  ended: false,
  ...o
})
const names = ['a', 'b', 'c', 'd', 'e', 'f']
const layout = officeLayout({ agents: names, rooms: [{ chatId: 'r1', members: 3 }], width: 900 })

describe('officeWaiting', () => {
  it('any own running tile waiting counts, approval first', () => {
    expect(officeWaiting([tile(), tile({ state: 'asked' })], 'a')).toBe('asked')
    expect(officeWaiting([tile({ state: 'asked' }), tile({ state: 'approval' })], 'a')).toBe('approval')
    expect(officeWaiting([tile({ state: 'ended' })], 'a')).toBeNull()
    expect(officeWaiting([tile({ state: 'approval', agent: 'b' })], 'a')).toBeNull()
  })

  it('a room turn pulses its room, not the member office', () => {
    expect(officeWaiting([tile({ state: 'approval', room: true })], 'a')).toBeNull()
  })
})

describe('spotSlots', () => {
  it('visitors take a host spot in spot order; more than two overflow', () => {
    const spots = [
      spot('a', { kind: 'visit', host: 'f' }),
      spot('b', { kind: 'visit', host: 'f' }),
      spot('c', { kind: 'visit', host: 'f' }),
      spot('d', { kind: 'visit', host: 'e' }),
      spot('e', { kind: 'office' })
    ]
    const s = spotSlots(spots, [], layout)
    expect([s.index.get('a'), s.index.get('b'), s.index.get('c'), s.index.get('d')]).toEqual([0, 1, 2, 0])
    expect(s.visitOverflow.get('f')).toBe(1)
    expect(s.visitOverflow.has('e')).toBe(false)
  })

  it('room members take seats in member order, and more than the seats overflow', () => {
    const members = ['a', 'b', 'c']
    const spots = [
      spot('c', { kind: 'meeting', chatId: 'r1' }),
      spot('a', { kind: 'meeting', chatId: 'r1' }),
      spot('b', { kind: 'office' })
    ]
    const s = spotSlots(spots, [room('r1', members)], layout)
    expect(s.index.get('a')).toBe(0)
    expect(s.index.get('c')).toBe(1)
    expect(s.roomOverflow.size).toBe(0)

    const many = Array.from({ length: 10 }, (_, i) => `m${i}`)
    const big = officeLayout({ agents: [], rooms: [{ chatId: 'r1', members: 10 }], width: 900 })
    const seated = many.map((m) => spot(m, { kind: 'meeting', chatId: 'r1' }))
    expect(spotSlots(seated, [room('r1', many)], big).roomOverflow.get('r1')).toBe(2)
  })
})

describe('spotGoals', () => {
  it('points and doors by place; an unknown host or room is null', () => {
    const [a, b] = layout.offices
    const r = layout.rooms[0]
    const spots = [
      spot('a', { kind: 'office' }),
      spot('b', { kind: 'visit', host: 'a' }),
      spot('c', { kind: 'meeting', chatId: 'r1' }),
      spot('d', { kind: 'visit', host: 'nobody' }),
      spot('e', { kind: 'meeting', chatId: 'gone' })
    ]
    const g = spotGoals(layout, spots, new Map([['b', 1]]))
    expect(g.get('a')).toEqual({ key: 'office:a:0', point: a.seat, door: a.door })
    expect(g.get('b')).toEqual({ key: 'visit:a:1', point: a.visit[1], door: a.door })
    expect(g.get('c')).toEqual({ key: 'meeting:r1:0', point: r.seats[0], door: r.door })
    expect(g.get('d')).toBeNull()
    expect(g.get('e')).toBeNull()
    expect(b.agent).toBe('b')
  })

  it('visit spots past the second share the key of the second, so a freed spot does not walk', () => {
    const spots = [spot('c', { kind: 'visit', host: 'a' })]
    expect(spotGoals(layout, spots, new Map([['c', 2]])).get('c')!.key).toBe('visit:a:1')
  })
})

describe('copy', () => {
  const t = (o: Partial<MissionTile> = {}): MissionTile => tile(o)
  it('says where an agent is, else its tool, else its state', () => {
    expect(officeCopy(spot('a', { kind: 'visit', host: 'Gamma' }), () => '')).toBe('Visiting Gamma')
    expect(officeCopy(spot('a', { kind: 'meeting', chatId: 'r' }), () => '')).toBe('In the meeting')
    expect(officeCopy(spot('a', { kind: 'office' }, { mood: 'asleep' }), () => '')).toBe('Asleep')
    expect(
      officeCopy(
        spot('a', { kind: 'office' }, { mood: 'working', tile: t({ tool: { title: 'Edit', detail: null, running: true } }) }),
        () => ''
      )
    ).toBe('Edit')
    expect(officeCopy(spot('a', { kind: 'office' }, { mood: 'ended', tile: t({ state: 'ended' }) }), () => 'Done · $0.42')).toBe(
      'Done · $0.42'
    )
  })

  it('stateCopy: pausing, compacting, tool, waiting label, working', () => {
    expect(stateCopy(t({ pausing: true }))).toBe('Pausing…')
    expect(stateCopy(t({ compacting: true }))).toBe('Compacting…')
    expect(stateCopy(t({ state: 'approval' }))).toBe('Needs approval')
    expect(stateCopy(t({ state: 'asked' }))).toBe('Has a question')
    expect(stateCopy(t())).toBe('Working')
  })

  it('oneLine joins the two lines of a tile', () => {
    expect(oneLine(t({ line: 'one\ntwo' }))).toBe('one two')
  })
})

describe('roomUsd', () => {
  it('adds the running turns, else the lingering ones', () => {
    const tiles = [
      tile({ room: true, chatId: 'r', usd: 0.1 }),
      tile({ room: true, chatId: 'r', usd: 0.2 }),
      tile({ room: true, chatId: 'r', usd: 9, state: 'ended' }),
      tile({ room: true, chatId: 'x', usd: 5 }),
      tile({ room: false, chatId: 'r', usd: 7 })
    ]
    expect(roomUsd(tiles, 'r')).toBeCloseTo(0.3)
    expect(
      roomUsd(
        tiles.filter((x) => x.state === 'ended'),
        'r'
      )
    ).toBe(9)
    expect(roomUsd([], 'r')).toBe(0)
  })
})

describe('fitFloor', () => {
  const agents = Array.from({ length: 10 }, (_, i) => `a${i}`)
  it('fits a roomy page at full scale with five offices a row', () => {
    const { layout: l, scale } = fitFloor({ agents, rooms: [], width: 1200, height: 900 })
    expect(scale).toBe(1)
    expect(l.offices[4].y).toBe(l.offices[0].y)
    expect(l.offices[5].y).toBeGreaterThan(l.offices[0].y)
  })

  it('scales down for a short page, and lays out again for the wider space', () => {
    const tall = fitFloor({ agents: Array.from({ length: 12 }, (_, i) => `a${i}`), rooms: [], width: 1300, height: 400 })
    expect(tall.scale).toBeLessThan(1)
    expect(tall.scale).toBeGreaterThanOrEqual(MIN_SCALE)
    const w = tall.layout.width + 2 * FLOOR_PAD_X
    expect(w * tall.scale).toBeLessThanOrEqual(1300 + 0.001)
    expect((tall.layout.height + FLOOR_PAD_TOP + FLOOR_PAD_BOTTOM) * tall.scale).toBeLessThanOrEqual(400 + 0.001)
  })

  it('never goes below the minimum scale (the page scrolls then)', () => {
    const { scale } = fitFloor({ agents: Array.from({ length: 80 }, (_, i) => `a${i}`), rooms: [], width: 900, height: 300 })
    expect(scale).toBe(MIN_SCALE)
  })

  it('a room starting or ending never moves an office, only the scale', () => {
    const rects = (l: ReturnType<typeof fitFloor>['layout']): string[] => l.offices.map((x) => `${x.key}@${x.x},${x.y}`)
    for (const [w, h] of [
      [700, 800],
      [1200, 900],
      [900, 400],
      [400, 5000]
    ]) {
      const none = fitFloor({ agents, rooms: [], width: w, height: h })
      const one = fitFloor({ agents, rooms: [{ chatId: 'r1', members: 4 }], width: w, height: h })
      const two = fitFloor({
        agents,
        rooms: [
          { chatId: 'r1', members: 4 },
          { chatId: 'r2', members: 8 }
        ],
        width: w,
        height: h
      })
      expect(rects(one.layout)).toEqual(rects(none.layout))
      expect(rects(two.layout)).toEqual(rects(none.layout))
      expect(one.scale).toBeLessThanOrEqual(none.scale)
    }
  })

  it('still fits the whole floor, rooms included, when it can', () => {
    const { layout: l, scale } = fitFloor({ agents, rooms: [{ chatId: 'r1', members: 4 }], width: 1200, height: 700 })
    expect((l.height + FLOOR_PAD_TOP + FLOOR_PAD_BOTTOM) * scale).toBeLessThanOrEqual(700 + 0.001)
  })

  it('a narrow page gets fewer offices a row', () => {
    const { layout: l } = fitFloor({ agents, rooms: [], width: 400, height: 5000 })
    expect(l.offices.filter((o) => o.y === l.offices[0].y).length).toBeLessThan(5)
  })

  it('uses available width on mobile even when the floor scrolls vertically', () => {
    const many = Array.from({ length: 16 }, (_, i) => `a${i}`)
    const { layout: l, scale } = fitFloor({ agents: many, rooms: [], width: 350, height: 680 })
    const perRow = l.offices.filter((o) => o.y === l.offices[0].y).length
    expect(perRow).toBe(3)
    expect((l.width + 2 * FLOOR_PAD_X) * scale).toBeLessThanOrEqual(350 + 0.001)
  })

  it('picks the largest readable column count on mobile when everything fits', () => {
    const six = Array.from({ length: 6 }, (_, i) => `a${i}`)
    const { layout: l, scale } = fitFloor({ agents: six, rooms: [], width: 350, height: 680 })
    const perRow = l.offices.filter((o) => o.y === l.offices[0].y).length
    expect(perRow).toBe(2)
    expect(scale).toBeGreaterThan(0.9)
    expect((l.width + 2 * FLOOR_PAD_X) * scale).toBeLessThanOrEqual(350 + 0.001)
    expect((l.height + FLOOR_PAD_TOP + FLOOR_PAD_BOTTOM) * scale).toBeLessThanOrEqual(680 + 0.001)
  })

  it('does not overflow horizontally on very narrow screens when picking columns', () => {
    const many = Array.from({ length: 16 }, (_, i) => `a${i}`)
    const { layout: l, scale } = fitFloor({ agents: many, rooms: [], width: 300, height: 680 })
    const perRow = l.offices.filter((o) => o.y === l.offices[0].y).length
    expect(perRow).toBe(2)
    expect((l.width + 2 * FLOOR_PAD_X) * scale).toBeLessThanOrEqual(300 + 0.001)
  })
})

describe('officeSignature', () => {
  const agents = ['a', 'b', 'c', 'd', 'e', 'f']
  it('is the same for the same offices and changes when one moves', () => {
    const wide = officeLayout({ agents, rooms: [], width: 1200 })
    expect(officeSignature(wide)).toBe(officeSignature(officeLayout({ agents, rooms: [{ chatId: 'r', members: 3 }], width: 1200 })))
    expect(officeSignature(wide)).not.toBe(officeSignature(officeLayout({ agents, rooms: [], width: 400 })))
    expect(officeSignature(wide)).not.toBe(officeSignature(officeLayout({ agents: [...agents, 'g'], rooms: [], width: 1200 })))
  })
})
