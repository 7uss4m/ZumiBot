import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INLINE_IMAGE_MAX_BYTES } from '@zumibot/shared/attachments'
import type { ScreenRequest } from '@zumibot/shared/screen'
import { ScreenRequests, type ScreenOutcome } from '../../src/core/screen/screenRequests'
import { parseScreenMeta } from '../../src/http/screenUpload'
import { allowGate, startRig, type Rig } from './helpers'

const png = (width = 2, height = 1): Buffer => {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}
const jpeg = (): Buffer => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 0x11, 8, 0, 1, 0, 2, 3, 0, 0, 0, 0, 0, 0, 0, 0])
const gif = (): Buffer => Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1')

let rig: Rig
let requests: ScreenRequests
let look: Promise<ScreenOutcome>
const cards: ScreenRequest[] = []

async function start(gate = allowGate()): Promise<void> {
  rig = await startRig({ gate, screen: requests })
}
const url = (id = 'r1', chat = 'c1'): string => `${rig.base}/api/screen/${chat}/${id}`
const post = (body: Buffer | Uint8Array, type = 'image/png', id = 'r1', extra: Record<string, string> = {}): Promise<Response> =>
  fetch(url(id), { method: 'POST', headers: { 'Content-Type': type, ...extra }, body: new Uint8Array(body) })

beforeEach(async () => {
  cards.length = 0
  requests = new ScreenRequests({ waitMs: 600000, now: () => 1, newId: () => 'r1' })
  requests.registerTurn('t1', async (r) => void cards.push({ ...r }))
  look = requests.request({ chatId: 'c1', turnId: 't1', agent: () => 'dev' }, 'see it', new AbortController().signal)
  await start()
})
afterEach(async () => {
  requests.stopChat('c1')
  await look
  await rig.close()
})

