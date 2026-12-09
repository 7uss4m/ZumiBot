import { open, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isSecretPath, MINIAPP_FILE_MAX, type MiniAppReadFileResult } from '@zumibot/shared/miniApps'

/**
 * Reads a UTF-8 regular file strictly contained inside `cwd` (following symlinks via `realpath`),
 * rejecting secret paths, directory escapes, binary files (NUL bytes), and files above `MINIAPP_FILE_MAX`.
 */
export async function readMiniAppFile(cwd: string, home: string, reqPath: string): Promise<MiniAppReadFileResult> {
  if (typeof reqPath !== 'string' || reqPath.length === 0 || reqPath.length > 4096 || reqPath.includes('\0')) {
    return { ok: false, error: 'Invalid path' }
  }
  if (isSecretPath(reqPath)) {
    return { ok: false, error: 'Access to secret files is denied' }
  }

  const expanded = reqPath === '~' || reqPath.startsWith('~/') || reqPath.startsWith('~\\') ? join(home, reqPath.slice(1)) : reqPath
  const asked = isAbsolute(expanded) ? expanded : resolve(cwd, expanded)

  try {
    const [realRoot, realFile] = await Promise.all([realpath(cwd), realpath(asked)])
    const rel = relative(realRoot, realFile)
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
      return { ok: false, error: 'Path is outside the chat folder' }
    }
    if (isSecretPath(rel)) {
      return { ok: false, error: 'Access to secret files is denied' }
    }

    const fh = await open(realFile, 'r')
    try {
      const s = await fh.stat()
      if (!s.isFile()) return { ok: false, error: 'Not a regular file' }
      if (s.size > MINIAPP_FILE_MAX) {
        return { ok: false, error: `File exceeds ${MINIAPP_FILE_MAX} byte limit` }
      }
      const buf = await fh.readFile()
      if (buf.length > MINIAPP_FILE_MAX) {
        return { ok: false, error: `File exceeds ${MINIAPP_FILE_MAX} byte limit` }
      }
      if (buf.includes(0)) {
        return { ok: false, error: 'Binary files are not supported' }
      }
      return { ok: true, content: buf.toString('utf8'), size: buf.length, name: basename(realFile) }
    } finally {
      await fh.close()
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { ok: false, error: 'File not found' }
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, error: 'Permission denied' }
    if (code === 'EISDIR') return { ok: false, error: 'Not a regular file' }
    return { ok: false, error: 'Failed to read file' }
  }
}
