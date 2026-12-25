import type { NightShiftStore } from '../core/nightShift/nightShiftStore'
import type { RatingStore } from '../core/ratings/ratingStore'
import { usageAgentLabel, type UsageService } from '../core/usage/usageService'
import { WrappedService } from '../core/wrapped/wrappedService'
import type { WiringContext } from './context'

/** ZumiBot Wrapped (docs/architecture/wrapped.md): a read-only recap over usage, ratings and Night Shift. No file, no timer. */
export function wireWrapped(
  ctx: Pick<WiringContext, 'now'>,
  needs: { usage: UsageService; ratingStore: RatingStore; nightShiftStore: NightShiftStore }
) {
  const wrapped = new WrappedService({
    usage: needs.usage,
    ratings: needs.ratingStore,
    shifts: () => needs.nightShiftStore.shifts(),
    agentLabel: usageAgentLabel,
    now: () => ctx.now()
  })
  return { wrapped }
}
