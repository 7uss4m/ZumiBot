import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { MEDIA_PER_MESSAGE, mediaTypeOf, servedTypeOf, type MediaFile, type MediaKind, type ServedKind } from '@zumibot/shared/media'
import type { ChatMeta } from '@zumibot/shared/types'

export interface ResolvedMedia<K extends ServedKind = MediaKind> {
  file: string // the real path, symlinks followed
  name: string
  size: number
  kind: K
  mime: string
}

// Where `agy` keeps what a session makes (generated images), per session id, outside the chat's folder.
const AGY_BRAIN = ['.gemini', 'antigravity-cli', 'brain']
const SESSION_RE = /^[A-Za-z0-9-]+$/

/**
 * The folders a chat's replies may show files from: the chat's own folder first (relative paths resolve there), then the
 * brain folder of each Antigravity session the chat or room holds.
 */
export function replyRoots(meta: Pick<ChatMeta, 'cwd' | 'sessionId' | 'sessionEngine' | 'group'>, home: string): string[] {
  const sessions: string[] = []
  if (meta.sessionEngine === 'agy' && meta.sessionId) sessions.push(meta.sessionId)
  for (const [member, id] of Object.entries(meta.group?.sessions ?? {}))
    if (id && meta.group?.sessionEngines?.[member] === 'agy') sessions.push(id)
  return [meta.cwd, ...sessions.filter((s) => SESSION_RE.test(s)).map((s) => join(home, ...AGY_BRAIN, s))]
}

async function inside(root: string, file: string): Promise<boolean> {
  try {
    const rel = relative(await realpath(root), file)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  } catch {
    return false
  }
}

async function resolveIn<K extends ServedKind>(
  roots: string[],
  home: string,
  path: string,
  typeOf: (p: string) => { kind: K; mime: string } | null
): Promise<ResolvedMedia<K> | null> {
  if (roots.length === 0 || path.length === 0 || path.length > 4096 || path.includes('\0')) return null
  if (!typeOf(path)) return null
  const expanded = path === '~' || path.startsWith('~/') ? join(home, path.slice(1)) : path
  const asked = isAbsolute(expanded) ? expanded : resolve(roots[0]!, expanded)
  try {
    const file = await realpath(asked)
    const hits = await Promise.all(roots.map((r) => inside(r, file)))
    if (!hits.some(Boolean)) return null
    // The real path's extension too: a link named clip.mp4 pointing at a key file stays unserved.
    const real = typeOf(file)
    if (!real) return null
    const s = await stat(file)
    if (!s.isFile()) return null
    return { file, name: basename(file), size: s.size, kind: real.kind, mime: real.mime }
  } catch {
    return null
  }
}

/**
 * The media file a reply's path names, or null. Only a regular file with a media extension whose real path is inside the
 * chat's own folder: a reply (or a crafted URL) naming anything else on the machine gets nothing.
 */
export function resolveMedia(cwd: string, home: string, path: string): Promise<ResolvedMedia | null> {
  return resolveIn([cwd], home, path, mediaTypeOf)
}

/** What the media route serves: a media file or a reply image (`servedTypeOf`) inside one of the chat's `replyRoots`. */
export function resolveServed(roots: string[], home: string, path: string): Promise<ResolvedMedia<ServedKind> | null> {
  return resolveIn(roots, home, path, servedTypeOf)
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
