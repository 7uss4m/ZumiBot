// Backup and restore (docs/architecture/backup.md): the whole data folder plus the Claude setup and session logs from ~/.claude,
// as one zip, and a restore of that zip on another server, applied at its next start.

/** `GET`: the backup zip, streamed. */
export const BACKUP_DOWNLOAD_ROUTE = '/api/backup/download'
/** `POST ?id=&offset=`: one piece of an upload, appended at `offset` (the bytes the server already has). */
export const RESTORE_UPLOAD_ROUTE = '/api/backup/upload'
/** `GET`: the last restore's result and whether one waits for the restart; polled across the restart, so plain HTTP. */
export const BACKUP_STATUS_ROUTE = '/api/backup/status'

// Below nginx's 26 MB body cap (deploy/nginx-zumibot.conf), so a backup of any size goes through the proxy in pieces.
export const RESTORE_CHUNK_BYTES = 8 * 1024 * 1024

export const BACKUP_FORMAT = 1
/** The zip's first entry. Data files sit under `data/`, ~/.claude files under `claude/`. */
export const BACKUP_MANIFEST = 'zumibot-backup.json'

export interface BackupManifest {
  format: typeof BACKUP_FORMAT
  createdAt: number // epoch ms
  version: string // the server that made it
  home: string // that server's home folder: chats keep their absolute folders, so another home needs those folders made
}

/** What an uploaded backup holds, shown before Restore. */
export interface RestoreSummary {
  id: string
  createdAt: number
  version: string
  home: string
  sameHome: boolean // false: the chats' folders were under another home folder
  files: number
  bytes: number // unpacked
  chats: number
  agents: number
}

export interface RestoreResult {
  id: string
  at: number
  ok: boolean
  // ok: the folder (in the data folder) holding what the restore replaced. Failed: a fixed sentence, never a path or a value.
  aside?: string
  error?: string
}

export interface BackupStatus {
  pending: boolean // a restore waits for the restart
  last: RestoreResult | null
}

export const BACKUP_TEXT = {
  notBackup: 'That file is not a ZumiBot backup.',
  newerFormat: 'That backup was made by a newer ZumiBot. Update this server first.',
  damaged: 'That backup is damaged or incomplete.',
  noSpace: 'There is not enough free disk space on the server for this backup.',
  gone: 'That upload is no longer on the server. Choose the file again.',
  uploadFailed: 'The upload stopped. Choose the file again.',
  serverFailed: 'The server could not handle the backup. Its log says why.',
  applyFailed: 'The restore could not be finished. Nothing was changed; the server kept its own data.',
  undoFailed:
    "The restore could not be finished, and some of this server's data could not be moved back. It is in the before-restore folder in the data folder.",
  claudeFailed: 'Chats were restored, but some agents, skills or session logs could not be copied into ~/.claude.'
} as const

const pad = (n: number): string => String(n).padStart(2, '0')

/** `zumibot-backup-2026-12-04-1530.zip`, in the browser's local time. */
export function backupFileName(at: Date): string {
  return `zumibot-backup-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}.zip`
}

/** A manifest as stored, or null when it is not one this format reads; `'newer'` for a later format. */
export function parseManifest(raw: unknown): BackupManifest | 'newer' | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const m = raw as Record<string, unknown>
  if (typeof m['format'] !== 'number' || !Number.isInteger(m['format'])) return null
  if (m['format'] > BACKUP_FORMAT) return 'newer'
  if (m['format'] !== BACKUP_FORMAT) return null
  if (typeof m['createdAt'] !== 'number' || !Number.isFinite(m['createdAt'])) return null
  if (typeof m['version'] !== 'string' || typeof m['home'] !== 'string') return null
  return { format: BACKUP_FORMAT, createdAt: m['createdAt'], version: m['version'], home: m['home'] }
}
