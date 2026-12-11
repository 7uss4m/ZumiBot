import { guestName, INVITE_ROUTE, isShareTtl, type InviteCreate, type InviteScope } from '@zumibot/shared/invite'
import { SPEND_CAP_MAX } from '@zumibot/shared/spendCaps'
import { bool, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type InvitesHandlerDeps = Pick<HandlerDeps, 'invites' | 'inviteOrigin'>

const SCOPE_TEXT = 'scope must be a chat or an agent'

function scopeOf(v: unknown): InviteScope {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError(SCOPE_TEXT)
  const s = v as Record<string, unknown>
  if (s.kind === 'chat' && typeof s.chatId === 'string' && s.chatId !== '') return { kind: 'chat', chatId: s.chatId }
  if (s.kind === 'agent' && typeof s.agent === 'string' && s.agent !== '') return { kind: 'agent', agent: s.agent }
  throw new TypeError(SCOPE_TEXT)
}

function createOptions(v: unknown): InviteCreate {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('options must be an object')
  const o = v as Record<string, unknown>
  const scope = scopeOf(o.scope)
  const name = guestName(o.guestName)
  if (!isShareTtl(o.ttl)) throw new TypeError('ttl must be 1h, 1d, 7d or 30d')
  const cap = o.spendCapUsd
  if (cap !== null && !(typeof cap === 'number' && Number.isFinite(cap) && cap > 0 && cap <= SPEND_CAP_MAX)) {
    throw new TypeError(`spendCapUsd must be null or an amount above 0 and at most ${SPEND_CAP_MAX}`)
  }
  // Only the known fields go on: a stray one never reaches invites.json.
  return { scope, guestName: name, ttl: o.ttl, spendCapUsd: cap, allowPlans: bool(o.allowPlans, 'allowPlans') }
}

/** The invites:* RPC methods, on the owner's hub only (a guest socket has none of them). */
export function createInvitesHandlers(d: InvitesHandlerDeps): AreaHandlers {
  return {
    'invites:create': async (o) => {
      const { invite, token } = await d.invites.create(createOptions(o))
      // The origin is the configured one, never a request's Host header; the token is shown once, here.
      return { invite, url: d.inviteOrigin() + INVITE_ROUTE + token }
    },
    'invites:list': (scope) => d.invites.list(scope === undefined || scope === null ? undefined : scopeOf(scope)),
    'invites:revoke': (id) => d.invites.revoke(str(id, 'id'))
  }
}
