import { describe, expect, it } from 'vitest'
import { currentDailyWindow, lastDailyWindow, nextDailyStart, type DailyWindow } from '../src/dailyWindow'

const H = 3_600_000
const BERLIN = 'Europe/Berlin'
// November 2026: Berlin is UTC+1. Built from UTC so the tests don't depend on the host zone.
const winter = (d: number, h: number, mi = 0): number => Date.UTC(2026, 10, d, h - 1, mi)
const utc = (d: number, h: number, mi = 0): number => Date.UTC(2026, 10, d, h, mi)
const ALL = [0, 1, 2, 3, 4, 5, 6]
const win = (over: Partial<DailyWindow> = {}): DailyWindow => ({ start: '23:00', end: '07:00', days: ALL, ...over })

describe('currentDailyWindow', () => {
  it('inside a window crossing midnight', () => {
    expect(currentDailyWindow(win(), BERLIN, winter(28, 3))).toEqual({ start: winter(27, 23), end: winter(28, 7) })
    expect(currentDailyWindow(win(), 'UTC', utc(28, 3))).toEqual({ start: utc(27, 23), end: utc(28, 7) })
  })
  it('is null outside the window', () => {
    expect(currentDailyWindow(win(), BERLIN, winter(28, 12))).toBeNull()
  })
  it('belongs to the weekday it starts on', () => {
    // 2026-11-27 is a Friday, so Saturday 28th 03:00 is inside a Friday window.
    const fri = win({ days: [5] })
    expect(currentDailyWindow(fri, BERLIN, winter(28, 3))).toEqual({ start: winter(27, 23), end: winter(28, 7) })
    expect(currentDailyWindow(fri, BERLIN, winter(28, 23, 30))).toBeNull()
  })
  it('end equal to start is a 24 h window', () => {
    const w = currentDailyWindow(win({ start: '09:00', end: '09:00' }), 'UTC', utc(28, 12))!
    expect(w).toEqual({ start: utc(28, 9), end: utc(29, 9) })
    expect(w.end - w.start).toBe(24 * H)
  })
})

describe('nextDailyStart', () => {
  it('is the next listed start after now', () => {
    expect(nextDailyStart(win(), BERLIN, winter(28, 3))).toBe(winter(28, 23))
    expect(nextDailyStart(win({ days: [6] }), BERLIN, winter(28, 3))).toBe(winter(28, 23))
    expect(nextDailyStart(win({ days: [5] }), BERLIN, winter(28, 3))).toBe(winter(34, 23)) // next Friday, Dec 4 (day 34 rolls into December)
  })
})

describe('lastDailyWindow', () => {
  it('after the end: the window that just ended', () => {
    expect(lastDailyWindow(win(), BERLIN, winter(28, 7, 5))).toEqual({ start: winter(27, 23), end: winter(28, 7) })
  })
  it('exactly at the end counts as ended', () => {
    expect(lastDailyWindow(win(), BERLIN, winter(28, 7))).toEqual({ start: winter(27, 23), end: winter(28, 7) })
  })
  it("inside tonight's window: yesterday's", () => {
    expect(lastDailyWindow(win(), BERLIN, winter(28, 6, 59))).toEqual({ start: winter(26, 23), end: winter(27, 7) })
  })
  it('null when none of the last two days started a window', () => {
    // Only Wednesdays (2026-11-25); at Saturday 28th 12:00 the last start is > 48 h back.
    expect(lastDailyWindow(win({ days: [3] }), BERLIN, winter(28, 12))).toBeNull()
  })
})

describe('invalid tz', () => {
  it('is null for all three', () => {
    expect(currentDailyWindow(win(), 'Nowhere/Land', winter(28, 3))).toBeNull()
    expect(nextDailyStart(win(), 'Nowhere/Land', winter(28, 3))).toBeNull()
    expect(lastDailyWindow(win(), 'Nowhere/Land', winter(28, 3))).toBeNull()
  })
})
