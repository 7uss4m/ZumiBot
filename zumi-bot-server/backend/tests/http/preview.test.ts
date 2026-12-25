import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import net, { type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parsePreviewHost,
  PREVIEW_BLOCKED_TEXT,
  PREVIEW_DOWN_TEXT,
  PREVIEW_ENDED_TEXT,
  type PreviewHostConfig
} from '@zumibot/shared/preview'
import { createLimiter } from '../../src/auth/rateLimit'
import { PreviewService } from '../../src/core/previews/previewService'
import { servePreview, serveTlsAsk, upgradePreview, type PreviewHttp } from '../../src/http/preview'

const PRIV = 'aaaaaaaaaaaaaaaaaaaaaaaaaa.pv.test'
const PUB = 'bbbbbbbbbbbbbbbbbbbbbbbbbb.pv.test'
const PUBPW = 'cccccccccccccccccccccccccc.pv.test'
const GOOD = 'goodcookie'
const cfg: PreviewHostConfig = { domain: 'pv.test', slots: [9101, 9102], originHost: 'zumibot.test', originPort: null }

const listening = (s: Server, host: string): Promise<number> =>
  new Promise((res, rej) => {
    s.once('error', rej)
    s.listen(0, host, () => res((s.address() as AddressInfo).port))
  })

const v6 = await new Promise<boolean>((res) => {
  const s = net.createServer()
  s.once('error', () => res(false))
  s.listen(0, '::1', () => s.close(() => res(true)))
})

interface Up {
  server: Server
  port: number
  seen: { headers: IncomingHttpHeaders; url: string }[]
}
const closers: (() => void)[] = []
afterEach(() => {
  for (const c of closers.splice(0)) c()
})

async function upstream(h: (req: IncomingMessage, res: ServerResponse) => void, addr = '127.0.0.1'): Promise<Up> {
  const seen: Up['seen'] = []
  const server = createServer((req, res) => {
    seen.push({ headers: req.headers, url: req.url ?? '' })
    h(req, res)
  })
  const port = await listening(server, addr)
  closers.push(() => {
    server.closeAllConnections()
    server.close()
  })
  return { server, port, seen }
}

interface Rig {
  port: number
  previews: Record<string, ReturnType<typeof vi.fn>>
  ctx: (host: ReturnType<typeof parsePreviewHost>) => PreviewHttp
  call(o: {
    host?: string
    path?: string
    method?: string
    headers?: Record<string, string>
    body?: string
  }): Promise<{ status: number; headers: IncomingHttpHeaders; body: string; raw: string[] }>
  front: Server
}

