// Pure sprite stepping for the Mission Control office floor: a walker holds where a sprite is, its remaining
// waypoints and whether it is inside an office; the component runs one timer per step.
import { STEP_MS, walkPath } from './officeWalk'
import type { FloorLayout, Point } from './officeLayout'

export interface Goal {
  /** Place identity (kind, target, seat index): the same key with new coordinates means the layout moved, so the sprite jumps. */
  key: string
  point: Point
  /** The door of the office or room the point is in. */
  door: Point
}

interface Step {
  at: Point
  /** The door of the place the sprite is inside once it is here; null in a corridor or on a lane. */
  door: Point | null
}

export interface Walker {
  key: string
  /** Where the walk ends. */
  goal: Point
  /** Where the sprite is drawn, or is stepping to. */
  at: Point
  /** Where the current step started; null when standing. */
  prev: Point | null
  door: Point | null
  queue: Step[]
  walking: boolean
}

const same = (a: Point, b: Point | null): boolean => b !== null && a.x === b.x && a.y === b.y

export const placeWalker = (g: Goal): Walker => ({
  key: g.key,
  goal: g.point,
  at: g.point,
  prev: null,
  door: g.door,
  queue: [],
  walking: false
})

/** One step at STEP_MS per 150 px, so a long corridor is not run in the time a door takes. */
export function stepDuration(from: Point | null, to: Point): number {
  if (!from) return 0
  const d = Math.hypot(to.x - from.x, to.y - from.y)
  return Math.round(Math.min(1200, Math.max(240, (STEP_MS * d) / 150)))
}

/** The next step; with none left, the sprite stands. */
export function advanceWalker(w: Walker): Walker {
  const [s, ...rest] = w.queue
  if (!s) return w.walking ? { ...w, prev: null, walking: false } : w
  return { ...w, prev: w.at, at: s.at, door: s.door, queue: rest, walking: true }
}

/** Turns from where the sprite is (its current step target) towards the goal; no walk without `animate`, for an unknown sprite or a moved layout. */
export function retarget(layout: FloorLayout, w: Walker | undefined, g: Goal, animate: boolean): Walker {
  if (!w || !animate || w.key === g.key) return placeWalker(g)
  const path = walkPath(layout, w.at, w.door, g.point, g.door)
  const n = path.length
  const steps: Step[] = []
  let last: Point = w.at
  path.forEach((at, i) => {
    // Inside the goal's place from its door point on (the last two points); before that outside, the start office was left at its door.
    const door = i >= n - 2 ? g.door : null
    if (at.x === last.x && at.y === last.y) {
      if (steps.length > 0) steps[steps.length - 1] = { at, door }
      return
    }
    steps.push({ at, door })
    last = at
  })
  return advanceWalker({ ...w, key: g.key, goal: g.point, queue: steps, prev: null, walking: true })
}

/** The next walkers for the goals: gone agents dropped, a null goal keeps the sprite where it was. */
export function syncWalkers(
  layout: FloorLayout,
  prev: ReadonlyMap<string, Walker>,
  goals: ReadonlyMap<string, Goal | null>,
  animate: boolean
): Map<string, Walker> {
  const out = new Map<string, Walker>()
  for (const [agent, g] of goals) {
    const w = prev.get(agent)
    if (g === null) {
      if (w) out.set(agent, w)
      continue
    }
    // Same place and end point: nothing to do, a walk in progress keeps going.
    out.set(agent, w && w.key === g.key && same(g.point, w.goal) ? w : retarget(layout, w, g, animate))
  }
  return out
}

/** The doors a sprite is passing (the step it is on or just left): office doors as `office:<agent>`, room doors as `room:<chatId>`. */
export function openDoors(layout: FloorLayout, walkers: Iterable<Walker>): Set<string> {
  const open = new Set<string>()
  for (const w of walkers) {
    if (!w.walking) continue
    for (const o of layout.offices) if (same(o.door, w.at) || same(o.door, w.prev)) open.add(o.key)
    for (const r of layout.rooms) if (same(r.door, w.at) || same(r.door, w.prev)) open.add(`room:${r.chatId}`)
  }
  return open
}
