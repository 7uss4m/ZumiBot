import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { PACK_LIMITS, PACK_TEXT } from '@zumibot/shared/agentPack'

/** The message is always a PACK_TEXT sentence, safe to show: it never names a zip path or a value. */
export class PackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackError'
  }
}

const EOCD_SIG = 0x06054b50
const CEN_SIG = 0x02014b50
const LOC_SIG = 0x04034b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const EOCD_SIZE = 22
const CEN_SIZE = 46
const LOC_SIZE = 30
const MAX32 = 0xffffffff

// Own table: zlib.crc32 needs Node 22.2 and the engines field allows 22.0.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

interface Entry {
  name: string
  method: number
  crc: number
  csize: number
  usize: number
  offset: number
}

function validName(name: string, limits: typeof PACK_LIMITS): boolean {
  if (!name || name.length > limits.nameChars) return false
  // Backslashes and drive letters are Windows path tricks; control chars include NUL.
  if (/[\\\u0000-\u001f\u007f]/.test(name) || /^[a-zA-Z]:/.test(name)) return false
  const parts = name.split('/')
  if (parts.length > limits.depth) return false
  // Empty segments cover a leading "/", "a//b" and a trailing "/" (a directory entry).
  return parts.every((p) => p !== '' && p !== '.' && p !== '..')
}

function findEocd(buf: Buffer): number {
  if (buf.length < EOCD_SIZE) throw new PackError(PACK_TEXT.notZip)
  const lowest = Math.max(0, buf.length - EOCD_SIZE - 0xffff)
  for (let pos = buf.length - EOCD_SIZE; pos >= lowest; pos--) {
    if (buf.readUInt32LE(pos) !== EOCD_SIG) continue
    // The comment must end exactly at the end of the file, else this is bytes inside a comment.
    if (pos + EOCD_SIZE + buf.readUInt16LE(pos + 20) === buf.length) return pos
  }
  throw new PackError(PACK_TEXT.notZip)
}

function readDirectory(buf: Buffer, limits: typeof PACK_LIMITS): Entry[] {
  const eocd = findEocd(buf)
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG) throw new PackError(PACK_TEXT.unsupported)
  const disk = buf.readUInt16LE(eocd + 4)
  const cdDisk = buf.readUInt16LE(eocd + 6)
  const onDisk = buf.readUInt16LE(eocd + 8)
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) throw new PackError(PACK_TEXT.unsupported)
  if (count === 0xffff || cdSize === MAX32 || cdOffset === MAX32) throw new PackError(PACK_TEXT.unsupported)
  if (count > limits.entries) throw new PackError(PACK_TEXT.tooMany)
  if (cdOffset + cdSize > eocd) throw new PackError(PACK_TEXT.notZip)

  const entries: Entry[] = []
  const seen = new Set<string>()
  let total = 0
  let pos = cdOffset
  for (let i = 0; i < count; i++) {
    if (pos + CEN_SIZE > eocd || buf.readUInt32LE(pos) !== CEN_SIG) throw new PackError(PACK_TEXT.notZip)
    const flags = buf.readUInt16LE(pos + 8)
    const method = buf.readUInt16LE(pos + 10)
    const crc = buf.readUInt32LE(pos + 16)
    const csize = buf.readUInt32LE(pos + 20)
    const usize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const entryDisk = buf.readUInt16LE(pos + 34)
    const attrs = buf.readUInt32LE(pos + 38)
    const offset = buf.readUInt32LE(pos + 42)
    const end = pos + CEN_SIZE + nameLen + extraLen + commentLen
    if (end > eocd) throw new PackError(PACK_TEXT.notZip)

    let name: string
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(pos + CEN_SIZE, pos + CEN_SIZE + nameLen))
    } catch {
      throw new PackError(PACK_TEXT.unsafeEntry)
    }
    if (!validName(name, limits)) throw new PackError(PACK_TEXT.unsafeEntry)
    const key = name.toLowerCase()
    if (seen.has(key)) throw new PackError(PACK_TEXT.unsafeEntry)
    seen.add(key)
    // A symlink would let a later unzip of this pack escape its folder.
    if (((attrs >>> 16) & 0o170000) === 0o120000) throw new PackError(PACK_TEXT.unsafeEntry)

    // Bit 0 encrypted, bit 3 sizes in a data descriptor (the central record has them, but we read one shape only).
    if (flags & 0x9 || entryDisk !== 0) throw new PackError(PACK_TEXT.unsupported)
    if (method !== 0 && method !== 8) throw new PackError(PACK_TEXT.unsupported)
    if (csize === MAX32 || usize === MAX32 || offset === MAX32) throw new PackError(PACK_TEXT.unsupported)

    // Declared sizes are checked before anything inflates; the inflate below checks the real bytes.
    if (usize > limits.fileBytes) throw new PackError(PACK_TEXT.tooBig)
    total += usize
    if (total > limits.totalBytes) throw new PackError(PACK_TEXT.tooBig)
    // Small entries are already bounded by maxOutputLength and the size caps; only big ones can be a bomb.
    if (usize >= limits.ratioMinBytes && usize / Math.max(csize, 1) > limits.ratio) throw new PackError(PACK_TEXT.tooBig)
    entries.push({ name, method, crc, csize, usize, offset })
    pos = end
  }
  return entries
}