async function rig(
  target: () => { port: number; address: '127.0.0.1' | '::1' } | null,
  o: { secure?: boolean; slotMode?: boolean } = {}
): Promise<Rig> {
  const priv = { id: 'pv_1', needsClearSiteData: false }
  const links: Record<string, { id: string; needsClearSiteData: boolean }> = {
    b: { id: 'pl_b', needsClearSiteData: false },
    c: { id: 'pl_c', needsClearSiteData: false }
  }
  const previews = {
    byHost: vi.fn((h: { kind: string; label?: string; slot?: number } | null) => {
      if (!h) return null
      if (h.kind === 'slot') return { preview: priv, link: null }
      if (h.kind !== 'label' || !h.label) return null
      if (h.label[0] === 'a') return { preview: priv, link: null }
      const l = links[h.label[0]!]
      return l ? { preview: priv, link: l } : null
    }),
    trackUpgrade: vi.fn(() => () => {}),
    target: vi.fn(() => target()),
    checkCookie: vi.fn(async (_h: unknown, v: string) => v === GOOD),
    redeemCode: vi.fn((_id: string, code: string) => (code === 'code1' ? GOOD : null)),
    openPublic: vi.fn(async (h: { label?: string }, token: string, pw: string | null) => {
      if (token !== 'tok') return 'bad'
      if (h.label?.[0] === 'c') return pw === null || pw === '' ? 'password' : pw === 'secret' ? 'ok' : 'bad'
      return 'ok'
    }),
    cookieForLink: vi.fn(() => GOOD),
    takeClearSiteData: vi.fn((h: { needsClearSiteData: boolean }) => {
      const v = h.needsClearSiteData
      h.needsClearSiteData = false
      return v
    }),
    noteLockout: vi.fn(),
    tlsAsk: vi.fn((d: string) => d === PRIV)
  }
  const limiter = createLimiter({ now: () => Date.now() })
  const ctx = (host: ReturnType<typeof parsePreviewHost>): PreviewHttp => ({
    previews: previews as unknown as PreviewService,
    host: host as NonNullable<typeof host>,
    secure: o.secure ?? false,
    limiter
  })
  const front = createServer((req, res) => {
    const host = parsePreviewHost(req.headers.host ?? '', cfg)
    if (!host) return void res.writeHead(500).end()
    if (req.url?.startsWith('/tls-ask')) return serveTlsAsk(req, res, previews as unknown as PreviewService)
    void servePreview(req, res, ctx(host))
  })
  front.on('upgrade', (req, socket, head) => {
    const host = parsePreviewHost(req.headers.host ?? '', cfg)
    if (!host) return void socket.destroy()
    void upgradePreview(req, socket, head, ctx(host))
  })
  const port = await listening(front, '127.0.0.1')
  closers.push(() => {
    front.closeAllConnections()
    front.close()
  })
  const call: Rig['call'] = (c) =>
    new Promise((resolve, reject) => {
      const r = request(
        {
          host: '127.0.0.1',
          port,
          path: c.path ?? '/',
          method: c.method ?? 'GET',
          headers: { host: c.host ?? PRIV, ...c.headers },
          agent: false
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (b: Buffer) => chunks.push(b))
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString(), raw: res.rawHeaders })
          )
          res.on('error', reject)
        }
      )
      r.on('error', reject)
      r.end(c.body)
    })
  return { port, previews, ctx, call, front }
}

const ok = (_: IncomingMessage, res: ServerResponse): void => void res.writeHead(200, { 'content-type': 'text/plain' }).end('hello')
const cookie = (name = 'zumi_pv'): Record<string, string> => ({ cookie: `${name}=${GOOD}` })

describe('private access', () => {
  it('404s without a cookie and never reaches the upstream', async () => {
    const up = await upstream(ok)
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const res = await r.call({})
    expect(res.status).toBe(404)
    expect(res.body).toBe(PREVIEW_ENDED_TEXT)
    expect(up.seen).toHaveLength(0)
  })

  it('404s on an unknown or malformed preview host', async () => {
    const r = await rig(() => null)
    const res = await r.call({ host: 'dddddddddddddddddddddddddd.pv.test' })
    expect(res.status).toBe(404)
    expect(res.body).toBe(PREVIEW_ENDED_TEXT)
  })

  it('enter sets the cookie for the mode, then 303s to /', async () => {
    const r = await rig(() => null)
    const res = await r.call({ path: '/__zumi/enter?code=code1' })
    expect(res.status).toBe(303)
    expect(res.headers.location).toBe('/')
    expect(res.headers['set-cookie']).toEqual([`zumi_pv=${GOOD}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200`])
    expect(r.previews.redeemCode).toHaveBeenCalledWith('pv_1', 'code1')
  })

  it('enter over https uses __Host- and Secure; port mode names the slot', async () => {
    const r = await rig(() => null, { secure: true })
    const res = await r.call({ path: '/__zumi/enter?code=code1' })
    expect(res.headers['set-cookie']).toEqual([`__Host-zumi_pv=${GOOD}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200; Secure`])
    const slot = await r.call({ host: 'zumibot.test:9101', path: '/__zumi/enter?code=code1' })
    expect(slot.headers['set-cookie']).toEqual([`zumi_pv_9101=${GOOD}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200; Secure`])
  })

  it('a bad or reused code gets the 404 body and no cookie', async () => {
    const r = await rig(() => null)
    const res = await r.call({ path: '/__zumi/enter?code=nope' })
    expect(res.status).toBe(404)
    expect(res.body).toBe(PREVIEW_ENDED_TEXT)
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('the cookie name must match the mode', async () => {
    const up = await upstream(ok)
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }), { secure: true })
    expect((await r.call({ headers: cookie('zumi_pv') })).status).toBe(404)
    expect((await r.call({ headers: cookie('__Host-zumi_pv') })).status).toBe(200)
    expect((await r.call({ host: 'zumibot.test:9101', headers: cookie('zumi_pv_9102') })).status).toBe(404)
    expect((await r.call({ host: 'zumibot.test:9101', headers: cookie('zumi_pv_9101') })).status).toBe(200)
  })
})

