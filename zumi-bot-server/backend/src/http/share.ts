import type { IncomingMessage, ServerResponse } from 'node:http'

export interface ShareSource {
  page(token: string): Promise<string | null>
}

// The export page's own policy, plus no framing, no forms and a sandbox: the page is someone's chat, served on our origin.
const SHARE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox"

const GONE = 'This link has expired or was revoked.\n'

/**
 * A shared chat page, before the gate: the token is the only key. Unknown, expired, revoked and deleted all answer the same 404,
 * so the answer never tells which.
 */
export async function serveShare(req: IncomingMessage, res: ServerResponse, src: ShareSource, token: string): Promise<void> {
  const common = {
    'Cache-Control': 'no-store, private',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0, ...common })
    res.end()
    return
  }
  const html = await src.page(token)
  if (html === null) {
    const body = Buffer.from(GONE, 'utf8')
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, ...common })
    res.end(req.method === 'HEAD' ? undefined : body)
    return
  }
  const body = Buffer.from(html, 'utf8')
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Content-Security-Policy': SHARE_CSP,
    'X-Frame-Options': 'DENY',
    ...common
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}
