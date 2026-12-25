import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import type { Duplex } from 'node:stream'
import {
  PREVIEW_BLOCKED_TEXT,
  PREVIEW_DOWN_TEXT,
  PREVIEW_ENDED_TEXT,
  PREVIEW_LIMITS,
  isPublicBlockedPath,
  type parsePreviewHost
} from '@zumibot/shared/preview'
import { GUEST_COOKIE } from '@zumibot/shared/invite'
import { clientIp, LOCAL_COOKIE, parseCookies, SESSION_COOKIE } from '../auth/guard'
import type { Limiter } from '../auth/rateLimit'
import type { Preview, PreviewService, PublicLink } from '../core/previews/previewService'

/*
 * The proxy on a preview's own origin. A request reaches here by its Host, before ZumiBot's routes and gate, so it
 * never gets ZumiBot's security headers or cookies: the dev app's own headers pass through apart from the rewrites below.
 * The upstream is always the loopback address and port a scan found for that preview, never anything from the request.
 */

export interface PreviewHttp {
  previews: PreviewService
  /** This request's Host, already known to name a preview host. */
  host: Exclude<ReturnType<typeof parsePreviewHost>, null>
  tunnel?: boolean
  secure: boolean
  limiter: Limiter
}

const COOKIE_MAX_AGE_S = PREVIEW_LIMITS.cookieMs / 1000
const MAX_FORM_BYTES = 4096
const TOKEN_RE = /^[A-Za-z0-9_-]{1,64}$/
const HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade'
]
const DEV_COOKIE_BLOCK = /^(?:__host-)?(?:cb_|zumi_)|^__host-zumi/i
const ZUMI_COOKIE = /^(?:__Host-)?(?:cb_|zumi_pv)/

const plain = (res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void => {
  res
    .writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...extra })
    .end(body)
}
const ended = (res: ServerResponse): void => plain(res, 404, PREVIEW_ENDED_TEXT)

/** The public origin, from the Host header that already parsed as a preview host (so a safe charset). */
function publicHost(req: IncomingMessage): string {
  const h = String(req.headers.host ?? '')
  return /^[a-z0-9.:[\]-]{1,300}$/i.test(h) ? h : 'invalid.invalid'
}

function cookieName(ctx: PreviewHttp): string {
  if (ctx.host.kind === 'slot') return `zumi_pv_${ctx.host.slot}`
  return ctx.secure ? '__Host-zumi_pv' : 'zumi_pv'
}

function setCookie(ctx: PreviewHttp, value: string): string {
  return `${cookieName(ctx)}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_S}${ctx.secure ? '; Secure' : ''}`
}

const redirectHome = (res: ServerResponse, cookie: string): void => {
  res.writeHead(303, { Location: '/', 'Set-Cookie': cookie, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).end()
}

function passwordPage(token: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Password</title><style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f6f6;color:#222}form{background:#fff;padding:24px;border-radius:12px;box-shadow:0 1px 8px #0002;display:grid;gap:12px;min-width:260px}input,button{font:inherit;padding:10px;border-radius:8px;border:1px solid #bbb}button{background:#222;color:#fff;border-color:#222;cursor:pointer}</style></head><body><form method="post" action="/__zumi/open/${token}"><label for="p">This preview needs a password</label><input id="p" name="password" type="password" autocomplete="off" autofocus required><button type="submit">Open</button></form></body></html>`
}

/** Urlencoded `password=` only, small: anything bigger is not a password form. */
function readPassword(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = []
    let n = 0
    let over = false
    req.on('data', (b: Buffer) => {
      n += b.length
      if (n > MAX_FORM_BYTES) {
        if (!over) resolve(null)
        over = true
        return
      }
      parts.push(b)
    })
    req.on('end', () => !over && resolve(new URLSearchParams(Buffer.concat(parts).toString()).get('password') ?? ''))
    req.on('error', () => !over && resolve(null))
  })
}

/** Drop every ZumiBot cookie; the rest go to the dev app untouched. */
function stripCookies(raw: string | string[] | undefined): string | null {
  const kept: string[] = []
  for (const part of String(raw ?? '').split(';')) {
    const name = part.split('=')[0]?.trim() ?? ''
    if (!name || name === SESSION_COOKIE || name === LOCAL_COOKIE || name === GUEST_COOKIE || ZUMI_COOKIE.test(name)) continue
    kept.push(part.trim())
  }
  return kept.length ? kept.join('; ') : null
}

function namedInConnection(h: IncomingHttpHeaders): Set<string> {
  const out = new Set<string>()
  for (const v of [h.connection].flat()) for (const t of String(v ?? '').split(',')) if (t.trim()) out.add(t.trim().toLowerCase())
  return out
}

