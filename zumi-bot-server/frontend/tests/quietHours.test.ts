import { describe, expect, it } from 'vitest'
import { DEFAULT_NIGHT_SHIFT, type NightShiftSettings } from '@zumibot/shared/nightShift'
import { DEFAULT_QUIET_HOURS, type QuietHoursSettings } from '@zumibot/shared/notify'
import { quietCoversShift } from '../src/state/quietHours'

const ALL = [0, 1, 2, 3, 4, 5, 6]
const quiet = (over: Partial<QuietHoursSettings>): QuietHoursSettings => ({ ...DEFAULT_QUIET_HOURS, enabled: true, ...over })
const shift = (over: Partial<NightShiftSettings>): NightShiftSettings => ({ ...DEFAULT_NIGHT_SHIFT, enabled: true, ...over })

describe('quietCoversShift', () => {
  it('is false when quiet hours are off', () => {
    expect(quietCoversShift(quiet({ enabled: false }), shift({}))).toBe(false)
  })

  it('is true when 23:00-07:00 holds the 01:00-07:00 shift every night', () => {
    expect(quietCoversShift(quiet({ start: '23:00', end: '07:00' }), shift({ start: '01:00', end: '07:00' }))).toBe(true)
  })

  it('is false when the window ends before the shift does', () => {
    expect(quietCoversShift(quiet({ start: '00:00', end: '06:00' }), shift({ start: '01:00', end: '07:00' }))).toBe(false)
  })

  it('is false when a shift night has no quiet window over it', () => {
    // A 01:00 shift on Wednesday (3) sits in the window that started Tuesday (2) at 23:00.
    const q = quiet({ days: [0, 1, 3, 4, 5, 6] })
    expect(quietCoversShift(q, shift({ nights: [3] }))).toBe(false)
    expect(quietCoversShift(q, shift({ nights: [4] }))).toBe(true)
  })

  it('is false when a night is missing from the days of a same-day window', () => {
    const q = quiet({ start: '23:00', end: '07:00', days: [1] })
    expect(quietCoversShift(q, shift({ start: '23:30', end: '06:00', nights: [1] }))).toBe(true)
    expect(quietCoversShift(q, shift({ start: '23:30', end: '06:00', nights: [1, 2] }))).toBe(false)
  })

  it('handles windows that cross midnight on both sides', () => {
    const q = quiet({ start: '22:00', end: '08:00' })
    expect(quietCoversShift(q, shift({ start: '23:00', end: '06:00' }))).toBe(true)
    expect(quietCoversShift(q, shift({ start: '22:00', end: '08:00' }))).toBe(true)
    expect(quietCoversShift(q, shift({ start: '21:00', end: '06:00' }))).toBe(false)
    expect(quietCoversShift(q, shift({ start: '23:00', end: '09:00' }))).toBe(false)
  })

  it('wraps from Saturday to Sunday', () => {
    // Sunday (0) 01:00 sits in the window that started Saturday (6).
    expect(quietCoversShift(quiet({ days: [6] }), shift({ nights: [0] }))).toBe(true)
    expect(quietCoversShift(quiet({ days: [5] }), shift({ nights: [0] }))).toBe(false)
  })

  it('counts back-to-back windows as one', () => {
    // 12:00-12:00 is 24 h; every day it leaves no gap.
    expect(quietCoversShift(quiet({ start: '12:00', end: '12:00' }), shift({ start: '10:00', end: '14:00' }))).toBe(true)
    expect(quietCoversShift(quiet({ start: '12:00', end: '12:00', days: [1] }), shift({ start: '10:00', end: '14:00', nights: [1] }))).toBe(
      false
    )
  })

  it('is true for every default night when quiet hours hold the whole night every day', () => {
    expect(quietCoversShift(quiet({ days: ALL }), shift({ nights: ALL }))).toBe(true)
  })
})
