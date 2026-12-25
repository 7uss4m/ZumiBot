import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import { EXTENSION_ORIGIN, PANEL_PROTOCOL, panelCookieName } from '@zumibot/shared/webPanel'
import { createLimiter } from '../../src/auth/rateLimit'
import { PANEL_ONCE_MS, PANEL_SESSION_MS, PanelAccess } from '../../src/core/webpick/panelAccess'
import { createPanelHub, type PanelHub } from '../../src/rpc/panelHub'
import { allowGate, startRig, type Rig } from './helpers'

const ORIGIN = 'https://zumibot.test'
let rig: Rig, access: PanelAccess, hub: PanelHub, clock: number, secure: boolean

beforeEach(async () => {
  clock = 1_000_000
  secure = false
  access = new PanelAccess(() => clock)
  hub = createPanelHub({
    handlers: { 'chats:list': async () => [], 'vault:list': async () => ['secret'] },
    connHandlers: {},
    chat: async () => null,
    lastFolders: async () => ({}),
    record: async () => ({}) as never,
    discard: async () => undefined,
    isValid: async () => true
  })
  const routes = {
    access,
    hub: () => hub,
    webDir: '',
    originOk: async (req: { headers: { origin?: string } }) => req.headers.origin === ORIGIN,
    limiter: createLimiter({ now: () => clock }),
    secure: () => secure
  }
  // The gate refuses everyone: what answers here answers on the panel's own cookie.
  rig = await startRig({ gate: allowGate(false), panel: routes })
  routes.webDir = rig.webDir
})
afterEach(async () => {
  hub.dispose()
  await rig.close()
})

const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(rig.base + path, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
const enter = async (browser = 'b1'): Promise<string> => {
  const res = await post('/panel/enter', { code: access.code(browser) })
  expect(res.status).toBe(204)
  return res.headers.get('set-cookie')!.split(';')[0]!
}
const ticketOf = async (cookie: string): Promise<string> =>
  ((await (await post('/panel/ticket', {}, { cookie })).json()) as { ticket: string }).ticket
const open = (protocols: string[], origin = ORIGIN, path = '/panel/ws'): Promise<WebSocket | number> =>
  new Promise((resolve) => {
    const ws = new WebSocket(rig.base.replace('http', 'ws') + path, protocols, { origin })
    let done = false
    ws.on('error', () => resolve(-1))
    ws.on('close', (code) => !done && resolve(code))
    ws.on('open', () =>
      setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) resolve(((done = true), ws))
      }, 40)
    )
  })
const ask = (ws: WebSocket, method: string): Promise<{ ok: boolean }> =>
  new Promise((resolve) => {
    ws.once('message', (d) => resolve(JSON.parse(String(d))))
    ws.send(JSON.stringify({ id: 1, method, args: [] }))
  })

describe('getting in', () => {
  it('takes a code once, within its time, from our own page', async () => {
    const code = access.code('b1')
    expect((await post('/panel/enter', { code }, { origin: 'https://evil.test' })).status).toBe(403)
    expect((await post('/panel/enter', { code })).status).toBe(204)
    expect((await post('/panel/enter', { code })).status).toBe(401)
    const late = access.code('b1')
    clock += PANEL_ONCE_MS
    expect((await post('/panel/enter', { code: late })).status).toBe(401)
  })
  it('sets a cookie no script reads, Secure over https', async () => {
    const plain = (await post('/panel/enter', { code: access.code('b1') })).headers.get('set-cookie')!
    expect(plain).toMatch(/^cb_panel=\S+; Path=\/; HttpOnly; SameSite=Lax/)
    secure = true
    const https = (await post('/panel/enter', { code: access.code('b1') })).headers.get('set-cookie')!
    expect(https.startsWith(`${panelCookieName(true)}=`) && https.includes('Secure')).toBe(true)
  })
  it('slows down guessing', async () => {
    const codes: number[] = []
    for (let i = 0; i < 5; i++) codes.push((await post('/panel/enter', { code: 'x'.repeat(43) })).status)
    expect(codes).toContain(429)
  })
  it('ends with its time and with the browser', async () => {
    const cookie = await enter()
    const other = await enter('b2')
    access.keep(new Set(['b2']))
    expect((await post('/panel/ticket', {}, { cookie })).status).toBe(401)
    expect((await post('/panel/ticket', {}, { cookie: other })).status).toBe(200)
    clock += PANEL_SESSION_MS
    expect((await post('/panel/ticket', {}, { cookie: other })).status).toBe(401)
  })
})

