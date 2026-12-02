import type { IncomingMessage, ServerResponse } from 'node:http'
import { INLINE_IMAGE_MAX_BYTES } from '@zumibot/shared/attachments'
import {
  SCREEN_SOURCE_HEADER,
  SCREEN_SURFACE_HEADER,
  SCREEN_SURFACES,
  cleanScreenSource,
  screenImageInfo,
  type ScreenSurfaceKind
} from '@zumibot/shared/screen'
import type { ScreenFrameMeta, ScreenRequests } from '../core/screen/screenRequests'
import { readBody } from './body'
import { sendJson } from './headers'

export type ScreenFrames = Pick<ScreenRequests, 'frame'>

const ROUTE = /^\/api\/screen\/([A-Za-z0-9-]{1,128})\/([A-Za-z0-9-]{1,128})$/

/** Strict: ids are plain tokens, so the path can name nothing but a pending look. */
export function parseScreenPath(pathname: string): { chatId: string; requestId: string } | null {
  const m = ROUTE.exec(pathname)
  return m ? { chatId: m[1]!, requestId: m[2]! } : null
}

const headerText = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)

/** The frame's source name and surface from the headers. A bad encoding or an empty name is no name; an unknown surface is `unknown`. Never logged. */
export function parseScreenMeta(headers: IncomingMessage['headers']): ScreenFrameMeta {
  const surfaceText = (headerText(headers[SCREEN_SURFACE_HEADER]) ?? '').trim()
  const surface: ScreenSurfaceKind = (SCREEN_SURFACES as readonly string[]).includes(surfaceText)
    ? (surfaceText as ScreenSurfaceKind)
    : 'unknown'
  let source = ''
  const raw = headerText(headers[SCREEN_SOURCE_HEADER])
  if (raw) {
    try {
      source = cleanScreenSource(decodeURIComponent(raw))
    } catch {
      source = ''
    }
  }
  return { ...(source ? { source } : {}), surface }
}

// Never log or echo the body: it is the user's screen.
export async function handleScreenFrame(
  req: IncomingMessage,
  res: ServerResponse,
  screen: ScreenFrames,
  ids: { chatId: string; requestId: string }
): Promise<void> {
  // Connection: close on every answer sent before the body is read, so the unread body goes down with the socket.
  const close = { Connection: 'close' }
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase()
  if (type !== 'image/png' && type !== 'image/jpeg') return sendJson(res, 400, { error: 'Not a PNG or JPEG image' }, close)
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > INLINE_IMAGE_MAX_BYTES) return sendJson(res, 413, { error: 'Frame too large' }, close)

  const body = await readBody(req, INLINE_IMAGE_MAX_BYTES)
  if (body === null) return sendJson(res, 413, { error: 'Frame too large' }, close)
  // The header must agree with the bytes: the server never trusts what the client says the file is.
  if (screenImageInfo(body)?.mime !== type) return sendJson(res, 400, { error: 'Not a PNG or JPEG image' })
  const result = screen.frame(ids.chatId, ids.requestId, body, parseScreenMeta(req.headers))
  if (result === 'bad') return sendJson(res, 400, { error: 'Not a PNG or JPEG image' })
  if (result === 'stale') return sendJson(res, 409, { error: 'This look is no longer waiting' })
  res.writeHead(204)
  res.end()
}
