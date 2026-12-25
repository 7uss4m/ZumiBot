import { writeFile } from 'node:fs/promises'
import http from 'node:http'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import { INVITE_GONE_TEXT, type Invite } from '@zumibot/shared/invite'
import { createLimiter } from '../../src/auth/rateLimit'
import type { GuestRoutes } from '../../src/http/guest'
import { allowGate, startRig, type Rig } from './helpers'

const GOOD = 'g'.repeat(43)
const ORIGIN = 'https://zumibot.test'

const invite = (id: string): Invite => ({
  id,
  tokenHash: '0'.repeat(64),
  scope: { kind: 'chat', chatId: 'c1' },
  guestName: 'Sam',
  createdAt: Date.now() - 1000,
  expiresAt: Date.now() + 3_600_000,
  spendCapUsd: null,
  spentUsd: 0,
  allowPlans: false
})

let rig: Rig | null = null
afterEach(async () => {
  await rig?.close()
  rig = null
})

interface Fx {
  attached: string[]
  revoked: boolean
  routes: GuestRoutes
}

/** The owner gate refuses everything; the guest routes know one token, which a test can revoke. */
async function start(o: { limiter?: GuestRoutes['limiter']; secure?: boolean } = {}): Promise<Fx> {
  const fx: Fx = {
    attached: [],
    revoked: false,
    routes: {
      invite: (t) => (t === GOOD && !fx.revoked ? invite('inv-1') : null),
      hub: { attach: (_ws, id) => void fx.attached.push(id) },
      webDir: '',
      originOk: async (req) => req.headers.origin === ORIGIN,
      ...(o.limiter ? { limiter: o.limiter } : {}),
      ...(o.secure ? { secure: true } : {})
    }
  }
  rig = await startRig({ gate: allowGate(false), guests: fx.routes })
  // The same object the server holds, so it reads the real folder on its next request.
  fx.routes.webDir = rig.webDir
  await writeFile(join(rig.webDir, 'guest.html'), '<html>guest</html>')
  await writeFile(join(rig.webDir, 'assets', 'guest-abc123.js'), 'console.log(2)')
  return fx
}

