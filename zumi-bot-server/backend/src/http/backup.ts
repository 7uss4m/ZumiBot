import type { IncomingMessage, ServerResponse } from 'node:http'
import { RESTORE_CHUNK_BYTES, backupFileName } from '@zumibot/shared/backup'
import { BackupError } from '../core/backup/unpackBackup'
import type { RestoreService } from '../core/backup/restoreService'
import { writeBackup, type BackupSource } from '../core/backup/writeBackup'
import { readBody } from './body'
import { sendJson } from './headers'

export interface BackupRoutes {
  source: BackupSource
  restore: Pick<RestoreService, 'append' | 'status'>
}

/**
 * `GET /api/backup/download`: the backup zip, streamed as it is made (no length: it is not known until the end). A client
 * that goes away stops the walk; a failure after the headers cuts the connection, so a broken zip is never saved as whole.
 */
export async function serveBackup(req: IncomingMessage, res: ServerResponse, r: BackupRoutes): Promise<void> {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' })
  const name = backupFileName(new Date(r.source.now()))
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    // Not buffered by nginx: a large backup starts arriving at once and never waits in a proxy temp file.
    'X-Accel-Buffering': 'no',
    'Content-Disposition': `attachment; filename="${name}"`
  })
  try {
    await writeBackup(res, r.source)
    res.end()
  } catch (err) {
    // The code only: a path in the message would be the user's.
    if (!res.destroyed) console.error(`backup failed: ${(err as NodeJS.ErrnoException).code ?? 'error'}`)
    res.destroy()
  }
}

/**
 * `POST /api/backup/upload?id=&offset=`: one piece (at most RESTORE_CHUNK_BYTES) of a backup being restored. 200 `{size}`
 * once appended; 409 `{size}` when the offset is not the server's size (go on from there); 404 for an unknown upload.
 */
export async function handleRestoreUpload(req: IncomingMessage, res: ServerResponse, r: BackupRoutes): Promise<void> {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' })
  const q = new URL(req.url ?? '/', 'http://localhost').searchParams
  const id = q.get('id') ?? ''
  const offset = Number(q.get('offset'))
  if (!id || !Number.isSafeInteger(offset) || offset < 0) return sendJson(res, 400, { error: 'Bad upload' })
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > RESTORE_CHUNK_BYTES) return sendJson(res, 413, { error: 'Too big' }, { Connection: 'close' })
  const body = await readBody(req, RESTORE_CHUNK_BYTES)
  if (body === null) return sendJson(res, 413, { error: 'Too big' })
  try {
    const out = await r.restore.append(id, offset, body)
    if (out === null) return sendJson(res, 404, { error: 'Not found' })
    return sendJson(res, out.appended ? 200 : 409, { size: out.size })
  } catch (err) {
    if (err instanceof BackupError) return sendJson(res, 507, { error: err.message })
    throw err
  }
}

/** `GET /api/backup/status`: whether a restore waits for the restart, and how the last one ended. */
export async function serveBackupStatus(req: IncomingMessage, res: ServerResponse, r: BackupRoutes): Promise<void> {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' })
  sendJson(res, 200, await r.restore.status(), { 'Cache-Control': 'no-store' })
}
