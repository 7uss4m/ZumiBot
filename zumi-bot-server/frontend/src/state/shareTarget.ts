// Pure helpers for Web Share Target, shared by the service worker and the app (no DOM or React).

import { SHARED_PARAM, SHARE_TARGET_PATH } from '@zumibot/shared/appPaths'

export { SHARED_PARAM, SHARE_TARGET_PATH }
export const SHARE_CACHE = 'zumibot-share'

const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/

export interface SharedFileMeta {
  name: string
  type: string
}

export interface SharedMeta {
  text: string
  files: SharedFileMeta[]
}

/**
 * Turns a Web Share Target payload into one draft string.
 * Trims each part and drops empties. Omits `url` when it already appears in `text`,
 * and includes `title` only when `text` and `url` are both empty, or `title` is not
 * already contained in `text` (and does not duplicate `url`).
 */
export function sharedText(input: { title?: string | null; text?: string | null; url?: string | null }): string {
  const title = (input.title ?? '').trim()
  const text = (input.text ?? '').trim()
  const url = (input.url ?? '').trim()
  const parts: string[] = []
  if (title !== '' && ((text === '' && url === '') || (!text.includes(title) && title !== url))) parts.push(title)
  if (text !== '') parts.push(text)
  if (url !== '' && !text.includes(url)) parts.push(url)
  return parts.join('\n')
}

export function sharedIdFrom(search: string): string | null {
  const id = new URLSearchParams(search).get(SHARED_PARAM)
  return id !== null && SAFE_ID.test(id) ? id : null
}

export function withoutShared(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(SHARED_PARAM)
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}

export const metaKey = (id: string): string => `${SHARE_TARGET_PATH}/${id}/meta`
export const fileKey = (id: string, index: number): string => `${SHARE_TARGET_PATH}/${id}/file/${index}`

export function isSharedMeta(x: unknown): x is SharedMeta {
  if (!x || typeof x !== 'object') return false
  const { text, files } = x as { text?: unknown; files?: unknown }
  if (typeof text !== 'string' || !Array.isArray(files)) return false
  return files.every((f) => {
    if (!f || typeof f !== 'object') return false
    const { name, type } = f as { name?: unknown; type?: unknown }
    return typeof name === 'string' && typeof type === 'string'
  })
}

export function mergeSharedDraft(existing: string, incoming: string): string {
  if (incoming === '') return existing
  return existing.trim() === '' ? incoming : `${existing}\n${incoming}`
}
