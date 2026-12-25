import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { finished, pipeline } from 'node:stream/promises'
import type yauzl from 'yauzl'
import type { SideQuestion } from '@zumibot/shared/btw'
import { isChatMode, isEffort } from '@zumibot/shared/chatRun'
import { emptyDispatch, type DispatchFile } from '@zumibot/shared/dispatch'
import { CARRIED_KEYS, TELEPORT_CAPS, TELEPORT_TEXT, TELEPORT_V, type CarriedMeta } from '@zumibot/shared/teleport'
import type { ChatItem } from '@zumibot/shared/types'
import { safeRelPath } from '../backup/backupScope'
import { listEntries, openZip, readStream, streamToBuffer } from '../backup/safeUnzip'
import { DISK_MARGIN, freeBytes } from '../backup/unpackBackup'
import { ZipWriter } from '../backup/zipWriter'
import type { Versions } from '../chat/versions'

// One chat as a zip (docs/architecture/teleport.md). The reader trusts nothing: the bytes come from another machine.

const MANIFEST = 'teleport.json'
const MANIFEST_MAX = 1024 * 1024
export const PACK_NAME = 'git/objects.pack'
const PART = { items: 'chat/items.json', versions: 'chat/versions.json', side: 'chat/btw.json', dispatch: 'chat/dispatch.json' } as const
const BOARD = 'chat/whiteboard.json'

export interface PackageFolder {
  kind: 'repo' | 'scratch'
  index: string
  work: string
  head: string | null
  branch: string | null
  base?: string
  sub: string
  ownBranch: boolean
}
export interface PackageManifest {
  v: typeof TELEPORT_V
  id: string
  chatId: string
  chat: CarriedMeta
  /** The chat's folder there, as it knew it; the roots are every spelling of its top, for the paths in its tool calls. */
  cwd: string
  /** The same place under the home folder, for a chat whose files stay behind. */
  homeRel: string | null
  roots: string[]
  /** null: the folder does not travel (neither a repo nor the chat's own). */
  folder: PackageFolder | null
}
export interface PackageParts {
  items: ChatItem[]
  versions: Versions
  side: SideQuestion[]
  dispatch: DispatchFile
}
export interface PackageSources {
  parts: PackageParts
  /** Absolute paths; a missing one is left out. */
  whiteboard: string | null
  attachmentsDir: string
  snapshotsDir: string
  /** Session id to its .jsonl (findSessions). */
  sessions: ReadonlyMap<string, string>
  pack: string | null
  ignored: { root: string; paths: readonly string[] }
}

const damaged = (): Error => new Error(TELEPORT_TEXT.damaged)
const SESSION = /^sessions\/[A-Za-z0-9-]+(?:\.jsonl|\/.+)$/
const ATTACHMENT = /^attachments\/[A-Za-z0-9-]+\/[^/]+$/
const SNAPSHOT = /^snapshots\/[0-9a-f]{64}$/
const FIXED = new Set<string>([...Object.values(PART), BOARD, PACK_NAME])

function knownName(name: string): boolean {
  if (!safeRelPath(name)) return false
  return (
    FIXED.has(name) ||
    ATTACHMENT.test(name) ||
    SNAPSHOT.test(name) ||
    SESSION.test(name) ||
    (name.startsWith('ignored/') && name.length > 8)
  )
}

