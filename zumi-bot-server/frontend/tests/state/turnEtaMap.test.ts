import { it, expect } from 'vitest'
import { applyTurnEta } from '../../src/state/turnEtaMap'
import { turnKey } from '@zumibot/shared/missionControl'
it('sets and deletes only its own key', () => {
  const e = { chatId: 'c', agent: 'a', startedAt: 0, expectedMs: 100 }
  const other = { ...e, agent: 'b' }
  const first = applyTurnEta(new Map(), other)
  const next = applyTurnEta(first, e)
  expect(next.get(turnKey('c', 'a'))).toEqual(e)
  expect(applyTurnEta(next, { ...e, endedAt: 100 })).toEqual(first)
  expect(first.size).toBe(1)
})
