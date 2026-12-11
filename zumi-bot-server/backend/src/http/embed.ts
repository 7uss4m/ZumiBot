import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { EMBED_COPY, EMBED_DEFAULTS, isPublicKey, isVisitorId } from '@zumibot/shared/embeds'
import type { EmbedService } from '../core/embeds/embedService'
import { readBody } from './body'
import { sendJson, streamFile } from './headers'

export interface EmbedHandlerDeps {
  service: Pick<EmbedService, 'allows' | 'config' | 'icon' | 'post' | 'history' | 'subscribe' | 'askHuman'>
  /** Only a server with a public address serves visitors: every route is a plain 404 in Local mode. */
  mode: 'vps' | 'local'
  /** The caller's address for the per-IP limit: sign-in's `clientIp` (the proxy's rightmost X-Forwarded-For). */
  clientIp(req: IncomingMessage): string | null
  /** Where the built widget (`embed.js`) lives. Nothing else is ever served from it. */
  webDir: string
  /** Test hooks: the keep-alive comment's period, and how long a body may take to arrive. */
  pingMs?: number
  bodyMs?: number
}

export const EMBED_SCRIPT = '/embed.js'
export const EMBED_PREFIX = '/api/embed/'
const PING_MS = 25_000
/** A visitor's body is at most 8 KB: it has this long to arrive, or the socket is not held for it (the server's own limit is minutes). */
const BODY_MS = 10_000
/** Streams one address may hold open, and the server in all: a stream is a socket the caller does not pay for. */
const STREAMS_PER_IP = 10
const STREAMS_TOTAL = 2000
/** A client that stops reading is cut off once this much is waiting for it. */
const STREAM_BACKLOG = 256 * 1024
const CLIENT_ID_MAX = 64

// Every error body is one of these: nothing a visitor sent, or a store said, comes back in an answer.
const ERR = {
  badRequest: { error: 'Bad request' },
  tooLarge: { error: 'Too large' },
  timeout: { error: 'Timeout' },
  notFound: { error: 'Not found' },
  tooMany: { error: 'Too many' },
  server: { error: 'Server error' }
} as const

const GET_ROUTES = new Set(['config', 'icon', 'history', 'stream'])
const POST_ROUTES = new Set(['messages', 'human'])

/** A well-formed origin (the browser sends exactly this form), so what is echoed back is never free text. */
function wellFormedOrigin(o: string): boolean {
  try {
    const u = new URL(o)
    return u.origin === o && (u.protocol === 'https:' || u.protocol === 'http:')
  } catch {
    return false
  }
}

const cors = (origin: string): Record<string, string> => ({
  'Access-Control-Allow-Origin': origin,
  Vary: 'Origin',
  'Access-Control-Allow-Methods': 'GET, POST',
  'Access-Control-Allow-Headers': 'Content-Type'
})

/**
 * The public routes of a website embed: `/embed.js` and `/api/embed/*`. Called by the server before the session gate, with the
 * whole request path. Anonymous internet callers: no cookie is read or set, the embed's key and the page's Origin are the only
 * checks (the service makes them), and a call with the wrong shape, origin or key says nothing about why.
 */
