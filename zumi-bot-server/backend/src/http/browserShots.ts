import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson, streamFile } from './headers'

// Same shapes as a chat id and a `BrowserShots` name: nothing here can name a path outside a chat's folder. The query string never reaches here (a `?v=` cache-buster).
const SHOT_RE = /^\/api\/browser-shots\/([A-Za-z0-9-]+)\/([a-z0-9][a-z0-9_-]{0,63})\.png$/

export function parseShotPath(pathname: string): { chatId: string; name: string } | null {
  const m = SHOT_RE.exec(pathname)
  return m ? { chatId: m[1]!, name: m[2]! } : null
}

/** Only what `shotPath` names (this chat's pick records) is served; the bytes may be overwritten by a re-shoot, so they are never cached. */
export async function serveShot(
  req: IncomingMessage,
  res: ServerResponse,
  shots: { shotPath(chatId: string, name: string): Promise<string | null> },
  p: { chatId: string; name: string }
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 404, { error: 'Not found' })
  const file = await shots.shotPath(p.chatId, p.name)
  const size = file
    ? await stat(file).then(
        (s) => (s.isFile() ? s.size : -1),
        () => -1
      )
    : -1
  if (!file || size < 0) return sendJson(res, 404, { error: 'Not found' })
  res.writeHead(200, {
    'Content-Type': 'image/png',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': size,
    'Cache-Control': 'no-store'
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  streamFile(res, file)
}
