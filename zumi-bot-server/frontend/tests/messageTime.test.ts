import { describe, expect, it, vi } from 'vitest'
import { messageTime, messageTimeTitle } from '../src/state/messageTime'

const at = (day: number, h: number, m = 0, s = 0) => Date.UTC(2026, 2, day, h, m, s)
const NOW = at(10, 15)

describe('messageTime', () => {
  it('shows only the time for today', () => {
    expect(messageTime(at(10, 9, 5), NOW, 'UTC')).toBe('09:05')
  })
  it('prefixes Yesterday', () => {
    expect(messageTime(at(9, 18, 2), NOW, 'UTC')).toBe('Yesterday 18:02')
  })
  it('uses the date for older messages', () => {
    expect(messageTime(at(4, 9, 14), NOW, 'UTC')).toBe('Mar 4, 09:14')
  })
  it('adds the year for another year', () => {
    expect(messageTime(Date.UTC(2025, 11, 31, 23, 59), NOW, 'UTC')).toBe('Dec 31, 2025, 23:59')
  })
  it('reads the day in the given zone', () => {
    // 23:30 UTC on the 9th is already the 10th at +02:00.
    expect(messageTime(at(9, 23, 30), NOW, 'Europe/Berlin')).toBe('00:30')
  })
})

describe('messageTimeTitle', () => {
  it('gives the full date with seconds', () => {
    expect(messageTimeTitle(at(4, 9, 14, 7), 'UTC')).toBe('Mar 4, 2026, 09:14:07')
  })
})

describe('formatters', () => {
  it('makes none for a zone it has already formatted, whatever the number of messages', () => {
    const show = (): string => messageTime(at(4, 9, 14), NOW, 'Asia/Tokyo') + messageTimeTitle(at(4, 9, 14), 'Asia/Tokyo')
    const first = show()
    const made = vi.spyOn(Intl, 'DateTimeFormat')
    expect(show()).toBe(first)
    expect(made).not.toHaveBeenCalled()
    made.mockRestore()
  })
})
