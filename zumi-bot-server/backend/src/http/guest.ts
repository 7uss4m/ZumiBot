import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocketServer } from 'ws'
import { guestCookieName, GUEST_PAGE, INVITE_GONE_TEXT, INVITE_ROUTE, parseInvitePath, type Invite } from '@zumibot/shared/invite'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import { isShareToken } from '@zumibot/shared/share'
import { clientIp, parseCookieAll } from '../auth/guard'
import { createLimiter, type Limiter } from '../auth/rateLimit'
import type { GuestHub } from '../rpc/guestHub'
import { serveStatic } from './static'

export interface GuestRoutes {
  /** The live invite a token opens, or null (InviteStore.byToken). */
  invite(token: string): Invite | null
  hub: Pick<GuestHub, 'attach'>
  /** dist/web: serves guest.html and its assets. */
  webDir: string
  /** The gate's Origin check in upgrade mode (`gate.originOk(req, { upgrade: true })`). */
  originOk(req: IncomingMessage): Promise<boolean>
  /** Throttle for failed /invite/ lookups; default is one per GuestRoutes. */
  limiter?: Limiter
  /** The server's origin is https: the cookie is then `__Host-cb_guest`. Default false. */
  secure?: boolean
}

const GONE = INVITE_GONE_TEXT + '\n'
const ASSETS = '/assets/'
const GUEST_ASSETS = GUEST_PAGE + ASSETS

// On every guest page and answer except the bundle files (see ROBOTS): the cookie is the key, so nothing may cache, index or leak it through a referrer.
const COMMON = {
  'Cache-Control': 'no-store, private',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
}

// Hashed bundle files keep their long caching; the page itself is no-store like the rest.
const ROBOTS = { 'X-Robots-Tag': COMMON['X-Robots-Tag'] }

const limiters = new WeakMap<GuestRoutes, Limiter>()
const limiterOf = (r: GuestRoutes): Limiter => {
  const l = r.limiter ?? limiters.get(r) ?? createLimiter({ now: Date.now })
  limiters.set(r, l)
  return l
}

// A throwing store means no access.
function lookup(r: GuestRoutes, token: string): Invite | null {
  try {
    return r.invite(token)
  } catch {
    return null
  }
}

/**
 * The live invite a guest cookie names, or null. Every guest cookie value is tried, shape first, so a planted bad one ahead
 * of the real one cannot lock the guest out. Checked per request, so a revoke bites on the next one.
 */
function guestOf(req: IncomingMessage, r: GuestRoutes): Invite | null {
  for (const t of parseCookieAll(req.headers.cookie, guestCookieName(r.secure === true))) {
    if (!isShareToken(t)) continue // byToken only ever sees a well-formed token
    const inv = lookup(r, t)
    if (inv !== null) return inv
  }
  return null
}

function plain(req: IncomingMessage, res: ServerResponse, status: number, text: string, extra: Record<string, string> = {}): void {
  const body = Buffer.from(text, 'utf8')
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, ...COMMON, ...extra })
  res.end(req.method === 'HEAD' ? undefined : body)
}

function invitePage(req: IncomingMessage, res: ServerResponse, r: GuestRoutes, pathname: string): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0, ...COMMON })
    res.end()
    return
  }
  const limiter = limiterOf(r)
  const ip = clientIp(req)
  // Before the lookup, so a limited address cannot test one more guess, not even the right one.
  const gate = limiter.check(ip)
  if (!gate.allowed)
    return plain(req, res, 429, 'Too many attempts. Try again later.\n', { 'Retry-After': String(Math.ceil(gate.retryAfterMs / 1000)) })
  const token = parseInvitePath(pathname)
  const inv = token === null ? null : lookup(r, token)
  if (token === null || inv === null) {
    limiter.fail(ip) // malformed paths count too: they are the same guessing
    return plain(req, res, 404, GONE)
  }
  // A good link is not "succeed": that would wipe the failures of a shared address.
  const maxAge = Math.max(1, Math.floor((inv.expiresAt - Date.now()) / 1000))
  res.writeHead(302, {
    Location: GUEST_PAGE,
    'Set-Cookie': `${guestCookieName(r.secure === true)}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
    'Content-Length': 0,
    ...COMMON
  })
  res.end()
}

/**
 * /invite/<token>, /guest and the guest bundle, before the gate. true = handled. Only GET/HEAD reaches a file; anything
 * without a live guest cookie is the same plain 404, never the sign-in page.
 */
export async function serveGuest(req: IncomingMessage, res: ServerResponse, r: GuestRoutes, pathname: string): Promise<boolean> {
  if (pathname === INVITE_ROUTE.slice(0, -1) || pathname.startsWith(INVITE_ROUTE)) {
    invitePage(req, res, r, pathname)
    return true
  }
  const read = req.method === 'GET' || req.method === 'HEAD'
  // The guest page asks for /assets/<hash>.js like the main app does, and that path is behind the owner's gate: a guest
  // cookie gets the same public bundle files, nothing else. Anyone else carries on to the gate as before.
  if (pathname.startsWith(ASSETS)) {
    if (!read || guestOf(req, r) === null) return false
    await serveFile(req, res, r, pathname, ROBOTS)
    return true
  }
  if (pathname !== GUEST_PAGE && !pathname.startsWith(GUEST_PAGE + '/')) return false
  if (!read) {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0, ...COMMON })
    res.end()
    return true
  }
  if (guestOf(req, r) === null) {
    plain(req, res, 404, GONE)
    return true
  }
  if (pathname === GUEST_PAGE) await serveFile(req, res, r, '/guest.html', COMMON)
  else if (pathname.startsWith(GUEST_ASSETS)) await serveFile(req, res, r, pathname.slice(GUEST_PAGE.length), ROBOTS)
  else plain(req, res, 404, GONE) // /guest/, /guest/ws as a plain GET, anything else
  return true
}

// serveStatic reads req.url, so point it at the file; fallback off, so a missing file is a 404 and never the owner's index.
async function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  r: GuestRoutes,
  path: string,
  headers: Record<string, string>
): Promise<void> {
  req.url = path
  await serveStatic(req, res, r.webDir, { fallback: false, headers })
}

/** The /guest/ws handshake: our own Origin and a live guest cookie, else finish it and close with CLOSE_SIGNED_OUT as /ws does. */
export async function guestUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  r: GuestRoutes,
  wss: WebSocketServer
): Promise<void> {
  const inv = guestOf(req, r)
  const id = inv?.id
  const ok = id !== undefined && (await r.originOk(req))
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (ok) r.hub.attach(ws, id)
    else ws.close(CLOSE_SIGNED_OUT)
  })
}
