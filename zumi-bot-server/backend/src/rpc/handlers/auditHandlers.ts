import { AUDIT_CAPS, AUDIT_PAGE_MAX, parseAuditFilter } from '@zumibot/shared/audit'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type AuditHandlerDeps = Pick<HandlerDeps, 'audit'>

function auditOf(d: AuditHandlerDeps): NonNullable<HandlerDeps['audit']> {
  if (!d.audit) throw new Error('The audit log is not available')
  return d.audit
}

/** The audit:* RPC methods: the log is read-only here apart from its cap. */
export function createAuditHandlers(d: AuditHandlerDeps): AreaHandlers {
  return {
    'audit:list': async (filter, cursor, limit) => {
      const log = auditOf(d)
      const c = cursor === undefined || cursor === null ? null : str(cursor, 'cursor')
      if (c !== null && c.length > 200) throw new TypeError('cursor is too long')
      if (
        limit !== undefined &&
        limit !== null &&
        (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > AUDIT_PAGE_MAX)
      ) {
        throw new TypeError(`limit must be a whole number from 1 to ${AUDIT_PAGE_MAX}`)
      }
      return log.list(parseAuditFilter(filter), c, typeof limit === 'number' ? limit : undefined)
    },
    'audit:get': async (id, at) => {
      const i = str(id, 'id'),
        a = str(at, 'at')
      if (i.length > 100 || a.length > 200) throw new TypeError('id or at is too long')
      return auditOf(d).get(i, a)
    },
    'audit:facets': async () => auditOf(d).getFacets(),
    'audit:status': async () => auditOf(d).status(),
    'audit:verify': async () => auditOf(d).verify(),
    'audit:setCap': async (bytes) => {
      if (typeof bytes !== 'number' || !(AUDIT_CAPS as readonly number[]).includes(bytes))
        throw new TypeError('cap must be one of the offered sizes')
      const log = auditOf(d)
      await log.setCap(bytes)
      return log.status()
    }
  }
}