export function createEmbedHandler(d: EmbedHandlerDeps): (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void> {
  const streams = new Map<string, number>()
  let streamsOpen = 0

  function reply(
    res: ServerResponse,
    status: number,
    body: unknown,
    origin: string | null = null,
    extra: Record<string, string> = {}
  ): void {
    sendJson(res, status, body, { 'Cache-Control': 'no-store', ...(origin === null ? {} : cors(origin)), ...extra })
  }
  // No CORS header: a caller from an origin the key does not list learns nothing, not even that the key exists.
  const notFound = (res: ServerResponse): void => reply(res, 404, ERR.notFound)

  /** The JSON object of a POST, or null once the answer was sent. */
  async function readJson(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
    const declared = Number(req.headers['content-length'])
    // Connection: close, so an oversized body is not read; the socket goes down after the answer.
    if (Number.isFinite(declared) && declared > EMBED_DEFAULTS.bodyMax) {
      reply(res, 413, ERR.tooLarge, null, { Connection: 'close' })
      return null
    }
    // Local to these routes: others (backup uploads) need long bodies, so the server's own timeout stays.
    const read = readBody(req, EMBED_DEFAULTS.bodyMax)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), d.bodyMs ?? BODY_MS)
    })
    let raw: Buffer | null | 'late'
    try {
      raw = await Promise.race([read, late])
    } finally {
      clearTimeout(timer)
      // The loser must not become an unhandled rejection once the request is destroyed.
      read.catch(() => undefined)
    }
    if (raw === 'late') {
      if (!res.headersSent) reply(res, 408, ERR.timeout, null, { Connection: 'close' })
      res.once('finish', () => req.destroy())
      return null
    }
    if (raw === null) {
      reply(res, 413, ERR.tooLarge)
      return null
    }
    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw.toString('utf8'))
    } catch {
      parsed = null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      reply(res, 400, ERR.badRequest)
      return null
    }
    return parsed as Record<string, unknown>
  }

  async function script(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(res)
    // One fixed name: the request path never reaches the file system.
    const file = join(d.webDir, 'embed.js')
    const size = await stat(file).then(
      (s) => (s.isFile() ? s.size : null),
      () => null
    )
    if (size === null) return notFound(res)
    res.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Content-Length': size,
      'Cache-Control': 'public, max-age=300',
      // Any site may load it; it does nothing until `config` passes for that site's origin.
      'Cross-Origin-Resource-Policy': 'cross-origin'
    })
    if (req.method === 'HEAD') return void res.end()
    streamFile(res, file)
  }

  async function preflight(res: ServerResponse, route: string, origin: string, k: string | null): Promise<void> {
    if (!GET_ROUTES.has(route) && !POST_ROUTES.has(route)) return notFound(res)
    // A POST names its key in the body, which a preflight does not carry: a key in the query is checked, without one only the
    // origin's form is. This grants nothing: the call itself is checked again.
    const ok = k !== null ? isPublicKey(k) && (await d.service.config(k, origin)) !== null : wellFormedOrigin(origin)
    if (!ok) return notFound(res)
    res.writeHead(204, { ...cors(origin), 'Access-Control-Max-Age': '600', 'Content-Length': 0 })
    res.end()
  }

  async function config(res: ServerResponse, k: string, origin: string): Promise<void> {
    const cfg = isPublicKey(k) ? await d.service.config(k, origin) : null
    if (!cfg) return notFound(res)
    reply(res, 200, cfg, origin)
  }

  async function icon(res: ServerResponse, k: string, origin: string): Promise<void> {
    const svg = isPublicKey(k) ? await d.service.icon(k, origin) : null
    if (svg === null) return notFound(res)
    const body = Buffer.from(svg, 'utf8')
    res.writeHead(200, {
      ...cors(origin),
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Length': body.length,
      // An image for an <img> on another site, and nothing else: no sniffing, no loading anything if it is opened on its own.
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'public, max-age=300'
    })
    res.end(body)
  }

  async function history(res: ServerResponse, k: string, visitorId: string, origin: string): Promise<void> {
    if (!isPublicKey(k)) return notFound(res)
    if (!isVisitorId(visitorId)) return reply(res, 400, ERR.badRequest)
    const items = await d.service.history(k, visitorId, origin)
    if (!items) return notFound(res)
    reply(res, 200, { items }, origin)
  }

  function stream(req: IncomingMessage, res: ServerResponse, k: string, visitorId: string, origin: string): void {
    if (!isPublicKey(k)) return notFound(res)
    if (!isVisitorId(visitorId)) return reply(res, 400, ERR.badRequest)
    const ip = d.clientIp(req) ?? 'unknown'
    if (streamsOpen >= STREAMS_TOTAL || (streams.get(ip) ?? 0) >= STREAMS_PER_IP) {
      // CORS only once the key and origin are known good, so the widget can read the 429 and stop retrying (a visitor behind a shared
      // address would otherwise see a network error and the widget would reconnect for ever); anyone else learns nothing.
      return d.service.allows(k, origin) ? reply(res, 429, ERR.tooMany, origin) : notFound(res)
    }

    let timer: NodeJS.Timeout | null = null
    let off: (() => void) | null = null
    let ended = false
    const write = (chunk: string): void => {
      if (res.writableEnded || res.destroyed) return
      if (res.writableLength > STREAM_BACKLOG) return void res.destroy()
      res.write(chunk)
    }
    // Events arrive after this function returns (the service chains them), so the headers below are always first.
    off = d.service.subscribe(k, visitorId, origin, (e) => {
      if (e.type === 'item') return write(`event: item\ndata: ${JSON.stringify(e.item)}\n\n`)
      write(`event: ${e.type}\ndata: {}\n\n`)
      if (e.type === 'closed') res.end()
    })
    if (!off) return notFound(res)

    streams.set(ip, (streams.get(ip) ?? 0) + 1)
    streamsOpen++
    const cleanup = (): void => {
      if (ended) return
      ended = true
      if (timer) clearInterval(timer)
      off?.()
      streamsOpen--
      const left = (streams.get(ip) ?? 1) - 1
      if (left <= 0) streams.delete(ip)
      else streams.set(ip, left)
    }
    res.on('close', cleanup)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      // A proxy in front must not hold the events back.
      'X-Accel-Buffering': 'no',
      ...cors(origin)
    })
    res.write('retry: 3000\n\n')
    timer = setInterval(() => write(': ping\n\n'), d.pingMs ?? PING_MS)
    timer.unref()
  }

  async function messages(req: IncomingMessage, res: ServerResponse, origin: string): Promise<void> {
    const body = await readJson(req, res)
    if (!body) return
    if (!isPublicKey(body.k)) return notFound(res)
    if (!isVisitorId(body.visitorId)) return reply(res, 400, ERR.badRequest)
    if (typeof body.text !== 'string') return reply(res, 400, ERR.badRequest)
    const clientId = body.clientId ?? ''
    if (typeof clientId !== 'string' || clientId.length > CLIENT_ID_MAX) return reply(res, 400, ERR.badRequest)
    const out = await d.service.post({
      key: body.k,
      visitorId: body.visitorId,
      text: body.text,
      clientId,
      ip: d.clientIp(req),
      origin
    })
    if (out.status === 202) return reply(res, 202, { messageId: out.messageId }, origin)
    if (out.status === 404) return notFound(res)
    // The visitor-safe copy and the time it frees up: the widget shows the one and disables its input until the other.
    reply(res, out.status, { error: out.copy, ...(out.until !== undefined ? { until: out.until } : {}) }, origin)
  }

  async function human(req: IncomingMessage, res: ServerResponse, origin: string): Promise<void> {
    const body = await readJson(req, res)
    if (!body) return
    if (!isPublicKey(body.k)) return notFound(res)
    if (!isVisitorId(body.visitorId)) return reply(res, 400, ERR.badRequest)
    if (!(await d.service.askHuman(body.k, body.visitorId, origin))) return notFound(res)
    reply(res, 200, { message: EMBED_COPY.humanAsked }, origin)
  }

  async function dispatch(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (d.mode !== 'vps') return notFound(res)
    if (path === EMBED_SCRIPT) return script(req, res)
    if (!path.startsWith(EMBED_PREFIX)) return notFound(res)
    const route = path.slice(EMBED_PREFIX.length)
    const method = req.method ?? 'GET'
    // Every call comes from a page, which always sends its Origin; the service matches it exactly against the key's origins.
    const origin = req.headers.origin
    if (typeof origin !== 'string' || origin === '') return notFound(res)
    let query: URLSearchParams
    try {
      query = new URL(req.url ?? '/', 'http://embed.invalid').searchParams
    } catch {
      return notFound(res)
    }
    const k = query.get('k')
    if (method === 'OPTIONS') return preflight(res, route, origin, k)
    if (method === 'GET' && GET_ROUTES.has(route)) {
      if (route === 'config') return config(res, k ?? '', origin)
      if (route === 'icon') return icon(res, k ?? '', origin)
      if (route === 'history') return history(res, k ?? '', query.get('visitorId') ?? '', origin)
      return stream(req, res, k ?? '', query.get('visitorId') ?? '', origin)
    }
    if (method === 'POST' && route === 'messages') return messages(req, res, origin)
    if (method === 'POST' && route === 'human') return human(req, res, origin)
    return notFound(res)
  }

  return async (req, res, path) => {
    try {
      await dispatch(req, res, path)
    } catch {
      // Whatever failed, no detail goes out: a server error is the same four words for everyone.
      if (!res.headersSent) reply(res, 500, ERR.server)
      else res.destroy()
    }
  }
}