describe('POST /api/screen/<chatId>/<requestId>', () => {
  it('upload ok returns 204 and resolves the look with the bytes', async () => {
    const bytes = png(1280, 720)
    const res = await post(bytes)
    expect(res.status).toBe(204)
    expect(await look).toEqual({ ok: true, mime: 'image/png', data: bytes, width: 1280, height: 720, surface: 'unknown' })
  })

  it('passes the source name and surface from the headers to the look and its card', async () => {
    const enc = encodeURIComponent('  Claude   Code\u202e \u0007— ZumiBot ')
    expect((await post(png(), 'image/png', 'r1', { 'X-Screen-Source': enc, 'X-Screen-Surface': 'window' })).status).toBe(204)
    expect(await look).toMatchObject({ ok: true, source: 'Claude Code — ZumiBot', surface: 'window' })
    await vi.waitFor(() => expect(cards.at(-1)).toMatchObject({ status: 'shared', source: 'Claude Code — ZumiBot' }))
  })

  it('a bad encoding, an empty name and an unknown surface fall back to no name and unknown', async () => {
    expect((await post(png(), 'image/png', 'r1', { 'X-Screen-Source': '%E0%A4%A', 'X-Screen-Surface': 'desktop' })).status).toBe(204)
    const outcome = await look
    expect(outcome).toMatchObject({ ok: true, surface: 'unknown' })
    expect(outcome).not.toHaveProperty('source')
  })

  it('a JPEG frame is accepted', async () => {
    expect((await post(jpeg(), 'image/jpeg')).status).toBe(204)
    expect(await look).toMatchObject({ ok: true, mime: 'image/jpeg' })
  })

  it('signed-out upload is 401', async () => {
    await rig.close()
    await start({ ...allowGate(), authorize: async () => false })
    expect((await post(png())).status).toBe(401)
  })

  it('hostile Origin is 403', async () => {
    await rig.close()
    await start({ ...allowGate(), originOk: async () => false })
    expect((await post(png())).status).toBe(403)
  })

  it('GET is 405', async () => {
    expect((await fetch(url())).status).toBe(405)
  })

  it('oversize Content-Length is refused 413 without reading the body', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        url(),
        { method: 'POST', headers: { 'Content-Type': 'image/png', 'Content-Length': String(INLINE_IMAGE_MAX_BYTES + 1) } },
        (res) => {
          res.resume()
          resolve(res.statusCode!)
        }
      )
      req.on('error', reject)
      req.write('a few bytes, never the whole body') // the server must answer without waiting for the rest
    })
    expect(status).toBe(413)
  })

  it('oversize body is refused 413 without buffering past the cap', async () => {
    const chunk = Buffer.alloc(1024 * 1024, 1)
    const total = 16 // MiB: well past twice the cap, which readBody cuts off
    const result = await new Promise<{ status: number; reset: boolean; closed: boolean; sent: number }>((resolve, reject) => {
      let status = 0
      let sent = 0
      let reset = false
      const req = request(url(), { method: 'POST', headers: { 'Content-Type': 'image/png' } }, (res) => {
        status = res.statusCode!
        res.resume()
      })
      req.on('error', (e) => {
        // The server answers 413 then resets the socket; under load the reset can reach the client before it reads the 413.
        const code = (e as NodeJS.ErrnoException).code
        if (code !== 'ECONNRESET' && code !== 'EPIPE') reject(e)
        else reset = true
      })
      req.on('close', () => resolve({ status, reset, closed: true, sent }))
      const pump = (): void => {
        while (sent < total) {
          sent++
          if (!req.write(chunk)) return void req.once('drain', pump)
          if (req.destroyed) return
        }
        req.end()
      }
      pump()
    })
    // Either the client read the 413, or the server's reset beat it there; never a success and never a hang.
    if (result.status === 0) expect(result.reset).toBe(true)
    else expect(result.status).toBe(413)
    expect(result.closed).toBe(true)
    expect(result.sent).toBeLessThan(total) // the server closed the socket before the client finished
    expect(requests.pendingIds('c1')).toEqual(['r1']) // the look still waits
  })

  it('GIF bytes are 400', async () => {
    expect((await post(gif(), 'image/png')).status).toBe(400)
    expect(requests.pendingIds('c1')).toEqual(['r1'])
  })

  it('a type that is not PNG or JPEG is 400', async () => {
    expect((await post(png(), 'image/gif')).status).toBe(400)
    expect((await post(png(), 'text/plain')).status).toBe(400)
  })

  it('PNG bytes sent as image/jpeg are 400', async () => {
    expect((await post(png(), 'image/jpeg')).status).toBe(400)
    expect(requests.pendingIds('c1')).toEqual(['r1'])
  })

  it('an empty body and a zero-size picture are 400', async () => {
    expect((await post(Buffer.alloc(0))).status).toBe(400)
    expect((await post(png(0, 0))).status).toBe(400)
    expect(requests.pendingIds('c1')).toEqual(['r1'])
  })

  it('upload to an answered request returns 409', async () => {
    expect(requests.answer('c1', 'r1', 'deny')).toBe(true)
    await look
    expect((await post(png())).status).toBe(409)
  })

  it('an unknown request or another chat is 409', async () => {
    expect((await post(png(), 'image/png', 'nope')).status).toBe(409)
    const other = await fetch(url('r1', 'c2'), { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(png()) })
    expect(other.status).toBe(409)
    expect(requests.pendingIds('c1')).toEqual(['r1'])
  })

  it('ids that are not plain tokens are not a route', async () => {
    expect((await post(png(), 'image/png', 'a'.repeat(129))).status).toBe(404)
    expect((await post(png(), 'image/png', 'a.b')).status).toBe(404)
  })
})

describe('parseScreenMeta', () => {
  const parse = (source: string | undefined, surface?: string | string[]) =>
    parseScreenMeta({
      ...(source !== undefined ? { 'x-screen-source': source } : {}),
      ...(surface !== undefined ? { 'x-screen-surface': surface } : {})
    })
  it('decodes, drops control, format and ignorable characters and collapses whitespace', () => {
    expect(parse(encodeURIComponent('a\u0000b\u200bc\u202ed\u{e0041}1\t\n  e\ufe0ff'), 'monitor')).toEqual({
      source: 'abcd1 ef',
      surface: 'monitor'
    })
  })
  it('caps the name at 120 characters', () => {
    expect(parse(encodeURIComponent('x'.repeat(500)), 'window').source).toHaveLength(120)
  })
  it('a bad encoding or a name with nothing visible is no name', () => {
    expect(parse('%', 'window')).toEqual({ surface: 'window' })
    expect(parse(encodeURIComponent('\u200b \u0007'), 'window')).toEqual({ surface: 'window' })
    expect(parse(undefined)).toEqual({ surface: 'unknown' })
  })
  it('only the three surface kinds are kept', () => {
    expect(parse('A', 'WINDOW').surface).toBe('unknown')
    expect(parse('A', ['window', 'monitor']).surface).toBe('window')
    expect(parse('A', 'unknown').surface).toBe('unknown')
  })
})
