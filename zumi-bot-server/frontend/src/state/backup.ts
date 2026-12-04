// Settings › Backup's pure parts (docs/architecture/backup.md): the upload's next piece and the words the page shows.
import { BACKUP_TEXT, type BackupStatus, type RestoreResult, type RestoreSummary } from '@zumibot/shared/backup'

/** The byte range of the next piece to send, or null once the server has the whole file. */
export function nextPiece(serverSize: number, fileSize: number, chunk: number): { start: number; end: number } | null {
  if (serverSize >= fileSize) return null
  return { start: serverSize, end: Math.min(fileSize, serverSize + chunk) }
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n >= 10 ? Math.round(n) : n.toFixed(1)} ${units[i]}`
}

export const percent = (done: number, total: number): number => (total <= 0 ? 100 : Math.min(100, Math.floor((done / total) * 100)))

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** What the uploaded backup holds, in the confirm step. */
export function summaryLine(s: RestoreSummary, locale?: string): string {
  const when = new Date(s.createdAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  return `Made ${when} by ZumiBot ${s.version}: ${plural(s.chats, 'chat')}, ${plural(s.agents, 'agent')}, ${plural(s.files, 'file')} (${sizeLabel(s.bytes)}).`
}

/** Shown when the backup came from a server whose home folder differs: chats keep their absolute folders. */
export function homeWarning(s: RestoreSummary): string | null {
  if (s.sameHome) return null
  return `This backup comes from a server whose home folder was ${s.home}. Chats keep their folders, so a chat whose folder is missing here cannot pick up its session until that folder exists.`
}

export const RESTORE_WARNING =
  "Restoring replaces this server's chats, rooms, to-dos, routines, workflows and settings with the backup's, and adds the backup's agents, skills and session logs to ~/.claude. Anything it replaces is kept in a before-restore folder in the data folder. This server keeps its own sign-in, audit log and vault key. The server restarts to finish."

export const busyPrompt = (n: number): string =>
  `${n === 1 ? '1 reply is' : `${n} replies are`} running. Restoring restarts the server and stops ${n === 1 ? 'it' : 'them'}.`

/** The last restore's outcome, for the page; null when there was none. */
export function resultLine(r: RestoreResult | null, locale?: string): { text: string; bad: boolean } | null {
  if (!r) return null
  const when = new Date(r.at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  if (!r.ok) return { text: `Restore on ${when} failed. ${r.error ?? BACKUP_TEXT.applyFailed}`, bad: true }
  const aside = r.aside ? ` What it replaced is in ${r.aside} in the data folder.` : ''
  return { text: `Restored a backup on ${when}.${aside}${r.error ? ` ${r.error}` : ''}`, bad: !!r.error }
}

/** After Restore: the server is back once its status names this restore, or says one no longer waits (a start that failed it). */
export function restoreSettled(id: string, s: BackupStatus): boolean {
  return s.last?.id === id || !s.pending
}