describe('proxying', () => {
  it('rewrites request headers', async () => {
    const up = await upstream(ok)
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }), { secure: true })
    const res = await r.call({
      headers: {
        cookie: `cb_session=s; __Host-cb_session=s2; cb_local=l; cb_guest=g; __Host-cb_guest=hg; __Host-zumi_pv=${GOOD}; zumi_pv_9101=x; theme=dark`,
        authorization: 'Bearer zumi',
        'x-forwarded-host': 'evil.test',
        'x-forwarded-proto': 'gopher',
        'x-forwarded-for': '6.6.6.6',
        'proxy-authorization': 'x',
        'keep-alive': 'timeout=5',
        te: 'trailers',
        connection: 'x-secret, keep-alive',
        'x-secret': 'abc',
        'x-app': 'kept'
      }
    })
    expect(res.status).toBe(200)
    expect(res.body).toBe('hello')
    const h = up.seen[0]!.headers
    expect(h.host).toBe(`localhost:${up.port}`)
    expect(h.cookie).toBe('theme=dark')
    expect(h.authorization).toBeUndefined()
    expect(h['x-forwarded-host']).toBe(PRIV)
    expect(h['x-forwarded-proto']).toBe('https')
    expect(h['x-forwarded-for']).toBeUndefined()
    expect(h['proxy-authorization']).toBeUndefined()
    expect(h['keep-alive']).toBeUndefined()
    expect(h.te).toBeUndefined()
    expect(h['x-secret']).toBeUndefined()
    expect(h['x-app']).toBe('kept')
  })

  it('omits the cookie header when nothing is left', async () => {
    const up = await upstream(ok)
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    await r.call({ headers: { cookie: `zumi_pv=${GOOD}; cb_session=x` } })
    expect(up.seen[0]!.headers.cookie).toBeUndefined()
  })

  it('filters upstream Set-Cookie and rewrites Location', async () => {
    const up = await upstream((_q, res) => {
      res.setHeader('Set-Cookie', [
        'a=1; Domain=ex.com',
        'cb_session=x',
        '__Host-cb_x=1; Path=/',
        'zumi_pv_9101=1',
        'b=2; Path=/',
        'c=3; domain=.ex.com'
      ])
      res.setHeader('Location', `http://localhost:${up.port}/x?y=1`)
      res.setHeader('X-Dev', 'kept')
      res.setHeader('Content-Security-Policy', "default-src 'self'")
      res.writeHead(302).end()
    })
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }), { secure: true })
    const res = await r.call({ headers: cookie('__Host-zumi_pv') })
    expect(res.status).toBe(302)
    expect(res.headers['set-cookie']).toEqual(['b=2; Path=/'])
    expect(res.headers.location).toBe(`https://${PRIV}/x?y=1`)
    expect(res.headers['x-robots-tag']).toBe('noindex')
    expect(res.headers['x-dev']).toBe('kept')
    // The dev app's own headers pass through; ZumiBot's are never added.
    expect(res.headers['content-security-policy']).toBe("default-src 'self'")
    expect(res.headers['x-frame-options']).toBeUndefined()
    expect(res.headers['strict-transport-security']).toBeUndefined()
  })

  it('does not rewrite a Location on a longer port or another host', async () => {
    let n = 0
    const up = await upstream((_q, res) => {
      const loc = n++ === 0 ? `http://localhost:${up.port}0/x` : 'http://127.0.0.1:' + up.port + '/z'
      res.writeHead(302, { location: loc }).end()
    })
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const a = await r.call({ headers: cookie() })
    expect(a.headers.location).toBe(`http://localhost:${up.port}0/x`)
    const b = await r.call({ headers: cookie() })
    expect(b.headers.location).toBe(`http://${PRIV}/z`)
  })

  it('sends Clear-Site-Data once per reused slot', async () => {
    const up = await upstream(ok)
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const holder = (r.previews.byHost as unknown as (h: unknown) => { preview: { needsClearSiteData: boolean } })(
      parsePreviewHost(PRIV, cfg)
    )
    holder.preview.needsClearSiteData = true
    const a = await r.call({ headers: cookie() })
    expect(a.headers['clear-site-data']).toBe('"cache", "cookies", "storage"')
    const b = await r.call({ headers: cookie() })
    expect(b.headers['clear-site-data']).toBeUndefined()
  })

  it('streams a request body to the upstream', async () => {
    const up = await upstream((q, res) => {
      const parts: Buffer[] = []
      q.on('data', (b: Buffer) => parts.push(b))
      q.on('end', () => res.end(`${q.method}:${Buffer.concat(parts).toString()}`))
    })
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const res = await r.call({
      method: 'POST',
      path: '/p',
      headers: { ...cookie(), 'content-type': 'text/plain' },
      body: 'x'.repeat(100_000)
    })
    expect(res.body).toBe('POST:' + 'x'.repeat(100_000))
  })

  it('does not forward hop-by-hop headers from the upstream', async () => {
    const up = await upstream((_q, res) => {
      res.setHeader('Keep-Alive', 'timeout=5')
      res.setHeader('Connection', 'x-up, keep-alive')
      res.setHeader('X-Up', '1')
      res.setHeader('Proxy-Authenticate', 'x')
      res.end('ok')
    })
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const res = await r.call({ headers: cookie() })
    expect(res.headers['x-up']).toBeUndefined()
    expect(res.headers['keep-alive']).toBeUndefined()
    expect(res.headers['proxy-authenticate']).toBeUndefined()
  })

  it.skipIf(!v6)('dials the ::1 address the scan found', async () => {
    const up = await upstream(ok, '::1')
    const r = await rig(() => ({ port: up.port, address: '::1' }))
    const res = await r.call({ headers: cookie() })
    expect(res.status).toBe(200)
    expect(res.body).toBe('hello')
  })

  it('502s when the dev server is down or not live', async () => {
    const dead = await upstream(ok)
    const port = dead.port
    dead.server.close()
    const r = await rig(() => ({ port, address: '127.0.0.1' }))
    const res = await r.call({ headers: cookie() })
    expect(res.status).toBe(502)
    expect(res.body).toBe(PREVIEW_DOWN_TEXT)
    const r2 = await rig(() => null)
    const res2 = await r2.call({ headers: cookie() })
    expect(res2.status).toBe(502)
    expect(res2.body).toBe(PREVIEW_DOWN_TEXT)
  })
})

