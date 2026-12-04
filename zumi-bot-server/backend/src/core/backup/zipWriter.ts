import { constants, createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createDeflateRaw } from 'node:zlib'

// A streaming ZIP64 writer: one entry at a time, each file read once, the output's backpressure respected, so a backup of
// any size never sits in memory. Every entry is ZIP64 (sizes in a data descriptor), which unzip, macOS and Windows all read.
// packs/zipFormat.ts is the in-memory writer for small packs; it has no ZIP64.

const LOC_SIG = 0x04034b50
const DESC_SIG = 0x08074b50
const CEN_SIG = 0x02014b50
const ZIP64_EOCD_SIG = 0x06064b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const EOCD_SIG = 0x06054b50
const MAX16 = 0xffff
const MAX32 = 0xffffffff
const VERSION = 45 // ZIP64
const FLAGS = 0x0808 // bit 3: sizes in a data descriptor; bit 11: UTF-8 names
const DEFLATE = 8
const UNIX = 3

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crcUpdate(crc: number, buf: Uint8Array): number {
  let c = crc ^ MAX32
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ MAX32) >>> 0
}

function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()))
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

interface Written {
  name: Buffer
  crc: number
  csize: number
  usize: number
  offset: number
  time: number
  date: number
  mode: number
}

export class ZipWriter {
  private offset = 0
  private readonly entries: Written[] = []

  constructor(private readonly out: Writable) {}

  get count(): number {
    return this.entries.length
  }

