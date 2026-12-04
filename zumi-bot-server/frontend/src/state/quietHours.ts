// Quiet hours vs Night Shift (docs/architecture/notifications.md): does the schedule hold every night of the shift?
import type { NightShiftSettings } from '@zumibot/shared/nightShift'
import type { QuietHoursSettings } from '@zumibot/shared/notify'

const DAY = 1440
const WEEK = 7 * DAY

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Windows as [from, to) minutes of the week. An end at or before the start crosses midnight; equal is 24 h. */
function windows(start: string, end: string, days: number[]): [number, number][] {
  const s = minutes(start)
  const len = (((minutes(end) - s) % DAY) + DAY) % DAY || DAY
  return days.map((d): [number, number] => [d * DAY + s, d * DAY + s + len])
}

/**
 * True when quiet hours are on and every Night Shift night lies inside them. Both run in the server's zone, so minutes of the week
 * compare directly; the week is repeated on both sides so a Saturday window reaches Sunday, and touching windows merge.
 */
export function quietCoversShift(q: QuietHoursSettings, ns: NightShiftSettings): boolean {
  if (!q.enabled) return false
  const spans = [-WEEK, 0, WEEK]
    .flatMap((shift) => windows(q.start, q.end, q.days).map(([a, b]): [number, number] => [a + shift, b + shift]))
    .sort((x, y) => x[0] - y[0])
  const merged: [number, number][] = []
  for (const [a, b] of spans) {
    const last = merged.at(-1)
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }
  return windows(ns.start, ns.end, ns.nights).every(([a, b]) => merged.some(([from, to]) => from <= a && b <= to))
}
