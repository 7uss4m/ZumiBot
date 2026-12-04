import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import { BACKUP_MANIFEST, BACKUP_TEXT, parseManifest, type BackupManifest } from '@zumibot/shared/backup'
import { claudeIncluded, keptHere, safeRelPath } from './backupScope'

/** The message is always a BACKUP_TEXT sentence, safe to show: never a path or a value. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

const S_IFMT = 0o170000
const S_IFREG = 0o100000
const MANIFEST_MAX = 64 * 1024
// Room kept free past the unpacked size, so a restore never fills the disk the server writes to.
export const DISK_MARGIN = 256 * 1024 * 1024

// autoClose off: the entries are listed first and read after the list ends, which would close the file.
function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(
      file,
      { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true, decodeStrings: true },
      (err, zip) => (err || !zip ? reject(new BackupError(BACKUP_TEXT.damaged)) : resolve(zip))
    )
  )
}

function readStream(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) =>
    zip.openReadStream(entry, (err, s) => (err || !s ? reject(new BackupError(BACKUP_TEXT.damaged)) : resolve(s)))
  )
}

/** Where an entry goes under the stage folder, or null to skip it (a folder entry, a link, a part this server keeps its own). */
export function stagePathOf(entry: Pick<yauzl.Entry, 'fileName' | 'externalFileAttributes' | 'versionMadeBy'>): string | null {
  const name = entry.fileName
  if (name.endsWith('/')) return null
  // A Unix entry says its type; anything but a regular file (a link above all) is never written.
  const type = (entry.externalFileAttributes >>> 16) & S_IFMT
  if (entry.versionMadeBy >> 8 === 3 && type !== 0 && type !== S_IFREG) return null
  if (!safeRelPath(name)) return null
  const [root, ...rest] = name.split('/')
  const rel = rest.join('/')
  if (!rel) return null
  if (root === 'data') return keptHere(rest[0]!) ? null : `data/${rel}`
  if (root === 'claude') return claudeIncluded(rel) ? `claude/${rel}` : null
  return null
}

const modeOf = (entry: yauzl.Entry): number => (((entry.externalFileAttributes >>> 16) & 0o100) !== 0 ? 0o700 : 0o600)

export interface Unpacked {
  manifest: BackupManifest
  files: number
  bytes: number
}

/**
 * Checks the zip and unpacks it into `stage` (`data/` and `claude/`), before anything of this server is touched. The manifest
 * must come first; the whole unpacked size must fit on the disk with room to spare. Entries this server keeps its own, or
 * outside the backup's parts, are skipped; a path that leaves the stage folder is never formed (safeRelPath).
 */
export async function unpackBackup(file: string, stage: string, free: (dir: string) => Promise<number> = freeBytes): Promise<Unpacked> {
  const zip = await openZip(file)
  try {
    if (zip.entryCount < 1) throw new BackupError(BACKUP_TEXT.notBackup)
    const entries = await listEntries(zip)
    const first = entries[0]!
    if (first.fileName !== BACKUP_MANIFEST || first.uncompressedSize > MANIFEST_MAX) throw new BackupError(BACKUP_TEXT.notBackup)
    let manifest: BackupManifest | 'newer' | null
    try {
      manifest = parseManifest(JSON.parse((await streamToBuffer(await readStream(zip, first))).toString('utf8')))
    } catch (err) {
      if (err instanceof BackupError) throw err
      manifest = null
    }
    if (manifest === 'newer') throw new BackupError(BACKUP_TEXT.newerFormat)
    if (manifest === null) throw new BackupError(BACKUP_TEXT.notBackup)

    const wanted = entries.slice(1).flatMap((e) => {
      const to = stagePathOf(e)
      return to === null ? [] : [{ e, to }]
    })
    const bytes = wanted.reduce((n, w) => n + w.e.uncompressedSize, 0)
    await mkdir(stage, { recursive: true, mode: 0o700 })
    if ((await free(stage)) < bytes + DISK_MARGIN) throw new BackupError(BACKUP_TEXT.noSpace)
    for (const { e, to } of wanted) {
      const path = join(stage, to)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      // wx: a name the zip holds twice is a damaged backup, never a silent overwrite.
      try {
        await pipeline(await readStream(zip, e), createWriteStream(path, { flags: 'wx', mode: modeOf(e) }))
      } catch (err) {
        if (err instanceof BackupError) throw err
        throw new BackupError(BACKUP_TEXT.damaged)
      }
    }
    return { manifest, files: wanted.length, bytes }
  } finally {
    zip.close()
  }
}

/** Every entry, read through once: the manifest check and the size check need them all before anything is written. */
function listEntries(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const all: yauzl.Entry[] = []
    zip.on('entry', (e: yauzl.Entry) => {
      all.push(e)
      zip.readEntry()
    })
    zip.once('end', () => resolve(all))
    zip.once('error', () => reject(new BackupError(BACKUP_TEXT.damaged)))
    zip.readEntry()
  })
}

async function streamToBuffer(s: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = []
  let n = 0
  for await (const chunk of s as AsyncIterable<Buffer>) {
    n += chunk.length
    if (n > MANIFEST_MAX) throw new BackupError(BACKUP_TEXT.notBackup)
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

export async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir)
  return s.bavail * s.bsize
}

/** The chats and agents a stage holds, for the summary. A missing or unreadable file counts as none. */
export async function countStage(stage: string): Promise<{ chats: number; agents: number }> {
  let chats = 0
  try {
    const raw = JSON.parse(await readFile(join(stage, 'data', 'chats.json'), 'utf8')) as { chats?: unknown }
    if (Array.isArray(raw.chats)) chats = raw.chats.length
  } catch {
    // none
  }
  let agents = 0
  try {
    agents = (await readdir(join(stage, 'claude', 'agents'))).filter((n) => n.endsWith('.md')).length
  } catch {
    // none
  }
  return { chats, agents }
}
