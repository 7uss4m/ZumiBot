/**
 * Whether the pointer is heading for an open submenu (the "safe triangle"). A diagonal path from the item that
 * opened it to an entry further down crosses the items below that one, and closing on those would shut the list
 * before the pointer gets there.
 */

export interface Point {
  x: number
  y: number
}

export interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

/** How long the list stays open while the pointer rests on its way there, before the item under it wins. */
export const AIM_GRACE_MS = 300

/** Slack around the triangle, so a hand that wobbles a pixel or two still counts. */
const SLACK = 4

const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

function inTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = cross(a, b, p)
  const d2 = cross(b, c, p)
  const d3 = cross(c, a, p)
  const neg = d1 < 0 || d2 < 0 || d3 < 0
  const pos = d1 > 0 || d2 > 0 || d3 > 0
  return !(neg && pos)
}

/**
 * True when `to` lies in the triangle from `from` to the submenu's near edge, so the pointer moved toward the list.
 * The list opens on either side of the menu, so the near edge is whichever side faces `from`.
 */
export function aimsAtSubmenu(from: Point, to: Point, sub: Box): boolean {
  const onRight = sub.left >= from.x
  const onLeft = sub.right <= from.x
  if (!onRight && !onLeft) return false
  const x = onRight ? sub.left : sub.right
  // Moving away from the list never counts.
  if (onRight ? to.x < from.x : to.x > from.x) return false
  const apex = { x: from.x + (onRight ? -SLACK : SLACK), y: from.y }
  return inTriangle(to, apex, { x, y: sub.top - SLACK }, { x, y: sub.bottom + SLACK })
}
