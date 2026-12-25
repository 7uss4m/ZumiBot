import { it, expect } from 'vitest'
import { estimateTurnMs, type TurnTimeRecord } from '../src/turnEta'
const records = (chars: number, times: number[], attach = false, tools: string[] = []): TurnTimeRecord[] =>
  times.map((ms) => ({ agent: 'a', at: 0, ms, chars, attach, tools }))
const now = { chars: 120, attach: false, tools: [] as string[] }
it('requires five', () => expect(estimateTurnMs(records(100, [1, 2, 3, 4]), now)).toBeNull())
it('selects size bucket', () =>
  expect(estimateTurnMs([...records(100, [10, 20, 30, 40, 50]), ...records(10000, [600, 600, 600, 600, 600])], now)).toBe(30))
it('widens and averages', () => expect(estimateTurnMs([...records(100, [10, 20, 30]), ...records(200, [40, 50, 60])], now)).toBe(35))
it('falls back to all', () => expect(estimateTurnMs(records(10000, [10, 20, 30, 40, 50]), now)).toBe(30))
it('prefers tools with enough matches', () => {
  const past = [...records(100, [100, 100, 100, 100, 100], false, ['Bash']), ...records(100, [5])]
  expect(estimateTurnMs(past, { ...now, tools: ['Bash'] })).toBe(100)
  expect(estimateTurnMs(past, { ...now, tools: ['Nope'] })).toBe(100)
})
it('filters attachments with enough matches', () => {
  const past = [...records(100, [1, 1, 1, 1, 1], true), ...records(100, [100, 100, 100, 100, 100])]
  expect(estimateTurnMs(past, now)).toBe(100)
  expect(estimateTurnMs(records(100, [1, 2, 3, 4, 5], true), now)).toBe(3)
})
