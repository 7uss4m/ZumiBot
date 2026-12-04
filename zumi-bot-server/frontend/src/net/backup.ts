// Settings › Backup's HTTP side (docs/architecture/backup.md): the upload's pieces and the status polled across the restart.
import { BACKUP_STATUS_ROUTE, BACKUP_TEXT, RESTORE_CHUNK_BYTES, RESTORE_UPLOAD_ROUTE, type BackupStatus } from '@zumibot/shared/backup'
import { nextPiece } from '../state/backup'
import { api } from '../api'

export class BackupUploadError extends Error {}

const RETRIES = 3

/**
 * Sends the file in pieces (each under the proxy's body cap). A piece the server already has, or a lost answer, is settled by
 * the server's size (409), so the loop goes on from there; a network failure is retried a few times. Returns the upload id.
 */
export async function uploadBackup(file: Blob, onProgress: (sent: number) => void, signal: AbortSignal): Promise<string> {
  const { id } = await api.backup.startRestore()
  let have = 0
  let fails = 0
  for (let piece = nextPiece(have, file.size, RESTORE_CHUNK_BYTES); piece; piece = nextPiece(have, file.size, RESTORE_CHUNK_BYTES)) {
    let res: Response
    try {
      res = await fetch(`${RESTORE_UPLOAD_ROUTE}?id=${encodeURIComponent(id)}&offset=${piece.start}`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file.slice(piece.start, piece.end),
        signal
      })
    } catch (err) {
      if (signal.aborted) throw err
      if (++fails > RETRIES) throw new BackupUploadError(BACKUP_TEXT.uploadFailed)
      continue
    }
    if (res.status === 200 || res.status === 409) {
      have = ((await res.json()) as { size: number }).size
      fails = 0
      onProgress(have)
      continue
    }
    if (res.status === 507) throw new BackupUploadError(BACKUP_TEXT.noSpace)
    if (res.status === 404) throw new BackupUploadError(BACKUP_TEXT.gone)
    throw new BackupUploadError(BACKUP_TEXT.uploadFailed)
  }
  return id
}

/** The status, or null while the server does not answer (it is restarting). */
export async function backupStatus(): Promise<BackupStatus | null> {
  try {
    const res = await fetch(BACKUP_STATUS_ROUTE, { credentials: 'same-origin', cache: 'no-store' })
    return res.ok ? ((await res.json()) as BackupStatus) : null
  } catch {
    return null
  }
}
