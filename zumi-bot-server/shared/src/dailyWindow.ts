// A daily HH:MM window on chosen weekdays (Night Shift, quiet hours): pure rules over schedule.ts.
import { isTimeZone, nextRun } from './schedule'

export interface DailyWindow {
  start: string // HH:MM local
  end: string // HH:MM local; earlier than start = across midnight, equal = 24 h
  days: number[] // the weekday a window starts on, 0 = Sunday
}

const DAY_MS = 24 * 3_600_000
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

const endAfter = (w: DailyWindow, tz: string, start: number): number | null =>
  nextRun({ freq: 'daily', time: w.end, days: ALL_DAYS }, tz, start)

/** The window starts in the last 48 h up to `now`, oldest first. Bounded: a daily schedule yields a few. */
function recentStarts(w: DailyWindow, tz: string, now: number): number[] {
  const starts: number[] = []
  const schedule = { freq: 'daily', time: w.start, days: w.days } as const
  let cursor = now - 2 * DAY_MS
  for (let i = 0; i < 10; i++) {
    const next = nextRun(schedule, tz, cursor)
    if (next === null || next > now) break
    starts.push(next)
    cursor = next
  }
  return starts
}

/** The window that holds `now`, else null. A window belongs to the weekday it starts on; DST is nextRun's. */
export function currentDailyWindow(w: DailyWindow, tz: string, now: number): { start: number; end: number } | null {
  if (!isTimeZone(tz)) return null
  const start = recentStarts(w, tz, now).at(-1)
  if (start === undefined) return null
  const end = endAfter(w, tz, start)
  return end !== null && now < end ? { start, end } : null
}

export function nextDailyStart(w: DailyWindow, tz: string, now: number): number | null {
  return nextRun({ freq: 'daily', time: w.start, days: w.days }, tz, now)
}

/** The most recent window whose end is <= `now`, looking back 48 h; null if none. */
export function lastDailyWindow(w: DailyWindow, tz: string, now: number): { start: number; end: number } | null {
  if (!isTimeZone(tz)) return null
  const starts = recentStarts(w, tz, now)
  for (let i = starts.length - 1; i >= 0; i--) {
    const end = endAfter(w, tz, starts[i])
    if (end !== null && end <= now) return { start: starts[i], end }
  }
  return null
}
