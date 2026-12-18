import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'

/** One request's bridge: an MCP server over an IPC client that authenticated with the request's token. */
export interface BridgeSession {
  server: McpServer
  close(): void
}
/** Connects with `token` and builds the server; throws when the IPC refuses the token (unknown, revoked) or is full. */
export type OpenBridge = (token: string) => Promise<BridgeSession>

export interface BridgeHttp {
  /** Serves the bridge named `name` and returns the URL a Claude run's `--mcp-config` names. */
  register(name: string, open: OpenBridge): string
  close(): Promise<void>
}

// The SDK's own cap for one message; each IPC still applies its own, smaller limits.
const BODY_LIMIT = 4 * 1024 * 1024
// Requests at once across every bridge: a long ask or browser wait holds one, as its stdio bridge held a process.
const IN_FLIGHT_LIMIT = 512
// The capability tokens the IPCs issue (hex; the IPC clients refuse longer than 128).
const TOKEN = /^Bearer ([A-Za-z0-9_-]{16,128})$/

function reply(res: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'Content-Type': 'text/plain', ...headers }).end()
}

class HttpStatus extends Error {
  constructor(readonly status: number) {
    super(String(status))
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(new HttpStatus(413))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('error', () => reject(new HttpStatus(400)))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new HttpStatus(400))
      }
    })
  })
}

const messagesOf = (body: unknown): Record<string, unknown>[] =>
  (Array.isArray(body) ? body : [body]).filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
// Only messages with a method and an id wait for an answer; a POST of notifications alone (initialized, cancelled) needs no
// bridge.
const requestIds = (body: unknown): unknown[] => messagesOf(body).flatMap((m) => ('method' in m && 'id' in m ? [m.id] : []))
// Stateless, a cancel arrives on a request of its own: it names the call by its id, which counts only under the same token.
const cancelledIds = (body: unknown): unknown[] =>
  messagesOf(body).flatMap((m) => {
    const params = m.params as { requestId?: unknown } | undefined
    return m.method === 'notifications/cancelled' && params?.requestId !== undefined ? [params.requestId] : []
  })
const callKey = (token: string, id: unknown) => `${token}\n${JSON.stringify(id)}`

/**
 * ZumiBot's bridges for Claude runs, in this process: one loopback listener, never the public one (it is no route of the
 * proxied server), each request stateless over a fresh IPC connection with its bearer token. The token is the bridge's own
 * capability, checked by its IPC exactly as from a bridge process, so one token still reaches one capability and names no
 * other chat. A browser page is kept out by the Host and Origin checks (DNS rebinding) besides the token.
 */
export async function serveBridgeHttp(): Promise<BridgeHttp> {
  const routes = new Map<string, OpenBridge>()
  let inFlight = 0
  let closed = false
  let host = ''
  // Each running request by its token and JSON-RPC id, so a cancel ends it as closing its connection would.
  const running = new Map<string, () => void>()
  const sockets = new Set<import('node:net').Socket>()

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const open = routes.get(new URL(req.url ?? '/', 'http://bridge').pathname)
    if (!open) return reply(res, 404)
    if (req.headers.host !== host || req.headers.origin !== undefined) return reply(res, 403)
    // No session and no server-sent stream of its own (GET) or end of one (DELETE): every call is its own POST.
    if (req.method !== 'POST') return reply(res, 405, { Allow: 'POST' })
    const token = TOKEN.exec(req.headers.authorization ?? '')?.[1]
    if (!token) return reply(res, 401)
    if (closed || inFlight >= IN_FLIGHT_LIMIT) return reply(res, 503)
    inFlight++
    res.once('close', () => inFlight--)
    let body: unknown
    try {
      body = await readBody(req)
    } catch (err) {
      return reply(res, err instanceof HttpStatus ? err.status : 400)
    }
    for (const id of cancelledIds(body)) running.get(callKey(token, id))?.()
    const ids = requestIds(body)
    if (ids.length === 0) return reply(res, 202)
    let session: BridgeSession
    try {
      session = await open(token)
    } catch {
      // Not 401: the CLI would take that for a sign-in to start.
      return reply(res, 403)
    }
    // The client left while the IPC connected: nothing would close it otherwise until the turn ends.
    if (res.closed) return session.close()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    let ended = false
    const keys = ids.map((id) => callKey(token, id))
    const end = () => {
      if (ended) return
      ended = true
      for (const key of keys) if (running.get(key) === end) running.delete(key)
      // Closing the server aborts a call still running (the CLI closes the call's connection on a cancel); the IPC's close
      // aborts its side.
      void transport.close().catch(() => {})
      void session.server.close().catch(() => {})
      session.close()
    }
    res.once('close', end)
    for (const key of keys) running.set(key, end)
    try {
      await session.server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch {
      end()
      reply(res, 500)
    }
  }

  const http = createServer((req, res) => {
    handle(req, res).catch(() => reply(res, 500))
  })
  http.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', () => {
      http.removeListener('error', reject)
      resolve()
    })
  })
  host = `127.0.0.1:${(http.address() as AddressInfo).port}`
  let closing: Promise<void> | undefined
  return {
    register(name, open) {
      const path = `/mcp/${encodeURIComponent(name)}`
      routes.set(path, open)
      return `http://${host}${path}`
    },
    close() {
      closing ??= new Promise<void>((resolve) => {
        closed = true
        http.close(() => resolve())
        for (const socket of sockets) socket.destroy()
      })
      return closing
    }
  }
}
