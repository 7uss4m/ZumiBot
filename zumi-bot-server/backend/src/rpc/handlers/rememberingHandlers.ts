import { REMEMBER_BUDGET_ERROR } from '@zumibot/shared/remembering'
import { parseSpendCap } from '@zumibot/shared/spendCaps'
import { bool, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type RememberingHandlerDeps = Pick<HandlerDeps, 'remembering'>

/** The remembering:* RPC methods: Remembered threads settings, status and forget. */
export function createRememberingHandlers(d: RememberingHandlerDeps): AreaHandlers {
  const need = (): NonNullable<HandlerDeps['remembering']> => {
    if (!d.remembering) throw new Error('Remembering is unavailable')
    return d.remembering
  }
  return {
    'remembering:get': () => need().view(),
    'remembering:set': (s) => {
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new TypeError('settings must be an object')
      const o = s as Record<string, unknown>
      const enabled = bool(o.enabled, 'enabled')
      const weeklyBudgetUsd = parseSpendCap(o.weeklyBudgetUsd)
      if (weeklyBudgetUsd === null) throw new Error(REMEMBER_BUDGET_ERROR)
      return need().set({ enabled, weeklyBudgetUsd })
    },
    'remembering:forget': (routineId) => need().forget(str(routineId, 'routineId'))
  }
}
