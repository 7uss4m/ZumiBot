import { expect, test } from 'vitest'
import { acpTokens, acpTurnCost, acpUsd } from '../../src/core/acp/acpCost'

test('only prices billable tokens, and only accepts finite nonnegative USD', () => {
  expect(acpTokens({ used: 40, size: 100 })).toBeNull()
  expect(acpTokens({ inputTokens: -1, outputTokens: 1 })).toBeNull()
  expect(acpUsd({ currency: 'credits', amount: 7 })).toBeNull()
  expect(acpUsd({ currency: 'USD', amount: Infinity })).toBeNull()
  expect(acpUsd({ currency: 'USD', amount: 0 })).toBe(0)
})

test('a cumulative snapshot without a baseline seeds the next prompt without charging session history', () => {
  expect(acpTurnCost(null, null, null, 100)).toEqual({ totalUsd: 0, models: {}, acpSessionUsd: 100 })
  expect(acpTurnCost(null, null, 100, 100.5)?.models.unknown.costUsd).toBe(0.5)
})

test('a missing or backwards snapshot falls back to an estimate', () => {
  const tokens = acpTokens({ inputTokens: 10, outputTokens: 20, cachedReadTokens: 30 })!
  const cost = acpTurnCost(tokens, 'grok-4.7', 2, 1)
  expect(cost?.estimated).toBe(true)
  expect(cost?.totalUsd).toBeCloseTo(0.000155, 9)
  expect(acpTurnCost(tokens, 'grok-4.7', 2, null)?.estimated).toBe(true)
  expect(acpTurnCost(tokens, 'other', 2, null)?.models.other.costUsd).toBeNull()
})