describe('public links', () => {
  it('opens with a token, sets the link cookie and redirects', async () => {
    const r = await rig(() => null)
    const res = await r.call({ host: PUB, path: '/__zumi/open/tok' })
    expect(res.status).toBe(303)
    expect(res.headers.location).toBe('/')
    expect(res.headers['set-cookie']).toEqual([`zumi_pv=${GOOD}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200`])
    expect(r.previews.cookieForLink).toHaveBeenCalledWith('pl_b')
  })

  it('serves a password page, then accepts the POSTed password', async () => {
    const r = await rig(() => null)
    const page = await r.call({ host: PUBPW, path: '/__zumi/open/tok' })
    expect(page.status).toBe(200)
    expect(page.headers['content-type']).toMatch(/text\/html/)
    expect(page.body).toContain('method="post"')
    expect(page.body).toContain('action="/__zumi/open/tok"')
    expect(page.body).not.toMatch(/https?:\/\//)
    const done = await r.call({
      host: PUBPW,
      path: '/__zumi/open/tok',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'password=secret'
    })
    expect(done.status).toBe(303)
    expect(done.headers['set-cookie']).toHaveLength(1)
    expect(r.previews.openPublic).toHaveBeenLastCalledWith(expect.anything(), 'tok', 'secret')
  })

  it('a wrong password is the 404 body and never echoed', async () => {
    const r = await rig(() => null)
    const res = await r.call({
      host: PUBPW,
      path: '/__zumi/open/tok',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'password=hunter2'
    })
    expect(res.status).toBe(404)
    expect(res.body).toBe(PREVIEW_ENDED_TEXT)
    expect(res.body).not.toContain('hunter2')
  })

  it('caps the password POST body', async () => {
    const r = await rig(() => null)
    const res = await r
      .call({
        host: PUBPW,
        path: '/__zumi/open/tok',
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'password=' + 'x'.repeat(8000)
      })
      .catch(() => ({ status: 413 }))
    expect(res.status).toBe(413)
    expect(r.previews.openPublic).not.toHaveBeenCalled()
  })

  it('counts bad tokens, 429s past the limit and notes the lockout once', async () => {
    const r = await rig(() => null)
    for (let i = 0; i < 10; i++) {
      const res = await r.call({ host: PUB, path: '/__zumi/open/wrong' })
      if (res.status === 429) break
      expect(res.status).toBe(404)
      expect(res.body).toBe(PREVIEW_ENDED_TEXT)
    }
    const res = await r.call({ host: PUB, path: '/__zumi/open/tok' })
    expect(res.status).toBe(429)
    expect(res.headers['retry-after']).toBeDefined()
    expect(r.previews.noteLockout).toHaveBeenCalledTimes(1)
    expect(r.previews.noteLockout).toHaveBeenCalledWith('pv_1')
    await r.call({ host: PUB, path: '/__zumi/open/tok' })
    expect(r.previews.noteLockout).toHaveBeenCalledTimes(1)
  })

  it('blocks dev-server file paths on a public link, even encoded', async () => {
    const up = await upstream(ok)
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    for (const p of ['/@fs/etc/passwd', '/%40fs/etc/passwd', '/a/..%2f..%2fx', '/__inspect/']) {
      const res = await r.call({ host: PUB, path: p, headers: cookie() })
      expect(res.status).toBe(403)
      expect(res.body).toBe(PREVIEW_BLOCKED_TEXT)
    }
    expect(up.seen).toHaveLength(0)
    expect((await r.call({ host: PUB, path: '/app.js', headers: cookie() })).status).toBe(200)
    // A private preview is not filtered.
    expect((await r.call({ path: '/@fs/x', headers: cookie() })).status).toBe(200)
  })
})

describe('websocket upgrade', () => {
  function handshake(port: number, host: string, headers: Record<string, string> = {}): Promise<{ sock: Socket; head: string }> {
    return new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1')
      closers.push(() => sock.destroy())
      let buf = ''
      sock.on('error', reject)
      sock.setEncoding('latin1')
      sock.on('connect', () => {
        const hs = {
          host,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'sec-websocket-version': '13',
          ...headers
        }
        sock.write(
          'GET /ws HTTP/1.1\r\n' +
            Object.entries(hs)
              .map(([k, v]) => `${k}: ${v}\r\n`)
              .join('') +
            '\r\n'
        )
      })
      const onData = (d: string): void => {
        buf += d
        if (buf.includes('\r\n\r\n')) {
          sock.off('data', onData)
          resolve({ sock, head: buf })
        }
      }
      sock.on('data', onData)
      sock.on('close', () => resolve({ sock, head: buf }))
    })
  }

  async function wsUpstream(addr: '127.0.0.1' | '::1'): Promise<Up & { origins: (string | undefined)[] }> {
    const origins: (string | undefined)[] = []
    const up = await upstream(ok, addr)
    up.server.on('upgrade', (req: IncomingMessage, socket: Socket) => {
      origins.push(req.headers.origin)
      up.seen.push({ headers: req.headers, url: req.url ?? '' })
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
      socket.on('data', (d) => socket.write(d))
    })
    return Object.assign(up, { origins })
  }

  it.each([['127.0.0.1' as const], ['::1' as const]])('proxies and echoes through %s with the Origin rewritten', async (addr) => {
    if (addr === '::1' && !v6) return
    const up = await wsUpstream(addr)
    const r = await rig(() => ({ port: up.port, address: addr }))
    const { sock, head } = await handshake(r.port, PRIV, {
      origin: `http://${PRIV}`,
      cookie: `zumi_pv=${GOOD}; cb_session=s`,
      'x-forwarded-for': '1.2.3.4'
    })
    expect(head).toMatch(/^HTTP\/1\.1 101/)
    const echoed = new Promise<string>((res) => sock.once('data', (d: string) => res(d)))
    sock.write('ping')
    expect(await echoed).toBe('ping')
    expect(up.origins).toEqual([`http://localhost:${up.port}`])
    expect(up.seen[0]!.headers.host).toBe(`localhost:${up.port}`)
    expect(up.seen[0]!.headers.cookie).toBeUndefined()
    expect(up.seen[0]!.headers['x-forwarded-for']).toBeUndefined()
    expect(up.seen[0]!.headers.upgrade).toBe('websocket')
  })

  it('revoking a real service link closes an already upgraded socket', async () => {
    const up = await wsUpstream('127.0.0.1')
    let counter = 0
    const service = new PreviewService({
      mode: 'subdomain',
      domain: 'pv.test',
      slots: [],
      origin: 'http://zumibot.test',
      scan: async () => [{ port: up.port, address: '127.0.0.1' }],
      pgidOf: () => 1,
      untilOf: () => Date.now() + 3600_000,
      ownPort: 4317,
      sessionValid: async () => true,
      push: () => {},
      audit: () => {},
      now: Date.now,
      random: (n) => Buffer.alloc(n, ++counter),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as NodeJS.Timeout)
    })
    closers.push(() => service.shutdown())
    service.processChanged({ id: 'p', chatId: 'c', state: 'running', restarts: 0, startedAt: 1 } as Parameters<
      PreviewService['processChanged']
    >[0])
    await Promise.resolve()
    const pv = service.list('c')[0]!
    const { url } = await service.makePublic(pv.id, '1h', null)
    const host = new URL(url).host
    const link = service.byHost(parsePreviewHost(host, cfg))!.link!
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    for (const method of ['byHost', 'checkCookie', 'target', 'trackUpgrade'] as const) {
      r.previews[method] = service[method].bind(service) as never
    }
    const { sock, head } = await handshake(r.port, host, { cookie: 'zumi_pv=' + service.cookieForLink(link.id) })
    expect(head).toMatch(/^HTTP\/1\.1 101/)
    const closed = new Promise<void>((resolve) => sock.once('close', () => resolve()))
    service.revoke(pv.id, link.id)
    await closed
    expect(sock.destroyed).toBe(true)
  })

  it('leaves a foreign Origin alone', async () => {
    const up = await wsUpstream('127.0.0.1')
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    await handshake(r.port, PRIV, { origin: 'https://other.test', cookie: `zumi_pv=${GOOD}` })
    expect(up.origins).toEqual(['https://other.test'])
  })

  it('refuses an upgrade without a valid cookie', async () => {
    const up = await wsUpstream('127.0.0.1')
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const { head } = await handshake(r.port, PRIV)
    expect(head).toMatch(/^HTTP\/1\.1 404 Not Found/)
    expect(up.origins).toEqual([])
  })

  it('refuses a public upgrade on a blocked path', async () => {
    const up = await wsUpstream('127.0.0.1')
    const r = await rig(() => ({ port: up.port, address: '127.0.0.1' }))
    const { sock, head } = await new Promise<{ sock: Socket; head: string }>((resolve) => {
      const sock = net.connect(r.port, '127.0.0.1')
      closers.push(() => sock.destroy())
      let buf = ''
      sock.setEncoding('latin1')
      sock.on('data', (d: string) => (buf += d))
      sock.on('close', () => resolve({ sock, head: buf }))
      sock.write(
        `GET /@fs/etc/passwd HTTP/1.1\r\nhost: ${PUB}\r\nconnection: Upgrade\r\nupgrade: websocket\r\ncookie: zumi_pv=${GOOD}\r\n\r\n`
      )
    })
    expect(head).toMatch(/^HTTP\/1\.1 403/)
    expect(sock.destroyed).toBe(true)
    expect(up.origins).toEqual([])
  })
})

