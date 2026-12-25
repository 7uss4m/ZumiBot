import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocketServer } from 'ws'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import {
  EXTENSION_ORIGIN,
  PANEL_ENTER,
  PANEL_ENTER_SCRIPT,
  PANEL_PAGE,
  PANEL_PROTOCOL,
  PANEL_TICKET,
  panelCookieName
} from '@zumibot/shared/webPanel'
import { clientIp, parseCookieAll } from '../auth/guard'
import type { Limiter } from '../auth/rateLimit'
import { PANEL_SESSION_MS, type PanelAccess } from '../core/webpick/panelAccess'
import type { PanelHub } from '../rpc/panelHub'
import { readBody } from './body'
import { SECURITY_HEADERS, sendJson } from './headers'
import { serveStatic } from './static'

export interface PanelRoutes {
  access: Pick<PanelAccess, 'redeem' | 'browserOf' | 'ticket' | 'takeTicket'>
  hub(): Pick<PanelHub, 'attach'>
  webDir: string
  /** The gate's Origin check in upgrade mode: a request with no Origin fails too. */
  originOk(req: IncomingMessage): Promise<boolean>
  /** Its own instance, never the login one. */
  limiter: Limiter
  secure(): boolean
}

const ASSETS = '/assets/'
// index.html links these; behind the gate each would send the panel's browser to the sign-in page.
const PAGE_FILES = new Set(['/manifest.webmanifest', '/favicon.png'])
const NO_STORE = { 'Cache-Control': 'no-store, private' }
const ENTER_BYTES = 1024

/** The panel's session: every cookie value of that name is tried, so a planted bad one cannot lock the panel out. */
export function panelSession(req: IncomingMessage, r: Pick<PanelRoutes, 'access' | 'secure'>): string | null {
  for (const v of parseCookieAll(req.headers.cookie, panelCookieName(r.secure()))) if (r.access.browserOf(v) !== null) return v
  return null
}

// What a chat in the panel asks for by address. Everything else under /api/ stays the owner's.
const READS = ['/api/attachments/', '/api/browser-shots/', '/api/media/']
export const panelMayCall = (method: string, path: string): boolean =>
  method === 'GET' || method === 'HEAD' ? READS.some((p) => path.startsWith(p)) : method === 'POST' && path === '/api/attachments/stage'

