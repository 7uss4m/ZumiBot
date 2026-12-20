import { it, expect } from 'vitest'
import { formatTimeLeft } from '../../src/state/turnEta'
it.each([
  [null, 0, null],
  [120000, 0, '~2 min left'],
  [120000, 61000, '<1 min left'],
  [150000, 0, '~3 min left'],
  [7200000, 0, '~2 h left'],
  [3700000, 0, '~2 h left'],
  [60000, 60000, 'longer than usual'],
  [60000, 90000, 'longer than usual']
] as const)('formats %s at %s', (expected, elapsed, text) => expect(formatTimeLeft(expected, elapsed)).toBe(text))
