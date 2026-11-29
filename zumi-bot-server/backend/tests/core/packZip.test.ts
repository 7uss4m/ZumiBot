import { describe, expect, it } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { PACK_LIMITS, PACK_TEXT } from '@zumibot/shared/agentPack'
import { PackError, crc32, readZip, writeZip } from '../../src/core/packs/zipFormat'

interface RawEntry {
  name: string
  data: string | Buffer
  mode?: number
  declaredSize?: number
  stored?: boolean
  zip64?: boolean
  encrypted?: boolean
  method12?: boolean
  badCrc?: boolean
  localName?: string
}

/** Writes raw records so headers can lie; the real writer never would. */
function rawZip(entries: RawEntry[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const data = Buffer.from(e.data)
    const body = e.stored ? data : deflateRawSync(data)
    const method = e.method12 ? 12 : e.stored ? 0 : 8
    const flags = e.encrypted ? 1 : 0
    const crc = e.badCrc ? 1 : crc32(data)
    const usize = e.declaredSize ?? data.length
    const csize = e.zip64 ? 0xffffffff : body.length
    const name = Buffer.from(e.name)
    const localName = Buffer.from(e.localName ?? e.name)

    const loc = Buffer.alloc(30)
    loc.writeUInt32LE(0x04034b50, 0)
    loc.writeUInt16LE(20, 4)
    loc.writeUInt16LE(flags, 6)
    loc.writeUInt16LE(method, 8)
    loc.writeUInt32LE(crc, 14)
    loc.writeUInt32LE(body.length, 18)
    loc.writeUInt32LE(usize, 22)
    loc.writeUInt16LE(localName.length, 26)

    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE((3 << 8) | 20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(flags, 8)
    cen.writeUInt16LE(method, 10)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(csize, 20)
    cen.writeUInt32LE(usize, 24)
    cen.writeUInt16LE(name.length, 28)
    cen.writeUInt32LE((e.mode ?? 0o100644) * 0x10000, 38)
    cen.writeUInt32LE(offset, 42)

    parts.push(loc, localName, body)
    central.push(cen, name)
    offset += 30 + localName.length + body.length
  }
  const cd = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cd, eocd])
}

describe('writeZip and readZip', () => {
  it('round-trips files and keeps the exec bit in the external attributes', () => {
    const zip = writeZip([
      { name: 'manifest.json', data: Buffer.from('{}') },
      { name: 'skills/a/run.sh', data: Buffer.from('x'), exec: true }
    ])
    const out = readZip(zip)
    expect([...out.keys()]).toEqual(['manifest.json', 'skills/a/run.sh'])
    expect(out.get('skills/a/run.sh')!.toString()).toBe('x')
    // Central record of the second file starts after the first: find it by signature.
    const cens: number[] = []
    for (let i = 0; i < zip.length - 4; i++) if (zip.readUInt32LE(i) === 0x02014b50) cens.push(i)
    expect(zip.readUInt32LE(cens[0]! + 38) >>> 16).toBe(0o100644)
    expect(zip.readUInt32LE(cens[1]! + 38) >>> 16).toBe(0o100755)
  })

  it('writes the same bytes for the same files', () => {
    const files = [{ name: 'a', data: Buffer.from('same') }]
    expect(writeZip(files).equals(writeZip(files))).toBe(true)
  })

  it('round-trips an empty archive, an empty file and non-ASCII names', () => {
    expect(readZip(writeZip([])).size).toBe(0)
    const out = readZip(writeZip([{ name: 'agents/é.md', data: Buffer.alloc(0) }]))
    expect(out.get('agents/é.md')!.length).toBe(0)
  })

  it('reads a stored entry', () => {
    expect(
      readZip(rawZip([{ name: 'a', data: 'hello', stored: true }]))
        .get('a')!
        .toString()
    ).toBe('hello')
  })

  it('reads an archive that ends with a zip comment', () => {
    const zip = writeZip([{ name: 'a', data: Buffer.from('x') }])
    zip.writeUInt16LE(4, zip.length - 2)
    expect(
      readZip(Buffer.concat([zip, Buffer.from('note')]))
        .get('a')!
        .toString()
    ).toBe('x')
  })
})

