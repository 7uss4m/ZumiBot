import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SHARE_TTL_MS } from '@zumibot/shared/share'
import { ShareStore, SHARES_DIR, SHARES_FILE } from '../../../src/core/share/shareStore'

let dir: string
let now: number
const store = () => new ShareStore(dir, { now: () => now })
const share = (chatId = 'c1', ttl: '1h' | '1d' = '1h') => ({ chatId, item: null, steps: false, title: 'T', ttl, html: `<p>${chatId}</p>` })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-shares-'))
  now = 1_000_000
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('ShareStore', () => {
  it('creates a link with an unguessable token, its page 0600, and finds it by token only', async () => {
    const s = store()
    const l = await s.create(share())
    expect(l.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(l.expiresAt).toBe(now + SHARE_TTL_MS['1h'])
    expect(await s.page(l.token)).toBe('<p>c1</p>')
    expect(await s.page(l.id.padEnd(43, 'x').slice(0, 43))).toBeNull()
    // Windows has no mode bits.
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, SHARES_DIR, `${l.id}.html`))).mode & 0o777).toBe(0o600)
      expect((await stat(join(dir, SHARES_FILE))).mode & 0o777).toBe(0o600)
    }
  })

  it('keeps links across a reload', async () => {
    const l = await store().create(share())
    const again = store()
    await again.load()
    expect(again.list('c1').map((x) => x.id)).toEqual([l.id])
    expect(await again.page(l.token)).toBe('<p>c1</p>')
  })

  it('an expired link opens nothing, leaves the list, and the sweep removes its page', async () => {
    const s = store()
    const l = await s.create(share())
    now += SHARE_TTL_MS['1h']
    expect(await s.page(l.token)).toBeNull()
    expect(s.list('c1')).toEqual([])
    await s.sweep()
    expect(await readdir(join(dir, SHARES_DIR))).toEqual([])
    expect(JSON.parse(await readFile(join(dir, SHARES_FILE), 'utf8')).items).toEqual([])
  })

  it('revoke turns a link off at once and removes its page', async () => {
    const s = store()
    const l = await s.create(share())
    expect(await s.revoke(l.id)).toBe(true)
    expect(await s.page(l.token)).toBeNull()
    expect(await readdir(join(dir, SHARES_DIR))).toEqual([])
    expect(await s.revoke(l.id)).toBe(false)
  })

  it('revokeChat drops only that chat’s links', async () => {
    const s = store()
    await s.create(share('c1'))
    await s.create(share('c1'))
    const other = await s.create(share('c2'))
    expect(await s.revokeChat('c1')).toBe(2)
    expect(s.list().map((l) => l.id)).toEqual([other.id])
  })

  it('lists one chat’s live links, newest first', async () => {
    const s = store()
    const a = await s.create(share('c1', '1d'))
    now += 1000
    const b = await s.create(share('c1', '1d'))
    await s.create(share('c2'))
    expect(s.list('c1').map((l) => l.id)).toEqual([b.id, a.id])
  })

  it('an unreadable file reads as no links', async () => {
    await writeFile(join(dir, SHARES_FILE), '{nope')
    const s = store()
    await s.load()
    expect(s.list()).toEqual([])
  })
})
