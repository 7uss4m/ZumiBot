import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { MEDIA_PER_MESSAGE, mediaTypeOf, type MediaFile, type MediaKind } from '@zumibot/shared/media'

export interface ResolvedMedia {
  file: string // the real path, symlinks followed
  name: string
  size: number
  kind: MediaKind
  mime: string
}

/**
 * The file a reply's path names, or null. Only a regular file with a media extension whose real path is inside the chat's
 * own folder: a reply (or a crafted URL) naming anything else on the machine gets nothing.
 */
export async function resolveMedia(cwd: string, home: string, path: string): Promise<ResolvedMedia | null> {
  if (path.length === 0 || path.length > 4096 || path.includes('\0')) return null
  const type = mediaTypeOf(path)
  if (!type) return null
  const expanded = path === '~' || path.startsWith('~/') ? join(home, path.slice(1)) : path
  const asked = isAbsolute(expanded) ? expanded : resolve(cwd, expanded)
  try {
    const [root, file] = await Promise.all([realpath(cwd), realpath(asked)])
    const rel = relative(root, file)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
    // The real path's extension too: a link named clip.mp4 pointing at a key file stays unserved.
    const real = mediaTypeOf(file)
    if (!real) return null
    const s = await stat(file)
    if (!s.isFile()) return null
    return { file, name: basename(file), size: s.size, kind: real.kind, mime: real.mime }
  } catch {
    return null
  }
}

/** The paths that name a servable file, in the order asked; a file named twice (`out/a.mp4` and its full path) once. */
export async function listMedia(cwd: string, home: string, paths: string[]): Promise<MediaFile[]> {
  const found = await Promise.all(paths.slice(0, MEDIA_PER_MESSAGE).map((p) => resolveMedia(cwd, home, p)))
  const seen = new Set<string>()
  return found.flatMap((m, i) => {
    if (!m || seen.has(m.file)) return []
    seen.add(m.file)
    return [{ path: paths[i]!, name: m.name, size: m.size, kind: m.kind }]
  })
}
