import type { IncomingMessage, ServerResponse } from 'node:http'
import { PACK_LIMITS, PACK_TEXT, parsePackExportQuery } from '@zumibot/shared/agentPack'
import { UnknownAgentError } from '../core/packs/exportPack'
import type { PackService } from '../core/packs/packService'
import { PackError } from '../core/packs/zipFormat'
import { asciiName, encode5987 } from './attachments'
import { readBody } from './body'
import { sendJson } from './headers'

export type PackExportSource = Pick<PackService, 'exportZip'>
export type PackStageSource = Pick<PackService, 'stage'>

/**
 * `GET /api/packs/export`: the pack the query asks for, as a `.zumipack` download. The query is checked field by field (400),
 * an unknown agent is 404, and a pack that cannot be built is 422 with the fixed sentence (never a path or a value).
 */
export async function servePackExport(req: IncomingMessage, res: ServerResponse, svc: PackExportSource): Promise<void> {
  const r = parsePackExportQuery(new URL(req.url ?? '/', 'http://localhost').searchParams)
  if (r === null) return sendJson(res, 400, { error: 'Bad export options' })
  let out: { fileName: string; data: Buffer }
  try {
    out = await svc.exportZip(r)
  } catch (err) {
    if (err instanceof UnknownAgentError) return sendJson(res, 404, { error: 'Not found' })
    if (err instanceof PackError) return sendJson(res, 422, { error: err.message })
    throw err
  }
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': out.data.length,
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${asciiName(out.fileName)}"; filename*=UTF-8''${encode5987(out.fileName)}`
  })
  res.end(out.data)
}

/**
 * `POST /api/packs/stage`: the raw `.zumipack` bytes (at most 25 MB) are read in memory and kept for Install; the answer is the
 * review, with the token. Nothing is written. 413 over the cap (the body is not read when Content-Length already says so), 422 with
 * the fixed sentence for a pack the zip guards or the manifest refuse.
 */
export async function handlePackStage(req: IncomingMessage, res: ServerResponse, svc: PackStageSource): Promise<void> {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' })
  const tooBig = (extra: Record<string, string> = {}): void => sendJson(res, 413, { error: PACK_TEXT.tooBig }, extra)
  // Connection: close, so a body that is already known to be too big is never read; the socket goes down after the answer.
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > PACK_LIMITS.uploadBytes) return tooBig({ Connection: 'close' })
  const body = await readBody(req, PACK_LIMITS.uploadBytes)
  if (body === null) return tooBig()
  try {
    sendJson(res, 200, await svc.stage(body), { 'Cache-Control': 'no-store' })
  } catch (err) {
    if (err instanceof PackError) return sendJson(res, 422, { error: err.message })
    throw err
  }
}
