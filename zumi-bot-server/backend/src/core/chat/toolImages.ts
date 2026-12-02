import type { Attachment } from '@zumibot/shared/types'
import { INLINE_IMAGE_TYPES } from '@zumibot/shared/attachments'

/** One image block of a tool result, still base64 as the CLI wrote it. */
export interface ToolImage {
  mime: string
  data: string
}

// A screenshot tool answers one image; a few more covers a multi-shot result without letting a runaway one fill the disk.
export const TOOL_IMAGES_MAX = 6
// The API takes about 5 MiB of base64 per image; anything bigger never came from a real result.
const MAX_BASE64 = 7 * 1024 * 1024
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

/** The base64 image blocks of a tool_result's content, in order; anything else (a URL source, an odd type) is left out. */
export function imagesOf(content: unknown): ToolImage[] {
  if (!Array.isArray(content)) return []
  const out: ToolImage[] = []
  for (const p of content) {
    if (out.length >= TOOL_IMAGES_MAX) break
    const src = p && typeof p === 'object' && p.type === 'image' ? p.source : null
    if (!src || typeof src !== 'object' || src.type !== 'base64') continue
    const mime = typeof src.media_type === 'string' ? src.media_type : ''
    const data = typeof src.data === 'string' ? src.data : ''
    if (!INLINE_IMAGE_TYPES.includes(mime) || data === '' || data.length > MAX_BASE64 || !B64_RE.test(data)) continue
    out.push({ mime, data })
  }
  return out
}

/** The file name a captured image is kept under: `capture-<n>.<ext>`, counted from 1 within its result. */
export function captureName(index: number, mime: string): string {
  return `capture-${index + 1}.${EXT[mime] ?? 'png'}`
}

/** Where captured images are written: the chat's attachment store. A failed image is left out, never the turn's error. */
export interface ImageSink {
  saveImage(chatId: string, name: string, bytes: Uint8Array): Promise<Attachment | null>
}

export async function saveToolImages(sink: ImageSink, chatId: string, images: ToolImage[]): Promise<Attachment[]> {
  const out: Attachment[] = []
  for (const [i, img] of images.entries()) {
    const a = await sink.saveImage(chatId, captureName(i, img.mime), Buffer.from(img.data, 'base64')).catch(() => null)
    if (a) out.push(a)
  }
  return out
}