// Asks the shell around it for a code, trades it for the cookie and opens the panel. No data, so it needs no session.
const ENTER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ZumiBot</title><style>:root{color-scheme:light dark}body{font:14px system-ui,sans-serif;margin:24px;opacity:.75}</style></head><body><p id="s" role="status">Connecting…</p><script src="${PANEL_ENTER_SCRIPT}"></script></body></html>`
const ENTER_JS = `(() => {
  const shell = ${JSON.stringify(EXTENSION_ORIGIN)}
  const say = (t) => { document.getElementById('s').textContent = t }
  if (parent === window) return say('Open this from the ZumiBot extension in Chrome.')
  if (new URLSearchParams(location.search).has('entered')) return say('Chrome did not keep the sign-in. Disconnect and connect the extension again.')
  addEventListener('message', async (e) => {
    if (e.origin !== shell || e.source !== parent || !e.data || e.data.type !== 'code') return
    const res = await fetch(${JSON.stringify(PANEL_ENTER)}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: e.data.code })
    }).catch(() => null)
    if (res && res.ok) location.replace(${JSON.stringify(PANEL_PAGE + '?entered=1')})
    else say('ZumiBot could not be opened. Close this panel and open it again.')
  })
  parent.postMessage({ type: 'code' }, shell)
})()
`

/** Only our extension may frame the panel, and only the panel. X-Frame-Options cannot name an extension, so it goes. */
function framed(res: ServerResponse): void {
  res.removeHeader('X-Frame-Options')
  res.setHeader(
    'Content-Security-Policy',
    SECURITY_HEADERS['Content-Security-Policy']!.replace("frame-ancestors 'self'", `frame-ancestors ${EXTENSION_ORIGIN}`)
  )
}

function text(req: IncomingMessage, res: ServerResponse, type: string, body: string): void {
  res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Content-Length': Buffer.byteLength(body), ...NO_STORE })
  res.end(req.method === 'HEAD' ? undefined : body)
}

/** `/panel*` and, for a panel session, the bundle's files. Before the gate: the panel's cookie is not a session. True = handled. */
export async function servePanel(req: IncomingMessage, res: ServerResponse, r: PanelRoutes, pathname: string): Promise<boolean> {
  const read = req.method === 'GET' || req.method === 'HEAD'
  if (pathname.startsWith(ASSETS) || PAGE_FILES.has(pathname)) {
    if (!read || panelSession(req, r) === null) return false
    await serveStatic(req, res, r.webDir, { fallback: false })
    return true
  }
  if (pathname !== PANEL_PAGE && !pathname.startsWith(PANEL_PAGE + '/')) return false
  const route = `${read ? 'GET' : req.method} ${pathname}`
  if (route === `GET ${PANEL_PAGE}`) {
    framed(res)
    if (panelSession(req, r) === null) text(req, res, 'text/html', ENTER_HTML)
    else {
      req.url = '/index.html'
      await serveStatic(req, res, r.webDir, { fallback: false, headers: NO_STORE })
    }
  } else if (route === `GET ${PANEL_ENTER_SCRIPT}`) text(req, res, 'text/javascript', ENTER_JS)
  else if (route === `POST ${PANEL_ENTER}`) await enter(req, res, r)
  else if (route === `POST ${PANEL_TICKET}`) {
    if (!(await r.originOk(req))) sendJson(res, 403, { error: 'Bad origin' }, NO_STORE)
    else {
      const ticket = r.access.ticket(panelSession(req, r))
      if (ticket === null) sendJson(res, 401, { error: 'Unauthorized' }, NO_STORE)
      else sendJson(res, 200, { ticket }, NO_STORE)
    }
  } else sendJson(res, 404, { error: 'Not found' }, NO_STORE)
  return true
}

async function enter(req: IncomingMessage, res: ServerResponse, r: PanelRoutes): Promise<void> {
  // First: another site's calls must not count as failures and lock the user's own panel out.
  if (!(await r.originOk(req))) return sendJson(res, 403, { error: 'Bad origin' }, NO_STORE)
  const ip = clientIp(req)
  const { allowed, retryAfterMs } = r.limiter.check(ip)
  if (!allowed) return sendJson(res, 429, { error: 'Too many' }, { ...NO_STORE, 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) })
  const raw = await readBody(req, ENTER_BYTES)
  let code: unknown = null
  try {
    code = (JSON.parse(raw?.toString('utf8') ?? 'null') as { code?: unknown } | null)?.code
  } catch {
    // Refused below.
  }
  const session = r.access.redeem(code)
  if (session === null) {
    r.limiter.fail(ip)
    return sendJson(res, 401, { error: 'Unauthorized' }, NO_STORE)
  }
  const secure = r.secure()
  const cookie = `${panelCookieName(secure)}=${session}; Path=/; HttpOnly;${secure ? ' Secure;' : ''} SameSite=Lax; Max-Age=${PANEL_SESSION_MS / 1000}`
  res.writeHead(204, { 'Set-Cookie': cookie, ...NO_STORE })
  res.end()
}

/** The /panel/ws handshake: our own Origin and a fresh ticket, offered as a subprotocol so that it is in no address or log. */
export async function panelUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  r: PanelRoutes,
  wss: WebSocketServer
): Promise<void> {
  const [protocol, ticket] = String(req.headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .map((s) => s.trim())
  const browserId = protocol === PANEL_PROTOCOL && (await r.originOk(req)) ? r.access.takeTicket(ticket) : null
  // Only the first is answered: the ticket must not come back in a header.
  req.headers['sec-websocket-protocol'] = PANEL_PROTOCOL
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (browserId !== null) r.hub().attach(ws, browserId)
    else ws.close(CLOSE_SIGNED_OUT)
  })
}