async function filesUnder(dir: string, at = ''): Promise<string[]> {
  const entries = await readdir(join(dir, at), { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []
    throw e
  })
  const out: string[] = []
  for (const e of entries) {
    const rel = at ? `${at}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await filesUnder(dir, rel)))
    else if (e.isFile()) out.push(rel)
  }
  return out
}

export async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export async function writePackage(file: string, m: PackageManifest, src: PackageSources): Promise<{ bytes: number; sha256: string }> {
  const out = createWriteStream(file, { flags: 'wx', mode: 0o600 })
  const closed = finished(out)
  closed.catch(() => {}) // Awaited below; a failure before that must not be an unhandled rejection.
  try {
    const zip = new ZipWriter(out)
    const at = new Date()
    const json = (name: string, v: unknown): Promise<void> => zip.addBuffer(name, Buffer.from(JSON.stringify(v)), at)
    const add = async (name: string, path: string, need: boolean): Promise<void> => {
      if (!knownName(name)) throw new Error(TELEPORT_TEXT.fileName)
      if (!(await zip.addFile(name, path, false)) && need) throw new Error(TELEPORT_TEXT.changed)
    }
    await json(MANIFEST, m)
    for (const k of ['items', 'versions', 'side', 'dispatch'] as const) await json(PART[k], src.parts[k])
    if (src.whiteboard) await add(BOARD, src.whiteboard, false)
    for (const p of await filesUnder(src.attachmentsDir)) await add(`attachments/${p}`, join(src.attachmentsDir, p), true)
    for (const p of await filesUnder(src.snapshotsDir)) {
      // An atomic write cut short may have left its temp file there.
      if (SNAPSHOT.test(`snapshots/${p}`)) await add(`snapshots/${p}`, join(src.snapshotsDir, p), true)
    }
    for (const [id, path] of src.sessions) {
      await add(`sessions/${id}.jsonl`, path, true)
      const beside = join(dirname(path), id)
      for (const p of await filesUnder(beside)) await add(`sessions/${id}/${p}`, join(beside, p), true)
    }
    if (src.pack) await add(PACK_NAME, src.pack, true)
    for (const p of src.ignored.paths) await add(`ignored/${p}`, join(src.ignored.root, p), true)
    await zip.finish()
    out.end()
    await closed
  } catch (e) {
    out.destroy()
    await closed.catch(() => {})
    await rm(file, { force: true })
    throw e
  }
  return { bytes: (await stat(file)).size, sha256: await sha256Of(file) }
}

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const text = (x: unknown, max = 4096): x is string => typeof x === 'string' && x.length <= max && !x.includes('\0')
const only = (x: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(x).every((k) => keys.includes(k))
const sha = (x: unknown): boolean => typeof x === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x)
const ID = /^[A-Za-z0-9-]{1,128}$/

function isChat(x: unknown): x is CarriedMeta {
  return (
    object(x) &&
    only(x, CARRIED_KEYS) &&
    text(x.agentName, 200) &&
    x.agentName !== '' &&
    typeof x.title === 'string' &&
    Number.isFinite(x.createdAt) &&
    Number.isFinite(x.updatedAt) &&
    (x.sessionId === null || (typeof x.sessionId === 'string' && ID.test(x.sessionId))) &&
    (x.permissionMode === undefined || isChatMode(x.permissionMode)) &&
    (x.effort === undefined || isEffort(x.effort)) &&
    (x.model === undefined || text(x.model, 200))
  )
}

function isFolder(x: unknown): x is PackageFolder {
  return (
    object(x) &&
    only(x, ['kind', 'index', 'work', 'head', 'branch', 'base', 'sub', 'ownBranch']) &&
    (x.kind === 'repo' || x.kind === 'scratch') &&
    sha(x.index) &&
    sha(x.work) &&
    (x.head === null || sha(x.head)) &&
    (x.branch === null || text(x.branch, 1024)) &&
    (x.base === undefined || sha(x.base)) &&
    (x.sub === '' || (typeof x.sub === 'string' && safeRelPath(x.sub))) &&
    typeof x.ownBranch === 'boolean'
  )
}

export function parseManifest(x: unknown): PackageManifest | null {
  return object(x) &&
    only(x, ['v', 'id', 'chatId', 'chat', 'cwd', 'homeRel', 'roots', 'folder']) &&
    x.v === TELEPORT_V &&
    typeof x.id === 'string' &&
    ID.test(x.id) &&
    typeof x.chatId === 'string' &&
    ID.test(x.chatId) &&
    text(x.cwd) &&
    (x.homeRel === null || (typeof x.homeRel === 'string' && safeRelPath(x.homeRel))) &&
    Array.isArray(x.roots) &&
    x.roots.length <= 4 &&
    x.roots.every((r) => text(r) && r !== '') &&
    isChat(x.chat) &&
    (x.folder === null || isFolder(x.folder))
    ? (x as unknown as PackageManifest)
    : null
}

/** Checks the whole zip and unpacks it into `stage`, which must be new. Nothing outside it is touched. */
export async function readPackage(
  file: string,
  stage: string,
  free: (dir: string) => Promise<number> = freeBytes
): Promise<PackageManifest> {
  const zip = await openZip(file, damaged)
  try {
    if (zip.entryCount < 1) throw damaged()
    const entries = await listEntries(zip, damaged)
    const first = entries[0]!
    if (first.fileName !== MANIFEST || first.uncompressedSize > MANIFEST_MAX) throw damaged()
    let manifest: PackageManifest | null = null
    try {
      const raw = await streamToBuffer(await readStream(zip, first, damaged), MANIFEST_MAX, damaged)
      manifest = parseManifest(JSON.parse(raw.toString('utf8')))
    } catch {
      // Damaged, said below.
    }
    if (!manifest) throw damaged()
    // Any case: two names a Mac's disk holds as one file would overwrite each other.
    const seen = new Set<string>()
    let bytes = 0
    let ignored = 0
    for (const e of entries.slice(1)) {
      const key = e.fileName.normalize('NFC').toLowerCase()
      if (!knownName(e.fileName) || !regular(e) || seen.has(key)) throw damaged()
      seen.add(key)
      bytes += e.uncompressedSize
      if (e.fileName.startsWith('ignored/') && (++ignored > TELEPORT_CAPS.ignoredFiles || e.uncompressedSize > TELEPORT_CAPS.ignoredBytes))
        throw damaged()
    }
    for (const name of Object.values(PART)) if (!seen.has(name)) throw damaged()
    if (seen.has(PACK_NAME) !== (manifest.folder !== null)) throw damaged()
    await mkdir(stage, { recursive: true, mode: 0o700 })
    if ((await free(stage)) < bytes + DISK_MARGIN) throw new Error(TELEPORT_TEXT.disk)
    for (const e of entries.slice(1)) {
      const path = join(stage, e.fileName)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await pipeline(await readStream(zip, e, damaged), createWriteStream(path, { flags: 'wx', mode: 0o600 })).catch(() => {
        throw damaged()
      })
    }
    return manifest
  } finally {
    zip.close()
  }
}

function regular(e: yauzl.Entry): boolean {
  const type = (e.externalFileAttributes >>> 16) & 0o170000
  return type === 0 || type === 0o100000
}

/** The chat's own files out of an unpacked stage. */
export async function readParts(stage: string): Promise<PackageParts> {
  const read = async (name: string): Promise<unknown> => {
    try {
      return JSON.parse(await readFile(join(stage, name), 'utf8')) as unknown
    } catch {
      throw damaged()
    }
  }
  const [items, versions, side, dispatch] = [
    await read(PART.items),
    await read(PART.versions),
    await read(PART.side),
    await read(PART.dispatch)
  ]
  const isItem = (i: unknown): boolean => object(i) && typeof i.type === 'string' && typeof i.id === 'string' && ID.test(i.id)
  const isStored = (v: unknown): boolean => v === null || (object(v) && isItem(v.user) && Array.isArray(v.tail) && v.tail.every(isItem))
  const isSet = (s: unknown): boolean => object(s) && Number.isSafeInteger(s.current) && Array.isArray(s.list) && s.list.every(isStored)
  if (!Array.isArray(items) || !items.every(isItem)) throw damaged()
  if (!object(versions) || !Object.values(versions).every(isSet)) throw damaged()
  if (!Array.isArray(side) || !side.every((q) => object(q) && typeof q.id === 'string' && typeof q.question === 'string')) throw damaged()
  if (!object(dispatch) || !Array.isArray(dispatch.entries) || !dispatch.entries.every(object)) throw damaged()
  return {
    items: items as ChatItem[],
    versions: versions as Versions,
    side: side as unknown as SideQuestion[],
    dispatch: { ...emptyDispatch(), entries: dispatch.entries as unknown as DispatchFile['entries'] }
  }
}
