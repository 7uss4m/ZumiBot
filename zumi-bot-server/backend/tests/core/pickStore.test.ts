import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PICK_UNSENT_MS } from '@zumibot/shared/picks'
import { symlinksWork } from '../support/platform'
import { PickStore, type PickRecord } from '../../src/core/picks/pickStore'

const box = { x: 1, y: 2, width: 3, height: 4, scrollX: 0, scrollY: 0, viewportWidth: 100, viewportHeight: 100 }
const rec = (id: string, over: Partial<PickRecord> = {}): PickRecord => ({
  id,
  chatId: 'chat-1',
  profileId: 'p',
  agent: 'a',
  url: 'https://x.test/',
  title: 't',
  label: 'button',
  selectors: ['#a'],
  box,
  html: '<b></b>',
  style: { color: 'red' },
  createdAt: 1000,
  ...over
})

let tmp: string
let root: string
let store: PickStore

beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'picks-'))
  root = join(tmp, 'browser-shots')
  store = new PickStore(root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(tmp, { recursive: true, force: true })
})

describe('PickStore', () => {
  it('add/get/list round-trip, file is 0600', async () => {
    await store.add(rec('aaaaaaaaaaaa'))
    await store.add(rec('bbbbbbbbbbbb', { label: 'link' }))
    expect((await store.get('chat-1', 'bbbbbbbbbbbb'))?.label).toBe('link')
    expect((await store.list('chat-1')).map((r) => r.id)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb'])
    expect(await store.get('chat-1', 'cccccccccccc')).toBeNull()
    expect(await store.list('chat-2')).toEqual([])
    const file = join(root, 'chat-1', 'picks.json')
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    if (process.platform !== 'win32') expect((await fs.stat(join(root, 'chat-1'))).mode & 0o777).toBe(0o700)
  })

  it('parallel adds all land', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => store.add(rec(`id${String(i).padStart(10, '0')}`))))
    expect(await store.list('chat-1')).toHaveLength(10)
  })

  it('a corrupt picks.json reads as empty', async () => {
    await fs.mkdir(join(root, 'chat-1'), { recursive: true })
    await fs.writeFile(join(root, 'chat-1', 'picks.json'), '{nope')
    expect(await store.list('chat-1')).toEqual([])
    await store.add(rec('aaaaaaaaaaaa'))
    expect(await store.list('chat-1')).toHaveLength(1)
  })

  it('update patches a record, and returns null for an unknown id', async () => {
    await store.add(rec('aaaaaaaaaaaa'))
    const out = await store.update('chat-1', 'aaaaaaaaaaaa', { messageId: 'm1', role: 'target' })
    expect(out?.messageId).toBe('m1')
    expect((await store.get('chat-1', 'aaaaaaaaaaaa'))?.role).toBe('target')
    expect(await store.update('chat-1', 'zzzzzzzzzzzz', { messageId: 'm' })).toBeNull()
  })

  it('update of a removed chat folder returns null and creates nothing', async () => {
    await store.add(rec('aaaaaaaaaaaa'))
    await fs.rm(join(root, 'chat-1'), { recursive: true })
    expect(await store.update('chat-1', 'aaaaaaaaaaaa', { messageId: 'm' })).toBeNull()
    await expect(fs.access(join(root, 'chat-1'))).rejects.toBeTruthy()
  })

  it('refuses a chat id that could name another place', async () => {
    await expect(store.add(rec('aaaaaaaaaaaa', { chatId: '../x' }))).rejects.toThrow()
    expect(await store.get('../x', 'aaaaaaaaaaaa')).toBeNull()
    expect(await store.list('../x')).toEqual([])
    expect(await store.update('../x', 'aaaaaaaaaaaa', {})).toBeNull()
    expect(await store.prune('../x', 0)).toEqual([])
  })

  it('remove drops one record, and is quiet for an unknown one or a missing chat', async () => {
    await store.add(rec('aaaaaaaaaaaa'))
    await store.add(rec('bbbbbbbbbbbb'))
    await store.remove('chat-1', 'aaaaaaaaaaaa')
    expect((await store.list('chat-1')).map((r) => r.id)).toEqual(['bbbbbbbbbbbb'])
    await store.remove('chat-1', 'nothing00000')
    await store.remove('chat-9', 'aaaaaaaaaaaa')
    await store.remove('../x', 'aaaaaaaaaaaa')
    expect((await store.list('chat-1')).map((r) => r.id)).toEqual(['bbbbbbbbbbbb'])
    expect(await fs.readdir(root)).toEqual(['chat-1'])
  })

  it('prune drops only unsent records older than 24 h', async () => {
    const now = 10 * PICK_UNSENT_MS
    await store.add(rec('oldunsent000', { createdAt: now - PICK_UNSENT_MS - 1 }))
    await store.add(rec('newunsent000', { createdAt: now - PICK_UNSENT_MS + 1 }))
    await store.add(rec('oldsent00000', { createdAt: 1, messageId: 'm1' }))
    expect(await store.prune('chat-1', now)).toEqual(['oldunsent000'])
    expect((await store.list('chat-1')).map((r) => r.id)).toEqual(['newunsent000', 'oldsent00000'])
    expect(await store.prune('chat-1', now)).toEqual([])
    expect(await store.prune('chat-2', now)).toEqual([])
  })

  it('update that loses its chat folder between the check and the write returns null and creates nothing', async () => {
    await store.add(rec('aaaaaaaaaaaa'))
    const real = fs.readFile.bind(fs)
    vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      const out = await real(...args)
      await fs.rm(join(root, 'chat-1'), { recursive: true })
      return out
    }) as typeof fs.readFile)
    expect(await store.update('chat-1', 'aaaaaaaaaaaa', { messageId: 'm' })).toBeNull()
    await expect(fs.access(join(root, 'chat-1'))).rejects.toBeTruthy()
  })

  it('keeps only object entries with a string id and still works after a bad file', async () => {
    await fs.mkdir(join(root, 'chat-1'), { recursive: true })
    await fs.writeFile(join(root, 'chat-1', 'picks.json'), JSON.stringify([null, 1, 'x', {}, { id: 5 }, rec('aaaaaaaaaaaa')]))
    expect((await store.list('chat-1')).map((r) => r.id)).toEqual(['aaaaaaaaaaaa'])
    await fs.writeFile(join(root, 'chat-1', 'picks.json'), '[null]')
    await store.add(rec('bbbbbbbbbbbb'))
    expect((await store.list('chat-1')).map((r) => r.id)).toEqual(['bbbbbbbbbbbb'])
  })

  describe.skipIf(!symlinksWork)('links', () => {
    it('a symlinked picks.json reads empty, refuses writes and leaves its target untouched', async () => {
      const target = join(tmp, 'target.json')
      await fs.writeFile(target, JSON.stringify([rec('aaaaaaaaaaaa', { createdAt: 1 })]))
      await fs.mkdir(join(root, 'chat-1'), { recursive: true })
      await fs.symlink(target, join(root, 'chat-1', 'picks.json'))
      const before = await fs.readFile(target, 'utf8')
      expect(await store.list('chat-1')).toEqual([])
      expect(await store.get('chat-1', 'aaaaaaaaaaaa')).toBeNull()
      await expect(store.add(rec('bbbbbbbbbbbb'))).rejects.toThrow('unsafe_path')
      expect(await store.update('chat-1', 'aaaaaaaaaaaa', { messageId: 'm' })).toBeNull()
      expect(await store.prune('chat-1', 10 * PICK_UNSENT_MS)).toEqual([])
      expect(await fs.readFile(target, 'utf8')).toBe(before)
    })

    it('a symlinked chat folder reads empty and is never written through', async () => {
      const other = join(tmp, 'other')
      await fs.mkdir(other)
      await fs.writeFile(join(other, 'picks.json'), JSON.stringify([rec('aaaaaaaaaaaa', { createdAt: 1 })]))
      await fs.mkdir(root, { recursive: true })
      await fs.symlink(other, join(root, 'chat-1'))
      const before = await fs.readFile(join(other, 'picks.json'), 'utf8')
      expect(await store.list('chat-1')).toEqual([])
      expect(await store.get('chat-1', 'aaaaaaaaaaaa')).toBeNull()
      await expect(store.add(rec('bbbbbbbbbbbb'))).rejects.toThrow('unsafe_path')
      expect(await store.update('chat-1', 'aaaaaaaaaaaa', { messageId: 'm' })).toBeNull()
      expect(await store.prune('chat-1', 10 * PICK_UNSENT_MS)).toEqual([])
      expect(await fs.readFile(join(other, 'picks.json'), 'utf8')).toBe(before)
      expect(await fs.readdir(other)).toEqual(['picks.json'])
    })
  })
})