const cookie = (t = GOOD): Record<string, string> => ({ Cookie: `cb_guest=${t}` })
const get = (path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Response> =>
  fetch(`${rig!.base}${path}`, { redirect: 'manual', method, headers })

/** A request with the path exactly as written: fetch and URL fold `..` and `%2e%2e` away before they are sent. */
function raw(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: rig!.port, path, method: 'GET', headers }, (res) => {
      let body = ''
      res.on('data', (c: Buffer) => (body += c.toString()))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

function wsClose(path: string, headers: Record<string, string>): Promise<{ opened: boolean; code: number | null }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${rig!.port}${path}`, { headers })
    let opened = false
    ws.on('open', () => (opened = true))
    ws.on('close', (code) => resolve({ opened, code }))
    ws.on('error', () => resolve({ opened, code: null }))
    // An attached fake hub never closes the socket: stop waiting for it.
    setTimeout(() => {
      resolve({ opened, code: null })
      ws.terminate()
    }, 800)
  })
}

describe('https cookie name', () => {
  it('sets __Host-cb_guest and reads only that name, duplicates included', async () => {
    await start({ secure: true })
    const res = await get(`/invite/${GOOD}`)
    expect(res.headers.get('set-cookie')!).toMatch(new RegExp(`^__Host-cb_guest=${GOOD}; Path=/; HttpOnly; Secure;`))
    expect((await get('/guest', { Cookie: `__Host-cb_guest=bad; __Host-cb_guest=${GOOD}` })).status).toBe(200)
    expect((await get('/guest', cookie())).status).toBe(404) // the plain name no longer counts on https
  })
})

describe('GET /invite/<token>', () => {
  it('swaps a live token for the guest cookie and sends the guest to /guest', async () => {
    await start()
    const res = await get(`/invite/${GOOD}`)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/guest')
    const c = res.headers.get('set-cookie')!
    expect(c).toMatch(new RegExp(`^cb_guest=${GOOD}; `))
    for (const a of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(c).toContain(a)
    const age = Number(/Max-Age=(\d+)/.exec(c)![1])
    expect(age).toBeGreaterThan(3590)
    expect(age).toBeLessThanOrEqual(3600)
    expect(res.headers.get('cache-control')).toBe('no-store, private')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('answers a bad, malformed or extended path with the gone text, never the sign-in page', async () => {
    await start({ limiter: { ...createLimiter({ now: Date.now }), check: () => ({ allowed: true, retryAfterMs: 0 }) } })
    for (const p of [`/invite/${'b'.repeat(43)}`, '/invite/x/y', '/invite/', `/invite/${GOOD}/x`]) {
      const res = await get(p)
      expect(res.status, p).toBe(404)
      expect(res.headers.get('set-cookie'), p).toBeNull()
      expect(await res.text(), p).toBe(INVITE_GONE_TEXT + '\n')
    }
  })

  it('answers bare /invite with the same 404, not the sign-in page', async () => {
    await start()
    const res = await get('/invite')
    expect(res.status).toBe(404)
    expect(await res.text()).toBe(INVITE_GONE_TEXT + '\n')
  })

  it('is a 404 once the invite is revoked', async () => {
    const fx = await start()
    fx.revoked = true
    expect((await get(`/invite/${GOOD}`)).status).toBe(404)
  })

  it('cuts a flood of bad tokens off with a 429 that names no token', async () => {
    await start()
    const seen: number[] = []
    let last: Response | null = null
    for (let i = 0; i < 30; i++) {
      last = await get(`/invite/${String(i).padStart(43, 'z')}`)
      seen.push(last.status)
    }
    expect(seen.slice(0, 3)).toEqual([404, 404, 404])
    expect(seen).toContain(429)
    expect(last!.status).toBe(429)
    expect(last!.headers.get('retry-after')).toMatch(/^\d+$/)
    const body = await last!.text()
    expect(body).not.toContain('zzzz')
    // A limited address cannot try one more guess, even the right one.
    expect((await get(`/invite/${GOOD}`)).status).toBe(429)
  })

  it('does not count good links against the limit', async () => {
    await start()
    for (let i = 0; i < 12; i++) expect((await get(`/invite/${GOOD}`)).status).toBe(302)
  })

  it('uses an injected limiter', async () => {
    const limiter = createLimiter({ now: () => 0 })
    await start({ limiter })
    await get('/invite/' + 'b'.repeat(43))
    expect(limiter.size()).toBe(1)
  })

  it('refuses writes', async () => {
    await start()
    expect((await get(`/invite/${GOOD}`, {}, 'POST')).status).toBe(405)
  })

  it('is the usual path through the gate when the server has no guest routes', async () => {
    rig = await startRig({ gate: allowGate(false) })
    expect((await get(`/invite/${GOOD}`)).status).toBe(302)
    expect((await get(`/invite/${GOOD}`)).headers.get('location')).toBe('/login')
  })
})

describe('GET /guest', () => {
  it('serves the guest page to a live cookie, under the main app policy', async () => {
    await start()
    const res = await get('/guest', cookie())
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(await res.text()).toBe('<html>guest</html>')
    expect((await get('/guest', cookie(), 'HEAD')).status).toBe(200)
  })

  it('is the gone 404 without a cookie, with a revoked, odd or foreign one', async () => {
    const fx = await start()
    for (const h of [{}, cookie('b'.repeat(43)), cookie('x'), cookie(''), { Cookie: 'cb_guest' }, { Cookie: 'cb_session=' + GOOD }]) {
      const res = await get('/guest', h)
      expect(res.status, JSON.stringify(h)).toBe(404)
      expect(await res.text()).toBe(INVITE_GONE_TEXT + '\n')
    }
    fx.revoked = true
    expect((await get('/guest', cookie())).status).toBe(404) // checked on every request
  })

  it('refuses writes whatever the cookie', async () => {
    await start()
    expect((await get('/guest', cookie(), 'POST')).status).toBe(405)
    expect((await get('/guest', {}, 'POST')).status).toBe(405)
    expect((await get('/guest/assets/guest-abc123.js', cookie(), 'DELETE')).status).toBe(405)
  })

  it('serves its assets, and only to a live cookie', async () => {
    const fx = await start()
    for (const p of ['/guest/assets/guest-abc123.js', '/assets/guest-abc123.js']) {
      const res = await get(p, cookie())
      expect(res.status, p).toBe(200)
      expect(await res.text()).toBe('console.log(2)')
      expect((await get(p)).status, p).not.toBe(200)
    }
    fx.revoked = true
    expect((await get('/guest/assets/guest-abc123.js', cookie())).status).toBe(404)
  })

  it('answers nothing else under /guest, nor a path out of the folder', async () => {
    await start()
    for (const p of ['/guest/other', '/guest/', '/guest/ws', '/guest/assets/nope.js']) {
      expect((await get(p, cookie())).status, p).toBe(404)
    }
  })

  it('never lets a path climb out of the assets folder, whatever the encoding', async () => {
    await start()
    // The same names, as a valid cookie plus an owner file that exists one level up (guest.html, secret.txt).
    for (const p of [
      '/guest/assets/%2e%2e/guest.html',
      '/guest/assets/..%2fguest.html',
      '/assets/..%2fguest.html',
      '/assets/..%5cguest.html',
      '/assets/..%5cx',
      '/assets/%2e%2e/%2e%2e/etc/passwd',
      '/assets/%2e%2e/guest.html',
      '/guest/assets/../guest.html',
      '/assets/../index.html',
      '/assets/%00x'
    ]) {
      const res = await raw(p, cookie())
      expect(res.status, p).toBe(404)
      expect(res.body, p).not.toContain('guest')
      expect(res.body, p).not.toContain('app')
    }
  })

  it('goes out uncacheable and unindexed, its bundle files only unindexed', async () => {
    await start()
    const page = await get('/guest', cookie())
    expect(page.headers.get('cache-control')).toBe('no-store, private')
    expect(page.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(page.headers.get('referrer-policy')).toBe('no-referrer')
    for (const p of ['/guest/assets/guest-abc123.js', '/assets/guest-abc123.js']) {
      const a = await get(p, cookie())
      expect(a.headers.get('x-robots-tag'), p).toBe('noindex, nofollow')
      expect(a.headers.get('cache-control'), p).toContain('immutable')
    }
  })

  it('finds the real cookie behind a planted bad one', async () => {
    const fx = await start()
    for (const c of [`cb_guest=bad; cb_guest=${GOOD}`, `cb_guest=${'b'.repeat(43)}; x=1; cb_guest=${GOOD}`]) {
      expect((await get('/guest', { Cookie: c })).status, c).toBe(200)
    }
    expect((await wsClose('/guest/ws', { Cookie: `cb_guest=bad; cb_guest=${GOOD}`, Origin: ORIGIN })).opened).toBe(true)
    expect(fx.attached).toEqual(['inv-1'])
    expect((await get('/guest', { Cookie: 'cb_guest=bad; cb_guest=worse' })).status).toBe(404)
  })

  it('is the usual path through the gate when the server has no guest routes', async () => {
    rig = await startRig({ gate: allowGate(false) })
    expect((await get('/guest', cookie())).status).toBe(302)
  })
})

describe('the guest cookie on owner routes', () => {
  it('opens nothing: sign-in on a page, 401 on the API, a closed owner socket', async () => {
    await start()
    const page = await get('/', cookie())
    expect(page.status).toBe(302)
    expect(page.headers.get('location')).toBe('/login')
    expect((await get('/api/attachments/stage', cookie(), 'POST')).status).toBe(401)
    expect((await get('/index.html', cookie())).status).toBe(302) // only the bundle is shared, not the app's pages
    expect((await get('/assets/../secret.txt', cookie())).status).not.toBe(200)
    const r = await wsClose('/ws', { ...cookie(), Origin: ORIGIN })
    expect(r.code).toBe(CLOSE_SIGNED_OUT)
  })
})

describe('/guest/ws', () => {
  it('attaches a live cookie from our own origin to the guest hub', async () => {
    const fx = await start()
    const r = await wsClose('/guest/ws', { ...cookie(), Origin: ORIGIN })
    expect(r.opened).toBe(true)
    expect(fx.attached).toEqual(['inv-1'])
  })

  it('closes a foreign or missing Origin, and a missing, odd or revoked cookie', async () => {
    const fx = await start()
    for (const h of [
      { ...cookie(), Origin: 'https://evil.test' },
      { ...cookie() },
      { Origin: ORIGIN },
      { ...cookie('b'.repeat(43)), Origin: ORIGIN },
      { ...cookie('x'), Origin: ORIGIN }
    ]) {
      expect((await wsClose('/guest/ws', h)).code, JSON.stringify(h)).toBe(CLOSE_SIGNED_OUT)
    }
    fx.revoked = true
    expect((await wsClose('/guest/ws', { ...cookie(), Origin: ORIGIN })).code).toBe(CLOSE_SIGNED_OUT)
    expect(fx.attached).toEqual([])
  })

  it('is dropped when the server has no guest routes', async () => {
    rig = await startRig({ gate: allowGate(false) })
    expect((await wsClose('/guest/ws', { ...cookie(), Origin: ORIGIN })).code).toBeNull()
  })
})
