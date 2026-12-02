import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listMedia, resolveMedia } from '../../src/core/media/mediaFiles'
import { parseMediaPath, parseRange } from '../../src/http/media'
import { symlinksWork } from '../support/platform'
import { startRig, type Rig } from './helpers'

let dir: string
let cwd: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-media-'))
  cwd = join(dir, 'chat')
  await mkdir(join(cwd, 'out'), { recursive: true })
  await writeFile(join(cwd, 'out', 'final.mp4'), '0123456789')
  await writeFile(join(dir, 'outside.mp4'), 'nope')
  await writeFile(join(dir, 'secret.txt'), 'secret')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('resolveMedia', () => {
  it('finds a media file by relative, absolute or ~ path inside the chat folder', async () => {
    expect(await resolveMedia(cwd, dir, 'out/final.mp4')).toMatchObject({ name: 'final.mp4', size: 10, kind: 'video', mime: 'video/mp4' })
    expect(await resolveMedia(cwd, dir, join(cwd, 'out', 'final.mp4'))).not.toBeNull()
    expect(await resolveMedia(cwd, dir, '~/chat/out/final.mp4')).not.toBeNull()
  })

  it('refuses anything outside the chat folder, missing, a folder, or not media', async () => {
    expect(await resolveMedia(cwd, dir, '../outside.mp4')).toBeNull()
    expect(await resolveMedia(cwd, dir, join(dir, 'outside.mp4'))).toBeNull()
    expect(await resolveMedia(cwd, dir, '~/outside.mp4')).toBeNull()
    expect(await resolveMedia(cwd, dir, 'out/missing.mp4')).toBeNull()
    expect(await resolveMedia(cwd, dir, '../secret.txt')).toBeNull()
    await mkdir(join(cwd, 'dir.mp4'))
    expect(await resolveMedia(cwd, dir, 'dir.mp4')).toBeNull()
    expect(await resolveMedia(cwd, dir, 'out/final.mp4\0')).toBeNull()
  })

  it.skipIf(!symlinksWork)('refuses a link that leads out of the folder or to a non-media file', async () => {
    await symlink(join(dir, 'outside.mp4'), join(cwd, 'escape.mp4'), 'file')
    await symlink(join(dir, 'secret.txt'), join(cwd, 'secret.mp4'), 'file')
    expect(await resolveMedia(cwd, dir, 'escape.mp4')).toBeNull()
    expect(await resolveMedia(cwd, dir, 'secret.mp4')).toBeNull()
  })

  it('listMedia keeps the found ones in order, with the path as asked, each file once', async () => {
    expect(await listMedia(cwd, dir, ['nope.mp4', 'out/final.mp4', join(cwd, 'out', 'final.mp4')])).toEqual([
      { path: 'out/final.mp4', name: 'final.mp4', size: 10, kind: 'video' }
    ])
  })
})

describe('parseMediaPath / parseRange', () => {
  it('takes a plain chat id only', () => {
    expect(parseMediaPath('/api/media/c-1')).toBe('c-1')
    for (const p of ['/api/media/', '/api/media/a/b', '/api/media/..', '/api/media/c%2F1', '/api/files/c1'])
      expect(parseMediaPath(p), p).toBeNull()
  })

  it('reads one byte range', () => {
    expect(parseRange(undefined, 10)).toBeUndefined()
    expect(parseRange('bytes=0-', 10)).toEqual({ start: 0, end: 9 })
    expect(parseRange('bytes=2-4', 10)).toEqual({ start: 2, end: 4 })
    expect(parseRange('bytes=5-99', 10)).toEqual({ start: 5, end: 9 })
    expect(parseRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
    expect(parseRange('bytes=10-', 10)).toBeNull()
    expect(parseRange('bytes=4-2', 10)).toBeNull()
    expect(parseRange('bytes=0-1,4-5', 10)).toBeUndefined()
  })
})

describe('GET /api/media', () => {
  let rig: Rig
  beforeEach(async () => {
    rig = await startRig({ media: { cwdOf: async (id) => (id === 'c1' ? cwd : null), home: dir } })
  })
  afterEach(() => rig.close())

  it('plays the whole file with its type and range support', async () => {
    const res = await fetch(`${rig.base}/api/media/c1?path=out%2Ffinal.mp4`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-disposition')).toBeNull()
    expect(await res.text()).toBe('0123456789')
  })

  it('answers a range with 206 and the slice', async () => {
    const res = await fetch(`${rig.base}/api/media/c1?path=out/final.mp4`, { headers: { Range: 'bytes=2-5' } })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await res.text()).toBe('2345')
    const bad = await fetch(`${rig.base}/api/media/c1?path=out/final.mp4`, { headers: { Range: 'bytes=20-' } })
    expect(bad.status).toBe(416)
    expect(bad.headers.get('content-range')).toBe('bytes */10')
  })

  it('saves it with download=1', async () => {
    const res = await fetch(`${rig.base}/api/media/c1?path=out/final.mp4&download=1`)
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="final.mp4"; filename*=UTF-8''final.mp4`)
  })

  it('is a 404 for an unknown chat, a path outside its folder, or a non-media file', async () => {
    for (const q of ['c2?path=out/final.mp4', 'c1?path=..%2Foutside.mp4', 'c1?path=..%2Fsecret.txt', 'c1']) {
      const res = await fetch(`${rig.base}/api/media/${q}`)
      expect(res.status, q).toBe(404)
    }
  })
})
