import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SHARE_TTL_MS } from '@zumibot/shared/share'
import { MiniAppShareStore, MINIAPP_SHARES_DIR, MINIAPP_SHARES_FILE } from '../../../src/core/miniapps/miniAppShareStore'

let dir: string
let now: number
const store = () => new MiniAppShareStore(dir, { now: () => now })
const nw = (appId = 'a1', ttl: '1h' | '1d' = '1h') => ({
  appId,
  title: 'T',
  ttl,
  html: `<p>${appId}</p>`,
  reviewedHash: 'h1',
  dataFindings: ['f1']
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-mashares-'))
  now = 1_000_000
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('MiniAppShareStore', () => {
  it('creates, finds and serves the doc; modes 0600', async () => {
    const s = store()
    const l = await s.create(nw())
    expect(l.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(l.expiresAt).toBe(now + SHARE_TTL_MS['1h'])
    expect(l.paused).toBeNull()
    expect(l.reviewedHash).toBe('h1')
    expect(l.dataFindings).toEqual(['f1'])
    expect(s.find(l.token)?.id).toBe(l.id)
    expect(await s.doc(l.token)).toBe('<p>a1</p>')
    expect(s.find('x'.repeat(43))).toBeNull()
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, MINIAPP_SHARES_DIR, `${l.id}.html`))).mode & 0o777).toBe(0o600)
      expect((await stat(join(dir, MINIAPP_SHARES_FILE))).mode & 0o777).toBe(0o600)
      expect((await stat(join(dir, MINIAPP_SHARES_DIR))).mode & 0o777).toBe(0o700)
    }
  })

  it('keeps links across a reload', async () => {
    const l = await store().create(nw())
    const again = store()
    await again.load()
    expect(again.list('a1').map((x) => x.id)).toEqual([l.id])
    expect(await again.doc(l.token)).toBe('<p>a1</p>')
  })

  it('expires with an injected now; the sweep removes the doc', async () => {
    const s = store()
    const l = await s.create(nw())
    now += SHARE_TTL_MS['1h']
    expect(s.find(l.token)).toBeNull()
    expect(await s.doc(l.token)).toBeNull()
    expect(s.list()).toEqual([])
    await s.sweep()
    expect(await readdir(join(dir, MINIAPP_SHARES_DIR))).toEqual([])
    expect(JSON.parse(await readFile(join(dir, MINIAPP_SHARES_FILE), 'utf8')).items).toEqual([])
  })

  it('revoke removes the doc', async () => {
    const s = store()
    const l = await s.create(nw())
    expect(await s.revoke(l.id)).toBe(true)
    expect(await s.doc(l.token)).toBeNull()
    expect(await readdir(join(dir, MINIAPP_SHARES_DIR))).toEqual([])
    expect(await s.revoke(l.id)).toBe(false)
  })

  it('revokeApp drops only that app’s links', async () => {
    const s = store()
    await s.create(nw('a1'))
    await s.create(nw('a1'))
    const other = await s.create(nw('a2'))
    expect(await s.revokeApp('a1')).toBe(2)
    expect(await s.revokeApp('a1')).toBe(0)
    expect(s.list().map((l) => l.id)).toEqual([other.id])
    expect(await readdir(join(dir, MINIAPP_SHARES_DIR))).toEqual([`${other.id}.html`])
  })

  it('lists live links newest first, narrowed by app', async () => {
    const s = store()
    const a = await s.create(nw('a1', '1d'))
    now += 1000
    const b = await s.create(nw('a1', '1d'))
    await s.create(nw('a2'))
    expect(s.list('a1').map((l) => l.id)).toEqual([b.id, a.id])
  })

  it('setPaused code hides the doc but find still returns the link; data keeps the doc', async () => {
    const s = store()
    const l = await s.create(nw('a1'))
    const o = await s.create(nw('a2'))
    await s.setPaused('a1', 'code')
    expect(await s.doc(l.token)).toBeNull()
    expect(s.find(l.token)?.paused).toBe('code')
    expect(s.find(o.token)?.paused).toBeNull()
    await s.setPaused('a1', 'data')
    expect(await s.doc(l.token)).toBe('<p>a1</p>')
    expect(s.find(l.token)?.paused).toBe('data')
    const again = store()
    await again.load()
    expect(again.find(l.token)?.paused).toBe('data')
  })

  it('resume clears paused and swaps the doc', async () => {
    const s = store()
    const l = await s.create(nw())
    await s.setPaused('a1', 'code')
    const r = await s.resume(l.id, { html: '<p>new</p>', reviewedHash: 'h2', dataFindings: [] })
    expect(r?.paused).toBeNull()
    expect(r?.reviewedHash).toBe('h2')
    expect(r?.dataFindings).toEqual([])
    expect(await s.doc(l.token)).toBe('<p>new</p>')
    expect(await s.resume('nope', { html: '', reviewedHash: '', dataFindings: [] })).toBeNull()
  })

  it('an unreadable file reads as no links', async () => {
    await writeFile(join(dir, MINIAPP_SHARES_FILE), '{nope')
    const s = store()
    await s.load()
    expect(s.list()).toEqual([])
  })

  it('refuses the 101st link', async () => {
    const s = store()
    for (let i = 0; i < 100; i++) await s.create(nw('a1', '1d'))
    await expect(s.create(nw())).rejects.toThrow('At most 100 shared app links. Revoke some first.')
  })
})

describe('MiniAppShareStore pauseLink', () => {
  it('pauses only the named link', async () => {
    const s = store()
    const a = await s.create(nw('a1'))
    const b = await s.create(nw('a1'))
    expect(await s.pauseLink(a.id, 'code')).toBe(true)
    expect(s.find(a.token)?.paused).toBe('code')
    expect(s.find(b.token)?.paused).toBeNull()
    expect(await s.pauseLink('nope', 'code')).toBe(false)
  })
})

describe('MiniAppShareStore data pause', () => {
  it('pauses only links lacking a high fingerprint and never turns a code pause into a data one', async () => {
    const s = store()
    const a = await s.create(nw('a1'))
    const b = await s.create(nw('a1'))
    await s.create(nw('a2'))
    expect(await s.pauseData('a1', ['f1'])).toBe(0)
    await s.setPaused('a1', 'code')
    expect(await s.pauseData('a1', ['new'])).toBe(0)
    expect(s.find(a.token)?.paused).toBe('code')
    await s.resume(a.id, { html: 'x', reviewedHash: 'h', dataFindings: ['f1'] })
    expect(await s.pauseData('a1', ['new'])).toBe(1)
    expect(s.find(a.token)?.paused).toBe('data')
    expect(s.find(b.token)?.paused).toBe('code')
    expect(s.list('a2')[0]?.paused).toBeNull()
  })

  it('resumeData adopts fingerprints and clears only a data pause', async () => {
    const s = store()
    const a = await s.create(nw('a1'))
    await s.pauseData('a1', ['new'])
    await s.resumeData('a1', ['f1', 'new'])
    const l = s.find(a.token)!
    expect(l.paused).toBeNull()
    expect(l.dataFindings).toEqual(['f1', 'new'])
    await s.setPaused('a1', 'code')
    await s.resumeData('a1', ['z'])
    expect(s.find(a.token)?.paused).toBe('code')
  })
})
