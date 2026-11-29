import { describe, expect, it } from 'vitest'
import { CORRIDOR, officeLayout } from '../src/state/officeLayout'
import { advanceWalker, openDoors, placeWalker, retarget, stepDuration, syncWalkers, type Goal } from '../src/state/officeSprites'

// Width 500: two offices per row (a, b / c, d) and a room below.
const layout = officeLayout({ agents: ['a', 'b', 'c', 'd'], rooms: [{ chatId: 'r1', members: 3 }], width: 500 })
const [a, b] = layout.offices
const goal = (key: string, o: { seat?: { x: number; y: number }; door: { x: number; y: number } }, p = o.seat): Goal => ({
  key,
  point: p ?? { x: 0, y: 0 },
  door: o.door
})
const home = (o: (typeof layout.offices)[number]): Goal => goal(`office:${o.agent}:0`, o, o.seat)
const visit = (host: (typeof layout.offices)[number]): Goal => goal(`visit:${host.agent}:0`, host, host.visit[0])

/** Runs a walker to its end, returning every step it takes (retarget already took the first). */
function walk(w: ReturnType<typeof placeWalker>) {
  const steps = w.walking ? [w] : []
  let cur = w
  while (cur.queue.length > 0) {
    cur = advanceWalker(cur)
    steps.push(cur)
  }
  return { steps, end: advanceWalker(cur) }
}

describe('officeSprites', () => {
  it('places without walking', () => {
    const w = placeWalker(home(a))
    expect(w).toMatchObject({ at: a.seat, door: a.door, walking: false, queue: [] })
    expect(retarget(layout, w, visit(b), false)).toMatchObject({ at: b.visit[0], walking: false, door: b.door })
    expect(retarget(layout, undefined, visit(b), true)).toMatchObject({ at: b.visit[0], walking: false })
  })

  it('walks out of its door, along the corridor, in by the other door, one waypoint per step', () => {
    const w = retarget(layout, placeWalker(home(a)), visit(b), true)
    expect(w).toMatchObject({ walking: true, at: a.door, prev: a.seat })
    expect(w.queue).toHaveLength(4)
    const { steps, end } = walk(w)
    const mid = layout.corridors[0].y + CORRIDOR / 2
    expect(steps.map((s) => s.at)).toEqual([
      a.door,
      { x: a.door.x, y: mid },
      { x: b.door.x, y: mid },
      b.door,
      b.visit[0]
    ])
    expect(end).toMatchObject({ walking: false, at: b.visit[0], door: b.door, prev: null })
  })

  it('is outside any office between its own door and the other door, inside again from the other door', () => {
    const { steps } = walk(retarget(layout, placeWalker(home(a)), visit(b), true))
    expect(steps.map((s) => s.door)).toEqual([null, null, null, b.door, b.door])
  })

  it('turns from where it is mid-walk: outside, it leaves by no door', () => {
    const w0 = retarget(layout, placeWalker(home(a)), visit(b), true)
    const w1 = advanceWalker(w0) // now at the corridor point below a's door
    expect(w1.door).toBeNull()
    const back = retarget(layout, w1, home(a), true)
    const { steps } = walk(back)
    // Back through a's own door only: no walk out of a door it has already left.
    expect(steps.map((s) => s.at)).toEqual([a.door, a.seat])
    expect(steps[steps.length - 1].door).toBe(a.door)
  })

  it('a short move inside one office is one step; the same goal key and a moved layout jump', () => {
    const w = retarget(layout, placeWalker(home(a)), { key: 'visit:a:0', point: a.visit[0], door: a.door }, true)
    expect(walk(w).steps.map((s) => s.at)).toEqual([a.visit[0]])
    const moved: Goal = { ...home(a), point: { x: 999, y: 999 } }
    expect(retarget(layout, placeWalker(home(a)), moved, true)).toMatchObject({ at: moved.point, walking: false })
  })

  it('a step lasts longer for a longer distance, within bounds', () => {
    expect(stepDuration(null, { x: 1, y: 1 })).toBe(0)
    expect(stepDuration({ x: 0, y: 0 }, { x: 150, y: 0 })).toBe(450)
    expect(stepDuration({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe(240)
    expect(stepDuration({ x: 0, y: 0 }, { x: 5000, y: 0 })).toBe(1200)
  })

  it('syncWalkers: new agents are placed, gone ones dropped, a null goal keeps the sprite, an unchanged goal keeps the walk', () => {
    const prev = new Map([
      ['a', retarget(layout, placeWalker(home(a)), visit(b), true)],
      ['gone', placeWalker(home(a))],
      ['keep', placeWalker(home(b))]
    ])
    const next = syncWalkers(
      layout,
      prev,
      new Map<string, Goal | null>([
        ['a', visit(b)], // same goal as the running walk
        ['keep', null],
        ['new', home(b)]
      ]),
      true
    )
    expect([...next.keys()].sort()).toEqual(['a', 'keep', 'new'])
    expect(next.get('a')).toBe(prev.get('a'))
    expect(next.get('keep')).toBe(prev.get('keep'))
    expect(next.get('new')).toMatchObject({ at: b.seat, walking: false })
  })

  it('syncWalkers without animation jumps every changed sprite', () => {
    const prev = new Map([['a', placeWalker(home(a))]])
    const next = syncWalkers(layout, prev, new Map([['a', visit(b)]]), false)
    expect(next.get('a')).toMatchObject({ at: b.visit[0], walking: false, queue: [] })
  })

  it('a destination that changes mid-walk turns from the sprite current point', () => {
    const w1 = advanceWalker(retarget(layout, placeWalker(home(a)), visit(b), true)) // past a's door, in the corridor
    expect(w1.door).toBeNull()
    const c = layout.offices[2]
    const turned = retarget(layout, w1, goal('visit:c:0', c, c.visit[0]), true)
    expect(turned.at).toEqual(expect.objectContaining({ y: expect.any(Number) }))
    expect(walk(turned).end.at).toEqual(c.visit[0])
  })

  it('openDoors: a door is open while a sprite steps to or from it', () => {
    const w0 = retarget(layout, placeWalker(home(a)), visit(b), true) // stepping to a's door
    expect(openDoors(layout, [w0])).toEqual(new Set([a.key]))
    const w1 = advanceWalker(w0) // from a's door to the corridor: still passing it
    expect(openDoors(layout, [w1])).toEqual(new Set([a.key]))
    const w2 = advanceWalker(w1)
    expect(openDoors(layout, [w2])).toEqual(new Set())
    const w3 = advanceWalker(advanceWalker(w2)) // to b's door
    expect(openDoors(layout, [w3])).toEqual(new Set([b.key]))
    expect(openDoors(layout, [placeWalker(home(a))])).toEqual(new Set())
  })

  it('openDoors knows room doors', () => {
    const room = layout.rooms[0]
    const meet: Goal = { key: 'meeting:r1:0', point: room.seats[0], door: room.door }
    let w = retarget(layout, placeWalker(home(a)), meet, true)
    const seen = new Set<string>()
    while (w.queue.length > 0 || w.walking) {
      for (const k of openDoors(layout, [w])) seen.add(k)
      w = advanceWalker(w)
    }
    expect(seen).toEqual(new Set([a.key, 'room:r1']))
  })
})