  private write(buf: Buffer): Promise<void> {
    this.offset += buf.length
    if (this.out.destroyed) return Promise.reject(new Error('output closed'))
    if (this.out.write(buf)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = (): void => {
        this.out.off('drain', done)
        this.out.off('close', closed)
        resolve()
      }
      const closed = (): void => {
        this.out.off('drain', done)
        reject(new Error('output closed'))
      }
      this.out.once('drain', done)
      this.out.once('close', closed)
    })
  }

  private async entry(name: string, source: Readable, mtime: Date, mode: number): Promise<void> {
    const nameBuf = Buffer.from(name, 'utf8')
    const { time, date } = dosTime(mtime)
    const offset = this.offset
    const head = Buffer.alloc(30 + nameBuf.length + 20)
    head.writeUInt32LE(LOC_SIG, 0)
    head.writeUInt16LE(VERSION, 4)
    head.writeUInt16LE(FLAGS, 6)
    head.writeUInt16LE(DEFLATE, 8)
    head.writeUInt16LE(time, 10)
    head.writeUInt16LE(date, 12)
    head.writeUInt32LE(0, 14) // crc: in the descriptor
    head.writeUInt32LE(MAX32, 18)
    head.writeUInt32LE(MAX32, 22)
    head.writeUInt16LE(nameBuf.length, 26)
    head.writeUInt16LE(20, 28)
    nameBuf.copy(head, 30)
    // ZIP64 extra with zero sizes: it marks the descriptor's sizes as 8 bytes each.
    head.writeUInt16LE(0x0001, 30 + nameBuf.length)
    head.writeUInt16LE(16, 32 + nameBuf.length)
    await this.write(head)

    let crc = 0
    let usize = 0
    let csize = 0
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        crc = crcUpdate(crc, chunk)
        usize += chunk.length
        cb(null, chunk)
      }
    })
    const sink = new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        csize += chunk.length
        this.write(chunk).then(() => cb(), cb)
      }
    })
    await pipeline(source, count, createDeflateRaw(), sink)

    const desc = Buffer.alloc(24)
    desc.writeUInt32LE(DESC_SIG, 0)
    desc.writeUInt32LE(crc, 4)
    desc.writeBigUInt64LE(BigInt(csize), 8)
    desc.writeBigUInt64LE(BigInt(usize), 16)
    await this.write(desc)
    this.entries.push({ name: nameBuf, crc, csize, usize, offset, time, date, mode })
  }

  /** Adds a regular file. False when it is gone or no longer a regular file (it changed since it was listed): nothing is written. */
  async addFile(name: string, path: string, followLinks = true): Promise<boolean> {
    let fh
    try {
      // followLinks false: a file swapped for a link after it was listed is refused, not followed.
      fh = await open(path, followLinks ? constants.O_RDONLY : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    } catch {
      return false
    }
    // Opened first, then checked: the stream reads this very file, whatever replaces the name meanwhile.
    const st = await fh.stat()
    if (!st.isFile()) {
      await fh.close()
      return false
    }
    await this.entry(name, createReadStream('', { fd: fh, autoClose: true }), st.mtime, st.mode & 0o777)
    return true
  }

  async addBuffer(name: string, data: Buffer, mtime: Date): Promise<void> {
    await this.entry(name, Readable.from([data]), mtime, 0o600)
  }

  /** Writes the central directory and the end records. The output is not ended: the caller owns it. */
  async finish(): Promise<void> {
    const cdStart = this.offset
    for (const e of this.entries) {
      const rec = Buffer.alloc(46 + e.name.length + 28)
      rec.writeUInt32LE(CEN_SIG, 0)
      rec.writeUInt16LE((UNIX << 8) | VERSION, 4)
      rec.writeUInt16LE(VERSION, 6)
      rec.writeUInt16LE(FLAGS, 8)
      rec.writeUInt16LE(DEFLATE, 10)
      rec.writeUInt16LE(e.time, 12)
      rec.writeUInt16LE(e.date, 14)
      rec.writeUInt32LE(e.crc, 16)
      rec.writeUInt32LE(MAX32, 20)
      rec.writeUInt32LE(MAX32, 24)
      rec.writeUInt16LE(e.name.length, 28)
      rec.writeUInt16LE(28, 30)
      rec.writeUInt16LE(0, 32) // comment
      rec.writeUInt16LE(0, 34) // disk
      rec.writeUInt16LE(0, 36) // internal attributes
      rec.writeUInt32LE(((0o100000 | e.mode) << 16) >>> 0, 38) // a regular file, its permission bits
      rec.writeUInt32LE(MAX32, 42)
      e.name.copy(rec, 46)
      const x = 46 + e.name.length
      rec.writeUInt16LE(0x0001, x)
      rec.writeUInt16LE(24, x + 2)
      rec.writeBigUInt64LE(BigInt(e.usize), x + 4)
      rec.writeBigUInt64LE(BigInt(e.csize), x + 12)
      rec.writeBigUInt64LE(BigInt(e.offset), x + 20)
      await this.write(rec)
    }
    const cdSize = this.offset - cdStart
    const eocd64At = this.offset
    const end = Buffer.alloc(56 + 20 + 22)
    end.writeUInt32LE(ZIP64_EOCD_SIG, 0)
    end.writeBigUInt64LE(44n, 4)
    end.writeUInt16LE((UNIX << 8) | VERSION, 12)
    end.writeUInt16LE(VERSION, 14)
    end.writeUInt32LE(0, 16)
    end.writeUInt32LE(0, 20)
    end.writeBigUInt64LE(BigInt(this.entries.length), 24)
    end.writeBigUInt64LE(BigInt(this.entries.length), 32)
    end.writeBigUInt64LE(BigInt(cdSize), 40)
    end.writeBigUInt64LE(BigInt(cdStart), 48)
    end.writeUInt32LE(ZIP64_LOCATOR_SIG, 56)
    end.writeUInt32LE(0, 60)
    end.writeBigUInt64LE(BigInt(eocd64At), 64)
    end.writeUInt32LE(1, 72)
    end.writeUInt32LE(EOCD_SIG, 76)
    end.writeUInt16LE(0, 80)
    end.writeUInt16LE(0, 82)
    end.writeUInt16LE(MAX16, 84)
    end.writeUInt16LE(MAX16, 86)
    end.writeUInt32LE(MAX32, 88)
    end.writeUInt32LE(MAX32, 92)
    end.writeUInt16LE(0, 96)
    await this.write(end)
  }
}
