import { WRAPPED_PERIODS, type WrappedPeriod } from '@zumibot/shared/wrapped'
import type { AreaHandlers, HandlerDeps } from './deps'

export type WrappedHandlerDeps = Pick<HandlerDeps, 'wrapped'>

const periodArg = (v: unknown): WrappedPeriod => {
  if (!WRAPPED_PERIODS.includes(v as WrappedPeriod)) throw new TypeError("period must be 'week', 'month' or 'year'")
  return v as WrappedPeriod
}

/** wrapped:get, ZumiBot Wrapped's report (docs/architecture/wrapped.md). An unknown zone reads as UTC. */
export function createWrappedHandlers(d: WrappedHandlerDeps): AreaHandlers {
  return {
    'wrapped:get': async (period, timeZone) => {
      if (!d.wrapped) throw new Error('Wrapped is off')
      return d.wrapped.get(periodArg(period), typeof timeZone === 'string' ? timeZone : 'UTC')
    }
  }
}
