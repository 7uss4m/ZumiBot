import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import { BACKUP_FORMAT, BACKUP_MANIFEST, type BackupManifest } from '@zumibot/shared/backup'
import { CLAUDE_PARTS, claudeIncluded, keptHere } from './backupScope'
import { ZipWriter } from './zipWriter'

export interface BackupSource {
  dataDir: string
  claudeDir: string
  home: string
  version: string
  now(): number
}

/**
 * Regular files under `dir`, as `/`-separated paths relative to it, in a stable order. Sockets and other special files are
 * skipped. In the data folder links are skipped too (`follow` false): a backup holds plain files, and a link could point
 * anywhere on this machine. In ~/.claude they are followed, since agents and skills are often links into a dotfiles repo; each
 * real folder is walked once, so a loop ends. A folder that cannot be read is skipped, so one bad folder never stops the backup.
 */
async function* walk(dir: string, rel: string, keep: (rel: string) => boolean, follow: Set<string> | null): AsyncGenerator<string> {
  if (follow) {
    let real: string
    try {
      real = await realpath(join(dir, rel))
    } catch {
      return
    }
    if (follow.has(real)) return
    follow.add(real)
  }
  let names: string[]
  try {
    names = (await readdir(join(dir, rel))).sort()
  } catch {
    return
  }
  for (const name of names) {
    const r = rel ? `${rel}/${name}` : name
    if (!keep(r)) continue
    let st
    try {
      st = follow ? await stat(join(dir, r)) : await lstat(join(dir, r))
    } catch {
      continue
    }
    if (st.isDirectory()) yield* walk(dir, r, keep, follow)
    else if (st.isFile()) yield r
  }
}

/**
 * Streams the backup zip into `out`: the manifest first, then the data folder without what is kept on this machine
 * (backupScope.ts), then the ~/.claude parts. Files are read as they are now; each store writes its file whole (an atomic
 * rename), so every file is a complete version. The output is not ended here.
 */
export async function writeBackup(out: Writable, src: BackupSource): Promise<{ files: number }> {
  const zip = new ZipWriter(out)
  const manifest: BackupManifest = { format: BACKUP_FORMAT, createdAt: src.now(), version: src.version, home: src.home }
  await zip.addBuffer(BACKUP_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2)), new Date(manifest.createdAt))
  for await (const rel of walk(src.dataDir, '', (r) => r.includes('/') || !keptHere(r), null)) {
    await zip.addFile(`data/${rel}`, join(src.dataDir, rel), false)
  }
  const seen = new Set<string>()
  for (const part of CLAUDE_PARTS) {
    let st
    try {
      st = await stat(join(src.claudeDir, part))
    } catch {
      continue
    }
    if (st.isFile()) {
      if (claudeIncluded(part)) await zip.addFile(`claude/${part}`, join(src.claudeDir, part))
      continue
    }
    if (!st.isDirectory()) continue
    for await (const rel of walk(src.claudeDir, part, claudeIncluded, seen)) await zip.addFile(`claude/${rel}`, join(src.claudeDir, rel))
  }
  await zip.finish()
  return { files: zip.count - 1 }
}