function upstreamHeaders(req: IncomingMessage, port: number, ctx: PreviewHttp, upgrade: boolean): Record<string, string | string[]> {
  const extra = namedInConnection(req.headers)
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (
      v === undefined ||
      HOP.includes(k) ||
      extra.has(k) ||
      k === 'authorization' ||
      k === 'cookie' ||
      k === 'host' ||
      k === 'forwarded' ||
      k.startsWith('x-forwarded-')
    )
      continue
    out[k] = v
  }
  const pub = publicHost(req)
  const proto = ctx.secure ? 'https' : 'http'
  out.host = `localhost:${port}`
  out['x-forwarded-host'] = pub
  out['x-forwarded-proto'] = proto
  const cookie = stripCookies(req.headers.cookie)
  if (cookie) out.cookie = cookie
  if (upgrade) {
    out.connection = 'Upgrade'
    out.upgrade = String(req.headers.upgrade ?? 'websocket')
    if (req.headers.origin === `${proto}://${pub}`) out.origin = `http://localhost:${port}`
  }
  return out
}

function locationFor(loc: string, port: number, origin: string): string {
  for (const base of [`http://localhost:${port}`, `http://127.0.0.1:${port}`]) {
    if (loc.startsWith(base) && (loc.length === base.length || '/?#'.includes(loc[base.length]!))) return origin + loc.slice(base.length)
  }
  return loc
}

function responseHeaders(up: IncomingMessage, port: number, origin: string, clearSiteData: boolean): Record<string, string | string[]> {
  const extra = namedInConnection(up.headers)
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(up.headers)) {
    if (v === undefined || HOP.includes(k) || extra.has(k) || k === 'set-cookie') continue
    out[k] = v
  }
  const cookies = (up.headers['set-cookie'] ?? []).filter((c) => {
    const name = c.split('=')[0]?.trim() ?? ''
    return !/;\s*domain\s*=/i.test(c) && !DEV_COOKIE_BLOCK.test(name)
  })
  if (cookies.length) out['set-cookie'] = cookies
  if (typeof out.location === 'string') out.location = locationFor(out.location, port, origin)
  out['x-robots-tag'] = 'noindex'
  if (clearSiteData) out['clear-site-data'] = '"cache", "cookies", "storage"'
  return out
}

type Hit = { preview: Preview; link: PublicLink | null }

/** True when this request holds a valid cookie for the host. */
async function authed(req: IncomingMessage, ctx: PreviewHttp): Promise<boolean> {
  const v = parseCookies(req.headers.cookie).get(cookieName(ctx))
  return !!v && (await ctx.previews.checkCookie(ctx.host, v))
}

async function openPublic(req: IncomingMessage, res: ServerResponse, ctx: PreviewHttp, hit: Hit, token: string): Promise<void> {
  const ip = ctx.tunnel ? String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? 'unknown') : clientIp(req)
  if (!ctx.limiter.check(ip).allowed) return tooMany(res, ctx.limiter.check(ip).retryAfterMs)
  let password: string | null = null
  if (req.method === 'POST') {
    password = await readPassword(req)
    if (password === null) {
      res.writeHead(413, { Connection: 'close', 'Cache-Control': 'no-store' }).end(() => req.destroy())
      return
    }
  } else if (req.method !== 'GET') {
    return ended(res)
  }
  const r = TOKEN_RE.test(token) ? await ctx.previews.openPublic(ctx.host, token, password) : 'bad'
  if (r === 'ok' && hit.link) {
    ctx.limiter.succeed(ip)
    return redirectHome(res, setCookie(ctx, ctx.previews.cookieForLink(hit.link.id)))
  }
  if (r === 'password' && TOKEN_RE.test(token)) {
    res
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"
      })
      .end(passwordPage(token))
    return
  }
  // A bad token and a wrong password look the same, and both count.
  ctx.limiter.fail(ip)
  // The request was allowed on entry, so a block now is this failure tripping it: once per lockout, as later ones 429 above.
  if (!ctx.limiter.check(ip).allowed) ctx.previews.noteLockout(hit.preview.id)
  ended(res)
}

function tooMany(res: ServerResponse, retryAfterMs: number): void {
  plain(res, 429, 'Too many attempts. Try again later.', { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) })
}