function readEntry(buf: Buffer, e: Entry): Buffer {
  if (e.offset + LOC_SIZE > buf.length || buf.readUInt32LE(e.offset) !== LOC_SIG) throw new PackError(PACK_TEXT.notZip)
  const nameLen = buf.readUInt16LE(e.offset + 26)
  const extraLen = buf.readUInt16LE(e.offset + 28)
  const start = e.offset + LOC_SIZE + nameLen + extraLen
  if (start + e.csize > buf.length) throw new PackError(PACK_TEXT.notZip)
  // The local name must be the one we validated, or a reader that trusts it would see another path.
  if (buf.subarray(e.offset + LOC_SIZE, e.offset + LOC_SIZE + nameLen).toString('utf8') !== e.name) {
    throw new PackError(PACK_TEXT.notZip)
  }
  const raw = buf.subarray(start, start + e.csize)
  let data: Buffer
  if (e.method === 0) {
    if (e.csize !== e.usize) throw new PackError(PACK_TEXT.notZip)
    data = Buffer.from(raw)
  } else {
    try {
      // Capped at the declared size, so a header that lies about it still stops here.
      data = inflateRawSync(raw, { maxOutputLength: Math.max(e.usize, 1) })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      throw new PackError(err instanceof RangeError || code === 'ERR_BUFFER_TOO_LARGE' ? PACK_TEXT.tooBig : PACK_TEXT.notZip)
    }
  }
  if (data.length !== e.usize || crc32(data) !== e.crc) throw new PackError(PACK_TEXT.notZip)
  return data
}

/** Reads every entry into memory, keyed by name; nothing is ever extracted by path. */
export function readZip(buf: Buffer, limits: typeof PACK_LIMITS = PACK_LIMITS): Map<string, Buffer> {
  const entries = readDirectory(buf, limits)
  const out = new Map<string, Buffer>()
  for (const e of entries) out.set(e.name, readEntry(buf, e))
  return out
}

/** Deterministic archive: fixed timestamps, Unix attributes, 0644 or 0755 only. */
export function writeZip(files: { name: string; data: Buffer; exec?: boolean }[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8')
    const body = deflateRawSync(f.data)
    const crc = crc32(f.data)
    const local = Buffer.alloc(LOC_SIZE)
    local.writeUInt32LE(LOC_SIG, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12) // 1980-01-01
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    const cen = Buffer.alloc(CEN_SIZE)
    cen.writeUInt32LE(CEN_SIG, 0)
    cen.writeUInt16LE((3 << 8) | 20, 4) // made by Unix
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x0800, 8)
    cen.writeUInt16LE(8, 10)
    cen.writeUInt16LE(0, 12)
    cen.writeUInt16LE(0x0021, 14)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(body.length, 20)
    cen.writeUInt32LE(f.data.length, 24)
    cen.writeUInt16LE(name.length, 28)
    cen.writeUInt32LE((f.exec ? 0o100755 : 0o100644) * 0x10000, 38)
    cen.writeUInt32LE(offset, 42)

    parts.push(local, name, body)
    central.push(cen, name)
    offset += LOC_SIZE + name.length + body.length
  }
  const cd = Buffer.concat(central)
  const eocd = Buffer.alloc(EOCD_SIZE)
  eocd.writeUInt32LE(EOCD_SIG, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cd, eocd])
}
