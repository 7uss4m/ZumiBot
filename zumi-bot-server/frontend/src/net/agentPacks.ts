import {
  EXPORT_TEXT,
  PACK_LIMITS,
  PACK_STAGE_ROUTE,
  PACK_TEXT,
  packExportUrl,
  packFileName,
  type ExportRequest
} from '@zumibot/shared/agentPack'
import type { PackReview } from '@zumibot/shared/agentPackReview'
import { saveBlob } from './chatExport'

// Every sentence the server may send, as a matcher. A value built around a name or file (a function) matches any one-line text of
// a sensible length in its place, so the sentence can come back whole while a path or stack trace cannot.
const ARG = '\u0001'
const MAX_ARG = 300
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const matchers: (string | RegExp)[] = [...Object.values(PACK_TEXT), ...Object.values(EXPORT_TEXT)].map((v) => {
  if (typeof v === 'string') return v
  const parts = v(ARG, ARG).split(ARG)
  return new RegExp(`^${parts.map(escapeRe).join(`[^\\r\\n]{1,${MAX_ARG}}`)}$`)
})

/** The text itself when it is one of the server's own sentences (`PACK_TEXT`, `EXPORT_TEXT`), else null. */
export function knownSentence(text: string): string | null {
  return matchers.some((m) => (typeof m === 'string' ? m === text : m.test(text))) ? text : null
}

/** A download that failed for a reason the dialog shows as is. */
export class PackDownloadError extends Error {}

/** What was being done when it failed: the sentence names it. */
export type PackAction = 'download' | 'upload' | 'install'

/** Fixed sentences only: the server's answer reaches the dialog only when it is one of its known sentences (422). */
export function packError(status: number | null, serverText?: string | null, doing: PackAction = 'download'): string {
  const known = (fallback: string): string => (serverText != null ? knownSentence(serverText) : null) ?? fallback
  if (doing === 'upload') {
    if (status === null) return 'Upload failed. Check the connection and try again.'
    if (status === 401) return 'Signed out. Sign in again to import.'
    if (status === 413) return PACK_TEXT.tooBig
    if (status === 422) return known(PACK_TEXT.notZip)
    return 'Upload failed. Try again.'
  }
  if (doing === 'install') {
    if (status === null) return 'Install failed. Check the connection and try again.'
    if (status === 401) return 'Signed out. Sign in again to import.'
    if (status === 422) return known(PACK_TEXT.installFailed)
    return 'Install failed. Try again.'
  }
  if (status === null) return 'Download failed. Check the connection and try again.'
  if (status === 401) return 'Signed out. Sign in again to download.'
  if (status === 404) return 'That agent no longer exists.'
  if (status === 413) return 'This pack is too large to download.'
  if (status === 422) return known(PACK_TEXT.exportFailed)
  return 'Download failed. Try again.'
}

async function errorText(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json()
    const e = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : null
    return typeof e === 'string' ? e : null
  } catch {
    return null
  }
}

/** Builds the pack on the server and saves it through a blob, so the shell shows its save dialog like chat export does. */
export async function downloadPack(req: ExportRequest): Promise<void> {
  let res: Response
  try {
    res = await fetch(packExportUrl(req), { credentials: 'same-origin', cache: 'no-store' })
  } catch {
    throw new PackDownloadError(packError(null))
  }
  if (!res.ok) throw new PackDownloadError(packError(res.status, res.status === 422 ? await errorText(res) : null))
  let blob: Blob
  try {
    blob = await res.blob()
  } catch {
    throw new PackDownloadError(packError(null))
  }
  saveBlob(packFileName(req.name), new Blob([blob], { type: 'application/zip' }))
}

/** An upload that failed for a reason the dialog shows as is. */
export class PackUploadError extends Error {}

/**
 * Sends a `.zumipack` to the server for review: the raw bytes, nothing written there yet. A file over the upload cap is refused
 * here, before it is sent. Failures carry fixed sentences only (`packError`), never the server's own text.
 */
export async function stagePack(file: Blob): Promise<PackReview> {
  if (file.size > PACK_LIMITS.uploadBytes) throw new PackUploadError(PACK_TEXT.tooBig)
  let res: Response
  try {
    res = await fetch(PACK_STAGE_ROUTE, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/zip' },
      body: file
    })
  } catch {
    throw new PackUploadError(packError(null, null, 'upload'))
  }
  if (!res.ok) throw new PackUploadError(packError(res.status, res.status === 422 ? await errorText(res) : null, 'upload'))
  try {
    return (await res.json()) as PackReview
  } catch {
    throw new PackUploadError(packError(500, null, 'upload'))
  }
}
