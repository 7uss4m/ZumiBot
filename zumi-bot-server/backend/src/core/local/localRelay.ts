import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Agent, createServer, request, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// Stands between one Claude CLI run and the model server (docs/architecture/local-models.md). It keeps the server's token from the
// CLI, passes on no redirect, and gives the one answer LM Studio lacks: a `system` message among a chat's messages is refused in
// the words the CLI recovers from. Only node: imports and syntax Node can strip: e2e/localProbe.mjs runs this file as it is.
// Nothing of a request, the address or the token is ever logged.

export interface LocalRelay {
  address: string
  secret: string
  /** What went wrong with the last request, or null after one that worked. */
  failure(): 'unreachable' | 'server' | null
  close(): Promise<void>
}

const BODY_MAX = 64 * 1024 * 1024
const FAILED = 'The local model server failed.'
// The request's own description, and nothing that names the run or its secret.
const PASSED = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta']

function refuse(res: ServerResponse, status: number, message: string, type = 'invalid_request_error'): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ type: 'error', error: { type, message } }))
}

function systemAt(body: Buffer): number {
  try {
    const { messages } = JSON.parse(body.toString('utf8')) as { messages?: unknown }
    return Array.isArray(messages) ? messages.findIndex((m) => (m as { role?: unknown } | null)?.role === 'system') : -1
  } catch {
    return -1 // the model server answers a body that is no JSON
  }
}

export async function startLocalRelay(to: { address: string; token: string | null }): Promise<LocalRelay> {
  const secret = randomBytes(32).toString('hex')
  const expected = Buffer.from(`Bearer ${secret}`)
  // Its own, so no proxy from the environment is ever used.
  const agent = new Agent()
  const open = new Set<ClientRequest>()
  let failure: 'unreachable' | 'server' | null = null

  const allowed = (req: IncomingMessage): boolean => {
    const given = Buffer.from(req.headers.authorization ?? '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  const forward = (path: string, headers: Record<string, string>, body: Buffer, res: ServerResponse) => {
    let over = false
    const fail = (why: 'unreachable' | 'server') => {
      if (over) return
      over = true
      failure = why
      // 400: the CLI would send a 5xx again and again without a word. Mid-answer there is no status left to give.
      refuse(res, 400, FAILED)
    }
    const up = request(
      new URL(path, to.address),
      {
        method: 'POST',
        agent,
        headers: { ...headers, 'content-length': body.length, ...(to.token !== null ? { authorization: `Bearer ${to.token}` } : {}) }
      },
      (answer) => {
        const status = answer.statusCode ?? 500
        if (status >= 500 || (status >= 300 && status < 400)) {
          answer.resume()
          fail('server')
          return
        }
        res.writeHead(status, { 'content-type': answer.headers['content-type'] ?? 'application/json' })
        res.flushHeaders()
        answer.on('error', () => fail('unreachable'))
        answer.on('aborted', () => fail('unreachable'))
        answer.on('end', () => {
          if (over) return
          over = true
          failure = null
          res.end()
        })
        answer.on('data', (c: Buffer) => {
          if (!res.write(c)) {
            answer.pause()
            res.once('drain', () => answer.resume())
          }
        })
      }
    )
    open.add(up)
    up.on('close', () => open.delete(up))
    up.on('error', () => fail('unreachable'))
    // The CLI went away (a Stop): the model must not go on writing for nobody.
    res.on('close', () => {
      if (over) return
      over = true
      up.destroy()
    })
    up.end(body)
  }

  const server = createServer((req, res) => {
    const url = req.url ?? ''
    // No page in a browser may use it, whatever it knows.
    if (req.headers.origin !== undefined) return refuse(res, 403, 'Forbidden', 'permission_error')
    if (!allowed(req)) return refuse(res, 401, 'Unauthorized', 'authentication_error')
    if (req.method !== 'POST' || url.split('?')[0] !== '/v1/messages') return refuse(res, 404, 'Not found', 'not_found_error')
    const chunks: Buffer[] = []
    let size = 0
    req.on('error', () => {})
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size <= BODY_MAX) chunks.push(c)
      else if (!res.headersSent) {
        chunks.length = 0
        res.setHeader('connection', 'close')
        refuse(res, 413, 'Request too large', 'request_too_large')
      }
    })
    req.on('end', () => {
      if (size > BODY_MAX) return
      const body = Buffer.concat(chunks)
      const at = systemAt(body)
      if (at >= 0) return refuse(res, 400, `messages.${at}: Unexpected role "system".`)
      const headers: Record<string, string> = {}
      for (const name of PASSED) {
        const value = req.headers[name]
        if (typeof value === 'string') headers[name] = value
      }
      forward(url, headers, body, res)
    })
  })
  // A CPU can take many minutes before its first word.
  server.requestTimeout = 0
  server.headersTimeout = 0
  server.timeout = 0
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    secret,
    failure: () => failure,
    close: async () => {
      for (const up of open) up.destroy()
      agent.destroy()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
    }
  }
}