describe('framing', () => {
  it('lets only our extension frame the panel, and nothing else be framed', async () => {
    const cookie = await enter()
    for (const headers of [{}, { cookie }] as Record<string, string>[]) {
      const res = await fetch(`${rig.base}/panel`, { headers })
      expect(res.headers.get('x-frame-options')).toBeNull()
      expect(res.headers.get('content-security-policy')).toContain(`frame-ancestors ${EXTENSION_ORIGIN}`)
      expect(res.headers.get('cache-control')).toContain('no-store')
      expect((await res.text()).includes('app')).toBe('cookie' in headers)
    }
    for (const path of ['/', '/panel/enter.js', '/panel/other', '/chat/c1', '/panelx']) {
      const res = await fetch(rig.base + path, { headers: { cookie }, redirect: 'manual' })
      expect(res.headers.get('x-frame-options'), path).toBe('SAMEORIGIN')
      expect(res.headers.get('content-security-policy'), path).not.toContain('chrome-extension')
    }
  })
})

describe('what the cookie opens', () => {
  it('opens the bundle and a chat’s files, and nothing else of the server', async () => {
    const cookie = await enter()
    const get = async (path: string, init: RequestInit = {}): Promise<number> =>
      (await fetch(rig.base + path, { ...init, headers: { cookie, ...(init.headers as Record<string, string>) }, redirect: 'manual' }))
        .status
    expect(await get('/assets/app-abc123.js')).toBe(200)
    // The page links these: refused, each would load the sign-in page instead.
    for (const path of ['/favicon.png', '/manifest.webmanifest']) expect([200, 404], path).toContain(await get(path))
    expect((await fetch(`${rig.base}/assets/app-abc123.js`, { redirect: 'manual' })).status).not.toBe(200)
    expect(await get('/api/attachments/none')).toBe(404)
    for (const path of ['/api/backup', '/api/export/c1', '/api/audit/export', '/api/snapshots/x', '/api/proofs/a/b/c'])
      expect(await get(path), path).toBe(401)
    expect(await get('/chat/c1')).not.toBe(200)
    // A file is staged only from our own page.
    expect(await get('/api/attachments/stage?name=a.txt', { method: 'POST', body: 'x', headers: { origin: 'https://evil.test' } })).toBe(
      403
    )
  })
})

describe('the socket', () => {
  it('opens on a fresh ticket alone, once, and knows only the allowed methods', async () => {
    const cookie = await enter()
    const ticket = await ticketOf(cookie)
    const ws = (await open([PANEL_PROTOCOL, ticket])) as WebSocket
    expect(ws.protocol).toBe(PANEL_PROTOCOL)
    expect((await ask(ws, 'chats:list')).ok).toBe(true)
    expect((await ask(ws, 'vault:list')).ok).toBe(false)
    expect(await open([PANEL_PROTOCOL, ticket])).toBe(CLOSE_SIGNED_OUT)
    expect(await open([PANEL_PROTOCOL, await ticketOf(cookie)], 'https://evil.test')).toBe(CLOSE_SIGNED_OUT)
    expect(await open([PANEL_PROTOCOL])).toBe(CLOSE_SIGNED_OUT)
    ws.close()
  })
  it('is not the owner’s socket', async () => {
    const cookie = await enter()
    const got = await new Promise((resolve) => {
      const ws = new WebSocket(rig.base.replace('http', 'ws') + '/ws', { origin: ORIGIN, headers: { cookie } })
      ws.on('error', () => resolve('refused'))
      ws.on('close', (c) => resolve(c))
    })
    expect(got).toBe(CLOSE_SIGNED_OUT)
  })
  it('is cut when its browser is removed, and the others stay', async () => {
    const a = (await open([PANEL_PROTOCOL, await ticketOf(await enter('b1'))])) as WebSocket
    const b = (await open([PANEL_PROTOCOL, await ticketOf(await enter('b2'))])) as WebSocket
    const closed = new Promise((r) => a.on('close', r))
    hub.closeBrowser('b1')
    expect(await closed).toBe(CLOSE_SIGNED_OUT)
    expect(b.readyState).toBe(WebSocket.OPEN)
    b.close()
  })
})
