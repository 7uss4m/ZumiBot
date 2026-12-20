import http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PREVIEW_ENDED_TEXT } from '@zumibot/shared/preview'
import type { PreviewService } from '../../src/core/previews/previewService'
import { startRig, type Rig } from './helpers'

const LABEL = 'abcdefghijklmnopqrstuvwxyz'
const ID = 'pv_0123456789'
const cfg = { domain: 'preview.ex.com', slots: [] as number[], originHost: 'zumi.ex.com', originPort: null }

let rig: Rig | null = null
afterEach(async () => {
  await rig?.close()
  rig = null
})

function get(
  host: string,
  path: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: rig!.port, path, headers: { host, ...headers } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    r.on('error', reject)
    r.end()
  })
}

function stub(over: Record<string, unknown> = {}): PreviewService {
  return {
    byHost: vi.fn(() => null),
    enterCode: vi.fn(() => 'CODE123'),
    previewOrigin: vi.fn((id: string) => (id === ID ? `https://${LABEL}.preview.ex.com` : null)),
    tlsAsk: vi.fn(() => true),
    ...over
  } as unknown as PreviewService
}

async function start(
  service: PreviewService,
  gate = { authorize: vi.fn(async () => true), originOk: vi.fn(async () => true), handle: vi.fn(async () => false) }
) {
  rig = await startRig({ gate, previews: { cfg, service, secure: true } })
  return gate
}

describe('preview dispatch', () => {
  it('a label host never reaches the gate', async () => {
    const gate = await start(stub())
    const r = await get(`${LABEL}.preview.ex.com`, '/')
    expect(r.status).toBe(404)
    expect(r.body).toBe(PREVIEW_ENDED_TEXT)
    expect(gate.handle).not.toHaveBeenCalled()
    expect(gate.authorize).not.toHaveBeenCalled()
    expect(r.headers['x-content-type-options']).toBeUndefined()
  })

  it('an unknown name under the domain is 404 with the exact body', async () => {
    const gate = await start(stub())
    const r = await get('x.preview.ex.com', '/anything')
    expect(r.status).toBe(404)
    expect(r.body).toBe(PREVIEW_ENDED_TEXT)
    expect(gate.authorize).not.toHaveBeenCalled()
  })

  it('/preview/<id> without a session goes to sign-in keeping the return path', async () => {
    await start(stub(), { authorize: vi.fn(async () => false), originOk: vi.fn(async () => true), handle: vi.fn(async () => false) })
    const r = await get('zumi.ex.com', `/preview/${ID}`)
    expect(r.status).toBe(302)
    expect(r.headers.location).toBe(`/login?next=${encodeURIComponent(`/preview/${ID}`)}`)
  })

  it('/preview/<id> with a session mints a code and 303s to the preview origin', async () => {
    const service = stub()
    await start(service)
    const r = await get('zumi.ex.com', `/preview/${ID}`, { 'x-session': 'sess9' })
    expect(r.status).toBe(303)
    expect(r.headers.location).toBe(`https://${LABEL}.preview.ex.com/__zumi/enter?code=CODE123`)
    expect(r.headers['cache-control']).toBe('no-store')
    expect(r.headers['referrer-policy']).toBe('no-referrer')
    expect(service.enterCode).toHaveBeenCalledWith(ID, true, 'sess9')
  })

  it('an unknown preview id, or one with no url, is 404 ended', async () => {
    await start(stub())
    const r = await get('zumi.ex.com', '/preview/pv_aaaaaaaaaa')
    expect(r.status).toBe(404)
    expect(r.body).toBe(PREVIEW_ENDED_TEXT)
  })

  it('an enterCode that throws is 404 ended', async () => {
    await start(
      stub({
        enterCode: vi.fn(() => {
          throw new Error('gone')
        })
      })
    )
    const r = await get('zumi.ex.com', `/preview/${ID}`)
    expect(r.status).toBe(404)
    expect(r.body).toBe(PREVIEW_ENDED_TEXT)
  })

  it('tls-ask is answered on the ZumiBot host before the gate', async () => {
    const gate = await start(stub(), {
      authorize: vi.fn(async () => false),
      originOk: vi.fn(async () => true),
      handle: vi.fn(async () => false)
    })
    const r = await get('zumi.ex.com', `/__zumi/tls-ask?domain=${LABEL}.preview.ex.com`)
    expect(r.status).toBe(200)
    expect(gate.authorize).not.toHaveBeenCalled()
  })

  it('the ZumiBot host still serves its own pages', async () => {
    await start(stub())
    const r = await get('zumi.ex.com', '/')
    expect(r.status).toBe(200)
    expect(r.body).toContain('app')
  })

  it('an upgrade on an unknown preview host is refused with a 404 and closed', async () => {
    await start(stub())
    const text = await new Promise<string>((resolve) => {
      const s = net.connect(rig!.port, '127.0.0.1', () => {
        s.write(
          `GET /ws HTTP/1.1\r\nHost: x.preview.ex.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`
        )
      })
      let buf = ''
      s.on('data', (d) => (buf += d))
      s.on('close', () => resolve(buf))
    })
    expect(text).toContain('404')
  })
})
