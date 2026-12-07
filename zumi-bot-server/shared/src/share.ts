/** Share links: a chat or one reply of it as a read-only page at /share/<token>, until it expires or is revoked. */

export const SHARE_ROUTE = '/share/'

export const SHARE_TTLS = ['1h', '1d', '7d', '30d'] as const
export type ShareTtl = (typeof SHARE_TTLS)[number]

const HOUR = 3_600_000
export const SHARE_TTL_MS: Record<ShareTtl, number> = { '1h': HOUR, '1d': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR }
export const SHARE_TTL_LABEL: Record<ShareTtl, string> = { '1h': '1 hour', '1d': '1 day', '7d': '7 days', '30d': '30 days' }

/** Live links per server: each holds a page on disk, so the count is capped. */
export const SHARE_MAX = 200

// 32 random bytes, base64url: unguessable, and the only thing that opens the page.
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

export interface ShareLink {
  id: string // names the link for Revoke; never opens the page
  token: string
  chatId: string
  item: string | null // the agent message whose reply is shared; null = the whole chat
  steps: boolean
  title: string // the chat's title when shared
  createdAt: number
  expiresAt: number
}

export interface ShareCreate {
  item: string | null
  steps: boolean
  timeZone: string | null
  ttl: ShareTtl
}

export function isShareTtl(v: unknown): v is ShareTtl {
  return typeof v === 'string' && (SHARE_TTLS as readonly string[]).includes(v)
}

export function isShareToken(v: string): boolean {
  return TOKEN_RE.test(v)
}

/** The token a /share/ path names, or null. */
export function parseSharePath(pathname: string): string | null {
  if (!pathname.startsWith(SHARE_ROUTE)) return null
  const t = pathname.slice(SHARE_ROUTE.length)
  return isShareToken(t) ? t : null
}

export function shareUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}${SHARE_ROUTE}${token}`
}

export function isShareLink(v: unknown): v is ShareLink {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    typeof s.token === 'string' &&
    isShareToken(s.token) &&
    typeof s.chatId === 'string' &&
    (s.item === null || typeof s.item === 'string') &&
    typeof s.steps === 'boolean' &&
    typeof s.title === 'string' &&
    typeof s.createdAt === 'number' &&
    typeof s.expiresAt === 'number'
  )
}

/** "Expires in 3 hours" style text for a live link; "Expired" once past. */
export function expiresIn(expiresAt: number, now: number): string {
  const left = expiresAt - now
  if (left <= 0) return 'Expired'
  const min = Math.ceil(left / 60_000)
  if (min < 60) return `Expires in ${min} minute${min === 1 ? '' : 's'}`
  const h = Math.round(left / HOUR)
  if (h < 48) return `Expires in ${h} hour${h === 1 ? '' : 's'}`
  const d = Math.round(left / (24 * HOUR))
  return `Expires in ${d} days`
}
