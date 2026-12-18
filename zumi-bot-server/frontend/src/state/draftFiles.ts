import { ATTACH_MAX_FILES, pastedName, stageErrors } from '@zumibot/shared/attachments'
import { sameRef, type RefTarget } from '@zumibot/shared/refs'
import type { Attachment, StageResult } from '@zumibot/shared/types'

// `ref` marks a chip that stands for a chat or card picked with `#`, so the picker can tell it is already attached.
export type DraftFile =
  | { key: string; name: string; status: 'staging'; ref?: RefTarget }
  | { key: string; name: string; status: 'ready'; attachment: Attachment; ref?: RefTarget }

export interface DraftFiles {
  files: DraftFile[]
  error: string | null
}

export const emptyDraftFiles: DraftFiles = { files: [], error: null }

/** Adds staging entries up to the limit (a message's by default); `accepted` lists the keys taken, the rest are refused with `tooMany`. */
export function addStaging(
  d: DraftFiles,
  incoming: { key: string; name: string; ref?: RefTarget }[],
  max = ATTACH_MAX_FILES,
  tooMany: string = stageErrors.TOO_MANY
): { draft: DraftFiles; accepted: string[] } {
  const room = Math.max(0, max - d.files.length)
  const taken = incoming.slice(0, room)
  const added: DraftFile[] = taken.map((f) => ({ key: f.key, name: f.name, status: 'staging', ...(f.ref && { ref: f.ref }) }))
  return {
    draft: { files: [...d.files, ...added], error: taken.length < incoming.length ? tooMany : null },
    accepted: taken.map((f) => f.key)
  }
}

/** A staged file becomes ready, or is dropped with the error. A key removed meanwhile leaves the draft as it was. */
export function settle(d: DraftFiles, key: string, r: StageResult): DraftFiles {
  if (!d.files.some((f) => f.key === key)) return d
  if (!r.ok) return { files: d.files.filter((f) => f.key !== key), error: r.error }
  return {
    ...d,
    files: d.files.map((f): DraftFile =>
      f.key === key ? { key, name: f.name, status: 'ready', attachment: r.attachment, ...(f.ref && { ref: f.ref }) } : f
    )
  }
}

export function removeFile(d: DraftFiles, key: string): DraftFiles {
  return { files: d.files.filter((f) => f.key !== key), error: null }
}

export const readyIds = (d: DraftFiles): string[] => d.files.flatMap((f) => (f.status === 'ready' ? [f.attachment.id] : []))

/** Whether the chat or card is already in the draft, staging or ready. */
export const hasRef = (d: DraftFiles, ref: RefTarget): boolean => d.files.some((f) => f.ref !== undefined && sameRef(f.ref, ref))

export const isStaging = (d: DraftFiles): boolean => d.files.some((f) => f.status === 'staging')

export type FileOrigin = 'paste' | 'drop' | 'pick'

/** A pasted image has no real name (the browser calls it image.png), so it gets a timestamped one; dropped and picked files keep theirs. */
export function draftFileName(file: { name: string; type: string }, origin: FileOrigin, now: Date): string {
  if (origin !== 'paste') return file.name
  // Text turned into a file by a long paste keeps its own name, not an image-style timestamp.
  return file.type.startsWith('text/') ? file.name : pastedName(now, file.type)
}

/** Pasted text longer than this (~4 KB) becomes a pasted.txt attachment instead of filling the box. */
export const LARGE_PASTE_CHARS = 4096

/** The file a long paste turns into, or null when the text is short enough to stay in the box. */
export function largePasteFile(text: string): File | null {
  return text.length > LARGE_PASTE_CHARS ? new File([text], 'pasted.txt', { type: 'text/plain' }) : null
}
