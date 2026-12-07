import { isShareTtl, type ShareCreate } from '@zumibot/shared/share'
import { bool, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type SharesHandlerDeps = Pick<HandlerDeps, 'shares'>

const ITEM_MAX = 200
const ZONE_RE = /^[A-Za-z0-9_+\-/]{1,64}$/

function createOptions(v: unknown): ShareCreate {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('options must be an object')
  const o = v as Record<string, unknown>
  const item = o.item === null || o.item === undefined ? null : str(o.item, 'item')
  if (item !== null && (item === '' || item.length > ITEM_MAX)) throw new TypeError('item must be a message id')
  const tz = o.timeZone === null || o.timeZone === undefined ? null : str(o.timeZone, 'timeZone')
  if (!isShareTtl(o.ttl)) throw new TypeError('ttl must be 1h, 1d, 7d or 30d')
  // A zone that is not IANA-shaped is ignored, as the export does.
  return { item, steps: bool(o.steps, 'steps'), timeZone: tz !== null && ZONE_RE.test(tz) ? tz : null, ttl: o.ttl }
}

/** The shares:* RPC methods (docs/architecture/chat-export.md). */
export function createSharesHandlers(d: SharesHandlerDeps): AreaHandlers {
  return {
    'shares:create': (chatId, o) => d.shares.create(str(chatId, 'chatId'), createOptions(o)),
    'shares:list': (chatId) => d.shares.list(str(chatId, 'chatId')),
    'shares:revoke': (id) => d.shares.revoke(str(id, 'id'))
  }
}
