import { mkdtemp, readFile, readdir, rm, stat, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isPublicKey, type Embed, type EmbedInput } from '@zumibot/shared/embeds'
import { EmbedStore } from '../../../src/core/embeds/embedStore'

const input = (o: Partial<EmbedInput> = {}): EmbedInput => ({
  name: 'Shop',
  agent: 'a',
  folder: '/srv/docs',
  origins: ['https://example.com'],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30,
  ...o
})

let dir: string
let file: string
let n: number
let k: number
const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'
const make = () =>
  new EmbedStore({
    file,
    now: () => 1000 + n,
    newId: () => `id${++n}`,
    randomKey: () => (k++, 'pk_') + Array.from({ length: 22 }, (_, i) => alphabet[(k * 7 + i) % alphabet.length]).join('')
  })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'embeds-'))
  file = join(dir, 'embeds.json')
  n = 0
  k = 0
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('EmbedStore', () => {
  it('starts empty when the file is missing, without writing one', async () => {
    const s = make()
    await s.load()
    expect(s.list()).toEqual([])
    expect(await readdir(dir)).toEqual([])
  })

  it('creates an embed that byKey and get find', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    expect(isPublicKey(e.publicKey)).toBe(true)
    expect(e.id).toBe('id1')
    expect(e.createdAt).toBe(1001)
    expect(s.byKey(e.publicKey)?.id).toBe(e.id)
    expect(s.get(e.id)).toEqual(e)
    expect(s.list()).toHaveLength(1)
    expect(s.get('nope')).toBeNull()
    expect(s.byKey('pk_nope')).toBeNull()
  })

  it('rotateKey changes the key and the old one stops resolving', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    const r = await s.rotateKey(e.id)
    expect(r.publicKey).not.toBe(e.publicKey)
    expect(isPublicKey(r.publicKey)).toBe(true)
    expect(s.byKey(e.publicKey)).toBeNull()
    expect(s.byKey(r.publicKey)?.id).toBe(e.id)
  })

  it('keeps data across a new store on the same file', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input({ greeting: 'Hi' }))
    const s2 = make()
    await s2.load()
    expect(s2.get(e.id)).toEqual(e)
    expect(s2.byKey(e.publicKey)?.id).toBe(e.id)
  })

  it('update replaces the owner fields and keeps id, key and createdAt', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input({ greeting: 'Hi' }))
    const u = await s.update(e.id, input({ name: 'Renamed' }))
    expect(u).toMatchObject({ id: e.id, publicKey: e.publicKey, createdAt: e.createdAt, name: 'Renamed' })
    expect(u.greeting).toBeUndefined()
    await expect(s.update('nope', input())).rejects.toThrow(/not found/i)
  })

  it('update with another agent lifts agentMissing', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    await s.markAgentMissing('a')
    const u = await s.update(e.id, input({ agent: 'b' }))
    expect(u.agentMissing).toBeUndefined()
    expect(u.enabled).toBe(true)
  })

  it('renameAgent moves embeds', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    const other = await s.create(input({ agent: 'z' }))
    expect(await s.renameAgent('a', 'b')).toBe(1)
    expect(s.get(e.id)?.agent).toBe('b')
    expect(s.get(other.id)?.agent).toBe('z')
    expect(await s.renameAgent('a', 'b')).toBe(0)
    const s2 = make()
    await s2.load()
    expect(s2.get(e.id)?.agent).toBe('b')
  })

  it('markAgentMissing turns matching embeds off', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    const other = await s.create(input({ agent: 'z' }))
    expect(await s.markAgentMissing('a')).toBe(1)
    expect(s.get(e.id)).toMatchObject({ enabled: false, agentMissing: true })
    expect(s.get(other.id)?.enabled).toBe(true)
  })

  it('remove deletes the embed and its key', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    await s.remove(e.id)
    expect(s.get(e.id)).toBeNull()
    expect(s.byKey(e.publicKey)).toBeNull()
    await expect(s.remove(e.id)).resolves.toBeUndefined()
  })

  it('loads a corrupt file as empty and leaves it until the first write', async () => {
    await writeFile(file, '{not json')
    const s = make()
    await s.load()
    expect(s.list()).toEqual([])
    expect(await readFile(file, 'utf8')).toBe('{not json')
    await s.create(input())
    const s2 = make()
    await s2.load()
    expect(s2.list()).toHaveLength(1)
  })

  it('drops entries that are not embeds', async () => {
    await writeFile(file, JSON.stringify({ v: 1, embeds: [null, { id: 1 }, 'x'] }))
    const s = make()
    await s.load()
    expect(s.list()).toEqual([])
  })

  it('writes through a temp file and leaves none behind', async () => {
    const s = make()
    await s.load()
    await s.create(input())
    await s.create(input())
    expect(await readdir(dir)).toEqual(['embeds.json'])
    // Windows has no POSIX mode bits.
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('onChange fires on update and remove (null) and stops after unsubscribe', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    const seen: [Embed | null, string][] = []
    const off = s.onChange((x, id) => seen.push([x, id]))
    const u = await s.update(e.id, input({ name: 'N' }))
    await s.remove(e.id)
    expect(seen).toEqual([
      [u, e.id],
      [null, e.id]
    ])
    off()
    const e2 = await s.create(input())
    await s.update(e2.id, input({ name: 'M' }))
    expect(seen).toHaveLength(2)
  })

  // chmod on a folder does not stop writes on Windows.
  it.skipIf(process.platform === 'win32')('a failed write leaves memory as it was', async () => {
    const s = make()
    await s.load()
    const e = await s.create(input())
    await chmod(dir, 0o500)
    try {
      await expect(s.update(e.id, input({ name: 'X' }))).rejects.toThrow()
    } finally {
      await chmod(dir, 0o700)
    }
    expect(s.get(e.id)?.name).toBe('Shop')
  })

  it('serialises concurrent writes', async () => {
    const s = make()
    await s.load()
    await Promise.all([s.create(input()), s.create(input()), s.create(input())])
    const s2 = make()
    await s2.load()
    expect(s2.list()).toHaveLength(3)
  })
})