describe('tls ask', () => {
  it('answers 200 for a live label and 404 for others', async () => {
    const r = await rig(() => null)
    const get = (d: string) => r.call({ host: PRIV, path: `/tls-ask?domain=${encodeURIComponent(d)}` })
    expect((await get(PRIV)).status).toBe(200)
    expect((await get('unknown.pv.test')).status).toBe(404)
    const none = await r.call({ host: PRIV, path: '/tls-ask' })
    expect(none.status).toBe(404)
  })

  it('refuses a non-loopback peer and a forwarded request', async () => {
    const previews = { tlsAsk: vi.fn(() => true) } as unknown as PreviewService
    let status = 0
    const res = { writeHead: (s: number) => ((status = s), res), end: () => res } as unknown as ServerResponse
    serveTlsAsk(
      { url: `/tls-ask?domain=${PRIV}`, headers: {}, socket: { remoteAddress: '10.0.0.5' } } as unknown as IncomingMessage,
      res,
      previews
    )
    expect(status).toBe(403)
    serveTlsAsk(
      {
        url: `/tls-ask?domain=${PRIV}`,
        headers: { 'x-forwarded-for': '1.1.1.1' },
        socket: { remoteAddress: '127.0.0.1' }
      } as unknown as IncomingMessage,
      res,
      previews
    )
    expect(status).toBe(403)
    expect(previews.tlsAsk).not.toHaveBeenCalled()
    serveTlsAsk(
      { url: `/tls-ask?domain=${PRIV}`, headers: {}, socket: { remoteAddress: '::1' } } as unknown as IncomingMessage,
      res,
      previews
    )
    expect(status).toBe(200)
  })
})

