import { readFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'

export const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/local/${name}.json`, import.meta.url), 'utf8')

export interface Seen {
  path: string
  headers: IncomingHttpHeaders
  body: string
}
type Reply = { status?: number; body?: string; headers?: Record<string, string> }

/** An HTTP server on a free loopback port; `routes` maps a path to its answer, anything else is a 404. */
export async function serve(routes: Record<string, Reply | (() => Reply)> | RequestListener) {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    if (typeof routes === 'function') return routes(req, res)
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString()))
    req.on('end', () => {
      const path = req.url ?? ''
      seen.push({ path, headers: req.headers, body })
      const found = Object.hasOwn(routes, path) ? routes[path]! : { status: 404, body: '{"error":"not found"}' }
      const reply = typeof found === 'function' ? found() : found
      res.writeHead(reply.status ?? 200, reply.headers)
      res.end(reply.body ?? '')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    paths: () => seen.map((s) => s.path),
    close: () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      return closed
    }
  }
}
