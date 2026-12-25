import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream'
import { MEDIA_ROUTE } from '@zumibot/shared/media'
import { resolveServed } from '../core/media/mediaFiles'
import { asciiName, encode5987 } from './attachments'
import { sendJson } from './headers'

export interface MediaSource {
  rootsOf(chatId: string): Promise<string[] | null> // the chat's replyRoots; null = no such chat
  home: string
}

const CHAT_RE = /^[A-Za-z0-9-]+$/

export function parseMediaPath(pathname: string): string | null {
  if (!pathname.startsWith(MEDIA_ROUTE)) return null
  const id = pathname.slice(MEDIA_ROUTE.length)
  return CHAT_RE.test(id) ? id : null
}

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`, one range only; null = not satisfiable, undefined = no (usable) Range header. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | undefined {
  if (!header) return undefined
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return undefined // a multi-range or malformed header: answer the whole file
  if (m[1] === '') {
    const n = Number(m[2])
    if (n === 0 || size === 0) return null
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  if (start >= size || end < start) return null
  return { start, end }
}

/**
 * A media file or image a chat's reply named, from the chat's folders (`resolveServed` decides). Range requests let the player seek
 * and a phone stream a long video; `download=1` saves it instead.
 */
export async function serveMedia(req: IncomingMessage, res: ServerResponse, src: MediaSource, chatId: string): Promise<void> {
  const q = new URL(req.url ?? '/', 'http://localhost').searchParams
  const roots = await src.rootsOf(chatId)
  const found = roots === null ? null : await resolveServed(roots, src.home, q.get('path') ?? '')
  if (!found) return sendJson(res, 404, { error: 'Not found' })
  const headers: Record<string, string | number> = {
    'Content-Type': found.mime,
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    // The agent may render the file again under the same name, so the browser asks each time.
    'Cache-Control': 'private, no-cache'
  }
  if (q.get('download') === '1')
    headers['Content-Disposition'] = `attachment; filename="${asciiName(found.name)}"; filename*=UTF-8''${encode5987(found.name)}`
  sendFile(req, res, found, headers)
}

/** One file with range support: the player seeks, and a phone streams. `headers` hold the type and the cache rule. */
export function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  found: { file: string; size: number },
  headers: Record<string, string | number>
): void {
  const range = parseRange(req.headers.range, found.size)
  if (range === null) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${found.size}`, 'Content-Length': 0 })
    res.end()
    return
  }
  const { start, end } = range ?? { start: 0, end: found.size - 1 }
  const length = found.size === 0 ? 0 : end - start + 1
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${found.size}`
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': length })
  if (req.method === 'HEAD' || length === 0) {
    res.end()
    return
  }
  // pipeline, not pipe: a player that seeks aborts the old request, and pipe would leave its fd open.
  pipeline(createReadStream(found.file, { start, end }), res, () => {})
}