describe('request target and upgrade races without listeners', () => {
  it.each(['http://h/@fs/x', '*'])('rejects %s before auth for HTTP and upgrade', async (url) => {
    const checkCookie = vi.fn()
    const ctx = { previews: { checkCookie }, host: { kind: 'label', label: 'a' } } as unknown as PreviewHttp
    const req = { url, headers: {} } as IncomingMessage
    const res = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() } as unknown as ServerResponse
    await servePreview(req, res, ctx)
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything())
    const sock = new net.Socket()
    await upgradePreview(req, sock, Buffer.alloc(0), ctx)
    expect(sock.destroyed).toBe(true)
    expect(checkCookie).not.toHaveBeenCalled()
  })

  it('does not connect after the client closes during auth', async () => {
    let resolve!: (ok: boolean) => void
    const target = vi.fn()
    const ctx = {
      previews: {
        byHost: () => ({ preview: { id: 'pv' }, link: null }),
        checkCookie: () =>
          new Promise<boolean>((r) => {
            resolve = r
          }),
        target
      },
      host: { kind: 'label', label: 'a' },
      secure: false
    } as unknown as PreviewHttp
    const sock = new net.Socket()
    const pending = upgradePreview({ url: '/', headers: { cookie: 'zumi_pv=x' } } as IncomingMessage, sock, Buffer.alloc(0), ctx)
    sock.destroy()
    resolve(true)
    await pending
    expect(target).not.toHaveBeenCalled()
  })
})
