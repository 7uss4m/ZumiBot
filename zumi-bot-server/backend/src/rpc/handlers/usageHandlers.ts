import type { UsageQuery } from '@zumibot/shared/usageReport'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type UsageHandlerDeps = Pick<HandlerDeps, 'spendCaps' | 'usage'>

/** The usage:* RPC methods: usage reports and spend caps. */
export function createUsageHandlers(d: UsageHandlerDeps): AreaHandlers {
  return {
    'usage:query': async (q) => {
      const o = (q && typeof q === 'object' ? q : {}) as Record<string, unknown>
      const num = (v: unknown, what: string): number | null => {
        if (v === null || v === undefined) return null
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${what} must be a number or null`)
        return v
      }
      const text = (v: unknown, what: string): string | null => (v === null || v === undefined ? null : str(v, what))
      let timeZone = 'UTC'
      if (typeof o['timeZone'] === 'string') {
        try {
          new Intl.DateTimeFormat('en-CA', { timeZone: o['timeZone'] })
          timeZone = o['timeZone']
        } catch {
          /* unknown zone: UTC */
        }
      }
      const query: UsageQuery = {
        from: num(o['from'], 'from'),
        to: num(o['to'], 'to'),
        agent: text(o['agent'], 'agent'),
        chatId: text(o['chatId'], 'chatId'),
        timeZone
      }
      return d.usage.query(query)
    },
    'usage:caps': async () => (d.spendCaps ? d.spendCaps.status() : []),
    'usage:allowMore': async (agent) => {
      if (!d.spendCaps) throw new Error('Spend caps are off')
      return d.spendCaps.allowMore(str(agent, 'agent'))
    }
  }
}
