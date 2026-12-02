import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { allowGate, startRig, type Rig } from './helpers'
import { parseShotPath } from '../../src/http/browserShots'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const NAME = 'pick-abc123def456'

describe('parseShotPath', () => {
  it('reads chat id and shot name', () => {
    expect(parseShotPath(`/api/browser-shots/c1/${NAME}.png`)).toEqual({ chatId: 'c1', name: NAME })
    expect(parseShotPath(`/api/browser-shots/c-1/${NAME}-after.png`)).toEqual({ chatId: 'c-1', name: `${NAME}-after` })
  })

  it('rejects traversal, a non-png name, a nested path and an encoded slash', () => {
    for (const p of [
      `/api/browser-shots/../${NAME}.png`,
      `/api/browser-shots/c1/../x.png`,
      `/api/browser-shots/c1/${NAME}.jpg`,
      `/api/browser-shots/c1/${NAME}`,
      `/api/browser-shots/c1/${NAME}.png/x`,
      `/api/browser-shots/c1/.png`,
      `/api/browser-shots/c1/UPPER.png`,
      `/api/browser-shots/c%2F1/${NAME}.png`,
      `/api/browser-shots/c1/a%2Fb.png`,
      `/other/browser-shots/c1/${NAME}.png`
    ]) {
      expect(parseShotPath(p), p).toBeNull()
    }
  })
})

let rig: Rig
let file: string
const asked: Array<[string, string]> = []
beforeEach(async () => {
  asked.length = 0
  const dir = await mkdtemp(join(tmpdir(), 'cb-shot-'))
  file = join(dir, 'x.png')
  await writeFile(file, PNG)
  rig = await startRig({
    pickShots: {
      shotPath: async (chatId, name) => {
        asked.push([chatId, name])
        return chatId === 'c1' && name === NAME ? file : null
      }
    }
  })
})
afterEach(() => rig.close())

describe('GET /api/browser-shots', () => {
  it('serves a recorded pick shot as png with nosniff and no-store', async () => {
    const res = await fetch(`${rig.base}/api/browser-shots/c1/${NAME}.png`)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-length')).toBe(String(PNG.length))
  })

  it('ignores a query string such as a cache-buster', async () => {
    const res = await fetch(`${rig.base}/api/browser-shots/c1/${NAME}.png?v=123`)
    expect(res.status).toBe(200)
  })

  it('HEAD answers the headers without a body', async () => {
    const res = await fetch(`${rig.base}/api/browser-shots/c1/${NAME}.png`, { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(await res.text()).toBe('')
  })

  it('404 for a name not in the records', async () => {
    const res = await fetch(`${rig.base}/api/browser-shots/c1/pick-zzzzzzzzzzzz.png`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
    const other = await fetch(`${rig.base}/api/browser-shots/c2/${NAME}.png`)
    expect(other.status).toBe(404)
  })

  it('404 for path traversal and a non-png name, without asking the service', async () => {
    for (const p of [
      `/api/browser-shots/c1/..%2F${NAME}.png`,
      `/api/browser-shots/c1/${NAME}.jpg`,
      `/api/browser-shots/c1/${NAME}`,
      `/api/browser-shots/../c1/${NAME}.png`
    ]) {
      const res = await fetch(`${rig.base}${p}`)
      expect(res.status, p).toBe(404)
    }
    expect(asked).toEqual([])
  })

  it('only answers GET and HEAD', async () => {
    const res = await fetch(`${rig.base}/api/browser-shots/c1/${NAME}.png`, { method: 'POST', headers: { origin: rig.base } })
    expect(res.status).toBe(404)
  })

  it('401 without a session', async () => {
    const out = await startRig({ gate: allowGate(false), pickShots: { shotPath: async () => file } })
    try {
      expect((await fetch(`${out.base}/api/browser-shots/c1/${NAME}.png`)).status).toBe(401)
    } finally {
      await out.close()
    }
  })

  it('404 when the server has no pick service', async () => {
    const out = await startRig()
    try {
      expect((await fetch(`${out.base}/api/browser-shots/c1/${NAME}.png`)).status).toBe(404)
    } finally {
      await out.close()
    }
  })
})