function proxy(req: IncomingMessage, res: ServerResponse, ctx: PreviewHttp, hit: Hit): void {
  const t = ctx.previews.target(hit.preview.id)
  if (!t) return plain(res, 502, PREVIEW_DOWN_TEXT)
  const origin = `${ctx.secure ? 'https' : 'http'}://${publicHost(req)}`
  const up = httpRequest({
    host: t.address,
    port: t.port,
    method: req.method,
    path: req.url,
    headers: upstreamHeaders(req, t.port, ctx, false),
    agent: false
  })
  up.on('response', (ur) => {
    const clear = ctx.previews.takeClearSiteData(hit.link ?? hit.preview)
    res.writeHead(ur.statusCode ?? 502, ur.statusMessage, responseHeaders(ur, t.port, origin, clear))
    ur.on('error', () => res.destroy())
    ur.pipe(res)
  })
  up.on('error', () => {
    if (res.headersSent) res.destroy()
    else plain(res, 502, PREVIEW_DOWN_TEXT)
  })
  res.on('close', () => up.destroy())
  req.pipe(up)
}

export async function servePreview(req: IncomingMessage, res: ServerResponse, ctx: PreviewHttp): Promise<void> {
  try {
    if (!req.url?.startsWith('/')) return plain(res, 400, 'Bad request target')
    const hit = ctx.previews.byHost(ctx.host)
    if (!hit) return ended(res)
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/__zumi/enter' && req.method === 'GET' && !hit.link) {
      const code = url.searchParams.get('code')
      const cookie = code ? ctx.previews.redeemCode(hit.preview.id, code) : null
      return cookie ? redirectHome(res, setCookie(ctx, cookie)) : ended(res)
    }
    const open = /^\/__zumi\/open\/([^/]+)\/?$/.exec(url.pathname)
    if (open) return await openPublic(req, res, ctx, hit, open[1]!)
    if (!(await authed(req, ctx))) return ended(res)
    if (hit.link && isPublicBlockedPath(req.url ?? '/')) return plain(res, 403, PREVIEW_BLOCKED_TEXT)
    proxy(req, res, ctx, hit)
  } catch {
    if (res.headersSent) res.destroy()
    else ended(res)
  }
}

const refuse = (socket: Duplex, line: string): void => {
  socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

export async function upgradePreview(req: IncomingMessage, socket: Duplex, head: Buffer, ctx: PreviewHttp): Promise<void> {
  let upSock: net.Socket | undefined
  let unregister: (() => void) | undefined
  const close = (): void => {
    unregister?.()
    upSock?.destroy()
    socket.destroy()
  }
  socket.on('error', close)
  socket.on('close', close)
  try {
    if (!req.url?.startsWith('/')) return refuse(socket, '400 Bad Request')
    const hit = ctx.previews.byHost(ctx.host)
    if (!hit || !(await authed(req, ctx))) return refuse(socket, '404 Not Found')
    if (socket.destroyed) return
    if (hit.link && isPublicBlockedPath(req.url ?? '/')) return refuse(socket, '403 Forbidden')
    const t = ctx.previews.target(hit.preview.id)
    if (!t) return refuse(socket, '502 Bad Gateway')
    const headers = upstreamHeaders(req, t.port, ctx, true)
    const upstream = net.connect({ host: t.address, port: t.port })
    upSock = upstream
    upstream.on('error', close)
    upstream.on('close', close)
    upstream.setTimeout(10_000, close)
    unregister =
      ctx.previews.trackUpgrade(ctx.host, parseCookies(req.headers.cookie).get(cookieName(ctx)) ?? '', socket, upstream) ?? undefined
    if (!unregister) return close()
    upstream.on('connect', () => {
      upstream.setTimeout(0)
      if (socket.destroyed || upstream.destroyed) return close()
      let out = `${req.method} ${req.url} HTTP/1.1\r\n`
      for (const [k, v] of Object.entries(headers)) for (const x of [v].flat()) out += `${k}: ${x}\r\n`
      upstream.write(out + '\r\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream)
      upstream.pipe(socket)
    })
  } catch {
    close()
    refuse(socket, '404 Not Found')
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** Caddy's on-demand TLS ask: only the local Caddy may ask, and only a live label gets a certificate. */
export function serveTlsAsk(req: IncomingMessage, res: ServerResponse, previews: PreviewService): void {
  // A forwarded request came from a proxy, so its peer being loopback says nothing about the real caller.
  if (!LOOPBACK.has(req.socket.remoteAddress ?? '') || req.headers['x-forwarded-for'] !== undefined) {
    res.writeHead(403).end()
    return
  }
  const domain = new URL(req.url ?? '/', 'http://x').searchParams.get('domain')
  res.writeHead(domain && previews.tlsAsk(domain) ? 200 : 404).end()
}