describe('readZip refuses hostile archives', () => {
  it.each(['../x', '/abs', 'a\\b', 'C:/x', 'a/../b', 'a\u0000b', 'a//b', 'x/', './a', 'a/./b', 'a\nb', 'a/b/c/d/e/f/g', 'x'.repeat(201)])(
    'refuses unsafe name %j',
    (name) => expect(() => readZip(rawZip([{ name, data: 'x' }]))).toThrow(PACK_TEXT.unsafeEntry)
  )

  it('accepts the deepest and longest allowed names', () => {
    expect(readZip(rawZip([{ name: 'a/b/c/d/e/f', data: 'x' }])).size).toBe(1)
    expect(readZip(rawZip([{ name: 'x'.repeat(200), data: 'x' }])).size).toBe(1)
  })

  it('refuses a name that is not valid UTF-8', () => {
    const zip = rawZip([{ name: 'ab', data: 'x' }])
    const at = zip.indexOf(Buffer.from('ab'), zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])))
    zip[at] = 0xff
    expect(() => readZip(zip)).toThrow(PACK_TEXT.unsafeEntry)
  })

  it('refuses duplicate names, case-insensitively', () =>
    expect(() =>
      readZip(
        rawZip([
          { name: 'agents/A.md', data: '' },
          { name: 'agents/a.md', data: '' }
        ])
      )
    ).toThrow(PACK_TEXT.unsafeEntry))

  it('refuses a symlink entry (unix mode 0o120000 in external attributes)', () =>
    expect(() => readZip(rawZip([{ name: 'agents/a.md', data: 'x', mode: 0o120777 }]))).toThrow(PACK_TEXT.unsafeEntry))

  it('refuses a local header that names another path than the central directory', () =>
    expect(() => readZip(rawZip([{ name: 'a', data: 'x', localName: 'b' }]))).toThrow(PACK_TEXT.notZip))

  it('refuses a declared size over 10 MB before inflating', () =>
    expect(() => readZip(rawZip([{ name: 'a', data: 'x', declaredSize: 10_485_761 }]))).toThrow(PACK_TEXT.tooBig))

  it('stops a lying header while inflating', () =>
    expect(() => readZip(rawZip([{ name: 'a', data: Buffer.alloc(2_000_000), declaredSize: 10 }]))).toThrow(PACK_TEXT.tooBig))

  it('refuses a compression ratio over 200:1 on an entry of 1 MiB or more', () =>
    expect(() => readZip(rawZip([{ name: 'a', data: Buffer.alloc(2_000_000) }]))).toThrow(PACK_TEXT.tooBig))

  it('lets a small, highly repetitive entry through', () => {
    const data = 'a'.repeat(100_000)
    expect(
      readZip(rawZip([{ name: 'a', data }]))
        .get('a')!
        .toString()
    ).toBe(data)
  })

  it('refuses more than 50 MB in total', () => {
    // 30 KB of noise repeated stays inside deflate's window, so each 4 MB entry is under the ratio cap.
    const noise = randomBytes(30_000)
    const data = Buffer.concat(Array.from({ length: Math.ceil(4_000_000 / noise.length) }, () => noise)).subarray(0, 4_000_000)
    const entries = Array.from({ length: 14 }, (_, i) => ({ name: `f${i}`, data }))
    expect(() => readZip(rawZip(entries))).toThrow(PACK_TEXT.tooBig)
    expect(readZip(rawZip(entries.slice(0, 12))).size).toBe(12)
  })

  it('refuses more than 1000 entries', () => {
    const many = Array.from({ length: PACK_LIMITS.entries + 1 }, (_, i) => ({ name: `f${i}`, data: 'x' }))
    expect(() => readZip(rawZip(many))).toThrow(PACK_TEXT.tooMany)
    expect(readZip(rawZip(many.slice(0, PACK_LIMITS.entries))).size).toBe(PACK_LIMITS.entries)
  })

  it.each(['zip64', 'encrypted', 'method12'])('refuses %s with PACK_TEXT.unsupported', (kind) =>
    expect(() => readZip(rawZip([{ name: 'a', data: 'x', [kind]: true }]))).toThrow(PACK_TEXT.unsupported)
  )

  it('refuses a zip64 end record', () => {
    const zip = writeZip([{ name: 'a', data: Buffer.from('x') }])
    zip.writeUInt16LE(0xffff, zip.length - 22 + 10)
    zip.writeUInt16LE(0xffff, zip.length - 22 + 8)
    expect(() => readZip(zip)).toThrow(PACK_TEXT.unsupported)
  })

  it('refuses a wrong checksum or a size that differs from the declared one', () => {
    expect(() => readZip(rawZip([{ name: 'a', data: 'x', badCrc: true }]))).toThrow(PACK_TEXT.notZip)
    expect(() => readZip(rawZip([{ name: 'a', data: 'xyz', declaredSize: 5 }]))).toThrow(PACK_TEXT.notZip)
  })

  it('refuses garbage and a truncated archive', () => {
    expect(() => readZip(Buffer.from('nope'))).toThrow(PACK_TEXT.notZip)
    expect(() => readZip(Buffer.alloc(1000))).toThrow(PACK_TEXT.notZip)
    const zip = writeZip([{ name: 'a', data: Buffer.from('x') }])
    expect(() => readZip(zip.subarray(0, zip.length - 5))).toThrow(PACK_TEXT.notZip)
  })

  it('throws PackError with a fixed sentence', () => {
    try {
      readZip(rawZip([{ name: '../secret', data: 'x' }]))
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(PackError)
      expect((err as Error).message).toBe(PACK_TEXT.unsafeEntry)
      expect((err as Error).message).not.toContain('secret')
    }
  })
})

describe('crc32', () => {
  it('matches a known vector', () => expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926))
  it('is zero for no bytes', () => expect(crc32(Buffer.alloc(0))).toBe(0))
})
