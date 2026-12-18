import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMBED_COPY, EMBED_DEFAULTS, type Embed } from '@zumibot/shared/embeds'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { clientIp } from '../../src/auth/guard'
import { EmbedService, type EmbedServiceDeps } from '../../src/core/embeds/embedService'
import { EmbedStore } from '../../src/core/embeds/embedStore'
import { ChatStore } from '../../src/core/store/chatStore'
import { createEmbedHandler } from '../../src/http/embed'
import { allowGate, startRig, type Rig } from './helpers'

const ORIGIN = 'https://example.com'
const KEY = 'pk_aaaaaaaaaaaaaaaaaaaaaa'
const V1 = 'abcdEFGHijklMNOPqrstuv'
const baseInput = {
  name: 'Shop',
  agent: 'helper',
  folder: '/srv/docs',
  origins: [ORIGIN],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30
}

interface Res {
  status: number
  headers: IncomingHttpHeaders
  text: string
}

let dir: string
let rig: Rig
let embeds: EmbedStore
let embed: Embed
let chatStore: ChatStore
let service: EmbedService
let listeners: Set<(p: ChatPush) => void>
let ips: (string | null)[]
let clock: number

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 40))

function call(
  method: string,
  path: string,
  o: { origin?: string | null; body?: string; headers?: Record<string, string> } = {}
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...o.headers }
    if (o.origin !== null) headers.origin = o.origin ?? ORIGIN
    if (o.body !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(Buffer.byteLength(o.body))
    }
    const req = httpRequest(`${rig.base}${path}`, { method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end(o.body)
  })
}

const postMsg = (body: unknown, o: { origin?: string | null; headers?: Record<string, string> } = {}): Promise<Res> =>
  call('POST', '/api/embed/messages', { ...o, body: typeof body === 'string' ? body : JSON.stringify(body) })

/** Opens the stream; `read()` is what arrived so far, `answered` settles on the status line, `done` when the server ends it. */
function openStream(path: string, origin: string | null = ORIGIN) {
  let text = ''
  let status = 0
  let headers: IncomingHttpHeaders = {}
  const req = httpRequest(`${rig.base}${path}`, { headers: origin === null ? {} : { origin } })
  // Waited on instead of a fixed sleep: slow runners (Windows CI) answer ten streams in more than 40ms.
  const answered = new Promise<void>((resolve) => {
    req.on('response', () => resolve())
    req.on('error', () => resolve())
  })
  const done = new Promise<void>((resolve) => {
    req.on('response', (res) => {
      status = res.statusCode ?? 0
      headers = res.headers
      res.on('data', (c: Buffer) => (text += c.toString()))
      res.on('end', () => resolve())
      res.on('close', () => resolve())
    })
    req.on('error', () => resolve())
  })
  req.end()
  return { read: () => ({ status, headers, text }), answered, done, close: () => req.destroy() }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'embed-http-'))
  clock = Date.UTC(2026, 11, 10, 12)
  listeners = new Set()
  ips = []
  chatStore = new ChatStore(join(dir, 'chats'), () => clock)
  let ids = 0
  let keys = 0
  embeds = new EmbedStore({
    file: join(dir, 'embeds.json'),
    now: () => clock,
    newId: () => `e${++ids}`,
    randomKey: () => (keys++ === 0 ? KEY : `pk_${String(keys).padStart(22, 'b')}`)
  })
  await embeds.load()
  embed = await embeds.create({ ...baseInput, title: 'Ask us', greeting: 'Hi!', color: '#112233' })
  const emit = (p: ChatPush): void => listeners.forEach((l) => l(p))
  let n = 0
  const deps: EmbedServiceDeps = {
    store: embeds,
    chatStore,
    chats: {
      // A turn that answers at once: stores the message and the reply, as ChatService would.
      send: async (chatId, text, messageId) => {
        const user: ChatItem = { type: 'user', id: messageId, text, ts: clock }
        await chatStore.saveItems(chatId, [user])
        await chatStore.update(chatId, { inFlight: true })
        emit({ chatId, kind: 'meta', meta: (await chatStore.get(chatId))! })
        await chatStore.saveItems(chatId, [user, { type: 'assistant', id: `a-${messageId}`, text: 'Open 9 to 5.', ts: clock }])
        emit({ chatId, kind: 'items', items: await chatStore.loadItems(chatId), clearStreaming: true })
        await chatStore.update(chatId, { inFlight: false })
        emit({ chatId, kind: 'meta', meta: (await chatStore.get(chatId))! })
      },
      addUserItems: async () => undefined,
      stopForCap: () => undefined
    },
    usage: { spentSince: () => 0 },
    onPush: (fn) => {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    scrub: (t) => t,
    timeZone: () => 'UTC',
    now: () => clock,
    newId: () => `id${++n}`,
    log: () => undefined
  }
  service = new EmbedService(deps)
})

afterEach(async () => {
  service.close()
  await rig?.close()
  await flush()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

async function start(o: { mode?: 'vps' | 'local'; script?: boolean; gate?: boolean } = {}): Promise<void> {
  await rig?.close()
  // The handler needs the rig's web folder, the rig needs the handler: it is made once the rig is up.
  let handler: ReturnType<typeof createEmbedHandler> | null = null
  rig = await startRig({ gate: allowGate(o.gate ?? false), embed: (req, res, path) => handler!(req, res, path) })
  if (o.script !== false) await writeFile(join(rig.webDir, 'embed.js'), 'console.log("widget")')
  handler = createEmbedHandler({
    service,
    mode: o.mode ?? 'vps',
    clientIp: (req) => {
      const ip = clientIp(req)
      ips.push(ip)
      return ip
    },
    webDir: rig.webDir
  })
}

describe('embed icon route', () => {
  it('serves the agent icon as an svg that cannot run anything, for an allowed origin', async () => {
    await start()
    const r = await call('GET', `/api/embed/icon?k=${KEY}`)
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toMatch(/^image\/svg\+xml/)
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['cross-origin-resource-policy']).toBe('cross-origin')
    expect(r.headers['content-security-policy']).toMatch(/default-src 'none'/)
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(r.headers.vary).toMatch(/Origin/)
    expect(r.headers['cache-control']).toMatch(/max-age=\d+/)
    expect(r.headers['set-cookie']).toBeUndefined()
    expect(r.text.startsWith('<svg ')).toBe(true)
    expect(r.text).toMatch(/fill="#[0-9a-f]{6}"/)
    expect(r.text).not.toMatch(/<script|on\w+=/i)
  })

  it('is 404 without CORS for another origin, none, a bad or unknown key, or a disabled embed', async () => {
    await start()
    for (const [path, origin] of [
      [`/api/embed/icon?k=${KEY}`, 'https://evil.example'],
      [`/api/embed/icon?k=${KEY}`, null],
      ['/api/embed/icon?k=nope', ORIGIN],
      ['/api/embed/icon', ORIGIN],
      ['/api/embed/icon?k=pk_bbbbbbbbbbbbbbbbbbbbbb', ORIGIN]
    ] as const) {
      const r = await call('GET', path, { origin })
      expect(r.status, `${path} ${origin}`).toBe(404)
      expect(r.headers['access-control-allow-origin']).toBeUndefined()
    }
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    const off = await call('GET', `/api/embed/icon?k=${KEY}`)
    expect(off.status).toBe(404)
    expect(off.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('is 404 in Local mode, and only a GET is answered', async () => {
    await start({ mode: 'local' })
    expect((await call('GET', `/api/embed/icon?k=${KEY}`)).status).toBe(404)
    await start()
    expect((await call('POST', `/api/embed/icon?k=${KEY}`, { body: '{}' })).status).toBe(404)
  })

  it('answers a preflight for it like the other routes', async () => {
    await start()
    const ok = await call('OPTIONS', `/api/embed/icon?k=${KEY}`)
    expect(ok.status).toBe(204)
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN)
  })
})

describe('embed routes, mode and origin', () => {
  it('answers 404 on every route in Local mode, with no CORS header', async () => {
    await start({ mode: 'local' })
    for (const [m, p] of [
      ['GET', '/embed.js'],
      ['GET', `/api/embed/config?k=${KEY}`],
      ['GET', `/api/embed/icon?k=${KEY}`],
      ['POST', '/api/embed/messages'],
      ['GET', `/api/embed/history?k=${KEY}&visitorId=${V1}`],
      ['GET', `/api/embed/stream?k=${KEY}&visitorId=${V1}`],
      ['POST', '/api/embed/human'],
      ['OPTIONS', '/api/embed/messages']
    ] as const) {
      const r = await call(m, p, { body: m === 'POST' ? '{}' : undefined })
      expect(r.status, `${m} ${p}`).toBe(404)
      expect(r.headers['access-control-allow-origin']).toBeUndefined()
    }
  })

  it('an allowed origin gets its own value back in CORS headers, never credentials, and needs no cookie or session', async () => {
    await start() // the gate denies everyone: the route must not reach it
    const r = await call('GET', `/api/embed/config?k=${KEY}`)
    expect(r.status).toBe(200)
    expect(JSON.parse(r.text)).toMatchObject({ title: 'Ask us', greeting: 'Hi!', accent: '#112233', open: true })
    expect(JSON.parse(r.text).tint).toMatch(/^#[0-9a-f]{6}$/)
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(r.headers.vary).toMatch(/Origin/)
    expect(r.headers['access-control-allow-methods']).toBe('GET, POST')
    expect(r.headers['access-control-allow-headers']).toBe('Content-Type')
    expect(r.headers['access-control-allow-credentials']).toBeUndefined()
    expect(r.headers['set-cookie']).toBeUndefined()
  })

  it('ignores a session cookie that rides along', async () => {
    await start()
    const r = await call('GET', `/api/embed/config?k=${KEY}`, { headers: { cookie: 'zumibot_session=abc; other=1' } })
    expect(r.status).toBe(200)
    expect(r.headers['set-cookie']).toBeUndefined()
  })

  it('another origin, or none, is a 404 without any CORS header', async () => {
    await start()
    for (const origin of ['https://evil.example', 'null', 'https://example.com.evil.example', null]) {
      const r = await call('GET', `/api/embed/config?k=${KEY}`, { origin })
      expect(r.status, String(origin)).toBe(404)
      expect(r.headers['access-control-allow-origin']).toBeUndefined()
      expect(r.headers['access-control-allow-methods']).toBeUndefined()
    }
    const post = await postMsg({ k: KEY, visitorId: V1, text: 'hi', clientId: 'client-msg-0001' }, { origin: 'https://evil.example' })
    expect(post.status).toBe(404)
    expect(post.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('a bad or unknown key is 404, and a disabled embed too', async () => {
    await start()
    expect((await call('GET', '/api/embed/config?k=nope')).status).toBe(404)
    expect((await call('GET', '/api/embed/config')).status).toBe(404)
    expect((await call('GET', '/api/embed/config?k=pk_bbbbbbbbbbbbbbbbbbbbbb')).status).toBe(404)
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    const r = await call('GET', `/api/embed/config?k=${KEY}`)
    expect(r.status).toBe(404)
    expect(r.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('unknown routes and wrong methods are 404', async () => {
    await start()
    expect((await call('GET', '/api/embed/nothing')).status).toBe(404)
    expect((await call('GET', '/api/embed/')).status).toBe(404)
    expect((await call('POST', `/api/embed/config?k=${KEY}`, { body: '{}' })).status).toBe(404)
    expect((await call('GET', '/api/embed/messages')).status).toBe(404)
    expect((await call('DELETE', `/api/embed/config?k=${KEY}`)).status).toBe(404)
  })

  it('answers a preflight for the widget with the key in the query, and refuses an origin the key does not list', async () => {
    await start()
    const ok = await call('OPTIONS', `/api/embed/messages?k=${KEY}`, {
      headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' }
    })
    expect(ok.status).toBe(204)
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(ok.headers['access-control-allow-methods']).toBe('GET, POST')
    expect(ok.headers['access-control-allow-headers']).toBe('Content-Type')
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined()
    const bad = await call('OPTIONS', `/api/embed/messages?k=${KEY}`, { origin: 'https://evil.example' })
    expect(bad.status).toBe(404)
    expect(bad.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('a preflight without a key (a POST names it in the body) is answered for a well-formed origin only; the real call still checks it', async () => {
    await start()
    const ok = await call('OPTIONS', '/api/embed/messages')
    expect(ok.status).toBe(204)
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN)
    expect((await call('OPTIONS', '/api/embed/messages', { origin: 'null' })).status).toBe(404)
    expect((await call('OPTIONS', '/api/embed/messages', { origin: 'https://a.example/path' })).status).toBe(404)
    expect((await call('OPTIONS', '/api/embed/messages', { origin: null })).status).toBe(404)
    expect((await call('OPTIONS', '/api/embed/nothing')).status).toBe(404)
    // The real call is still refused for an origin the key does not list.
    expect((await postMsg({ k: KEY, visitorId: V1, text: 'hi' }, { origin: 'https://evil.example' })).status).toBe(404)
  })
})

describe('POST /api/embed/messages', () => {
  const body = (o: Record<string, unknown> = {}) => ({
    k: KEY,
    visitorId: V1,
    text: 'where is pricing?',
    clientId: 'client-msg-0001',
    ...o
  })

  it('answers 202 with the message id, counts against the caller ip from X-Forwarded-For, and starts the turn', async () => {
    await start()
    const r = await postMsg(body(), { headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.7' } })
    expect(r.status).toBe(202)
    expect(JSON.parse(r.text)).toEqual({ messageId: 'client-msg-0001' })
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(ips).toEqual(['203.0.113.7'])
    await flush()
    const chat = (await chatStore.list())[0]!
    expect((await chatStore.loadItems(chat.id))[0]).toMatchObject({ type: 'user', text: 'where is pricing?' })
  })

  it('a body over 8 KB is 413, also when it is chunked, and nothing is started', async () => {
    await start()
    const big = JSON.stringify(body({ text: 'x'.repeat(EMBED_DEFAULTS.bodyMax) }))
    expect((await postMsg(big)).status).toBe(413)
    expect(await chatStore.list()).toEqual([])
    const chunked = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        `${rig.base}/api/embed/messages`,
        { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' } },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      req.on('error', reject)
      req.write(big.slice(0, 5000))
      req.end(big.slice(5000))
    })
    expect(chunked).toBe(413)
  })

  it('a visitorId of the wrong shape is 400, and so is a body that is not an object, bad JSON or a bad clientId or text type', async () => {
    await start()
    expect((await postMsg(body({ visitorId: 'short' }))).status).toBe(400)
    expect((await postMsg(body({ visitorId: 'a'.repeat(22) + '!' }))).status).toBe(400)
    expect((await postMsg(body({ visitorId: 7 }))).status).toBe(400)
    expect((await postMsg('[]')).status).toBe(400)
    expect((await postMsg('"x"')).status).toBe(400)
    expect((await postMsg('{nope')).status).toBe(400)
    expect((await postMsg('')).status).toBe(400)
    expect((await postMsg(body({ text: 5 }))).status).toBe(400)
    expect((await postMsg(body({ clientId: 'c'.repeat(65) }))).status).toBe(400)
    expect((await postMsg(body({ clientId: { a: 1 } }))).status).toBe(400)
    expect(await chatStore.list()).toEqual([])
  })

  it('a bad key in the body is 404, a missing clientId is fine', async () => {
    await start()
    expect((await postMsg(body({ k: 'nope' }))).status).toBe(404)
    const { clientId: _omit, ...noId } = body()
    expect((await postMsg(noId)).status).toBe(202)
  })

  it("passes the limiter's refusal on: status, visitor copy, and CORS so the widget can read it", async () => {
    await start()
    const long = await postMsg(body({ text: 'x'.repeat(EMBED_DEFAULTS.textMax + 1), clientId: 'client-msg-0002' }))
    expect(long.status).toBe(400)
    expect(long.headers['access-control-allow-origin']).toBe(ORIGIN)
    for (let i = 0; i < EMBED_DEFAULTS.ipMax; i++) await postMsg(body({ clientId: `client-msg-${100 + i}` }))
    const limited = await postMsg(body({ clientId: 'client-msg-9999' }))
    expect(limited.status).toBe(429)
    expect(JSON.parse(limited.text)).toMatchObject({ error: EMBED_COPY.busy })
    expect(limited.headers['access-control-allow-origin']).toBe(ORIGIN)
  })
})

describe('history, human, errors', () => {
  it('history is the visitor-visible items, 400 for a bad visitorId, 404 for a bad origin', async () => {
    await start()
    await postMsg({ k: KEY, visitorId: V1, text: 'hello', clientId: 'client-msg-0001' })
    await flush()
    const r = await call('GET', `/api/embed/history?k=${KEY}&visitorId=${V1}`)
    expect(r.status).toBe(200)
    expect((JSON.parse(r.text) as { items: { role: string; text: string }[] }).items.map((i) => [i.role, i.text])).toEqual([
      ['visitor', 'hello'],
      ['agent', 'Open 9 to 5.']
    ])
    expect(r.headers['cache-control']).toBe('no-store')
    expect((await call('GET', `/api/embed/history?k=${KEY}&visitorId=bad`)).status).toBe(400)
    expect((await call('GET', `/api/embed/history?k=${KEY}`)).status).toBe(400)
    expect((await call('GET', `/api/embed/history?k=${KEY}&visitorId=${V1}`, { origin: 'https://evil.example' })).status).toBe(404)
  })

  it('human: 200 with the team copy once the visitor has a chat; 404 before, 400 for a bad id', async () => {
    await start()
    const human = (b: unknown) => call('POST', '/api/embed/human', { body: JSON.stringify(b) })
    expect((await human({ k: KEY, visitorId: V1 })).status).toBe(404)
    await postMsg({ k: KEY, visitorId: V1, text: 'hello', clientId: 'client-msg-0001' })
    await flush()
    const r = await human({ k: KEY, visitorId: V1 })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.text)).toEqual({ message: EMBED_COPY.humanAsked })
    expect((await human({ k: KEY, visitorId: 'x' })).status).toBe(400)
    expect((await human('[]')).status).toBe(400)
  })

  it('error bodies are fixed text: nothing the caller sent comes back', async () => {
    await start()
    const r = await postMsg({ k: KEY, visitorId: '<script>alert(1)</script>', text: 'x' })
    expect(r.status).toBe(400)
    expect(r.text).not.toContain('script')
  })
})

describe('GET /api/embed/stream', () => {
  const path = `/api/embed/stream?k=${KEY}&visitorId=${V1}`

  it('is an event stream: item events as the turn ends, typing before, and CORS headers', async () => {
    await start()
    const s = openStream(path)
    await s.answered
    await postMsg({ k: KEY, visitorId: V1, text: 'hello', clientId: 'client-msg-0001' })
    // Until the turn ends, not a fixed pause: the fake turn writes files, slow on a busy Windows runner.
    await vi.waitFor(() => expect(s.read().text).toContain('event: idle'), { timeout: 5000 })
    const { status, headers, text } = s.read()
    expect(status).toBe(200)
    expect(headers['content-type']).toMatch(/^text\/event-stream/)
    expect(headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(headers['cache-control']).toBe('no-store')
    expect(text).toContain('event: typing')
    expect(text).toMatch(/event: item\ndata: .*Open 9 to 5\./)
    expect(text).toContain('event: idle')
    s.close()
  })

  it('closes open streams when the embed goes away', async () => {
    await start()
    const off = openStream(path)
    const rotated = openStream(path)
    await Promise.all([off.answered, rotated.answered])
    expect(off.read().status).toBe(200)
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    await off.done
    await rotated.done
    expect(off.read().text).toMatch(/event: closed\ndata: \{\}\n\n$/)
    expect(rotated.read().text).toMatch(/event: closed/)
  })

  it('closes with `closed` when the key is rotated, and when the embed is removed', async () => {
    await start()
    const a = openStream(path)
    await a.answered
    await embeds.rotateKey(embed.id)
    await a.done
    expect(a.read().text).toMatch(/event: closed/)
    const fresh = embeds.get(embed.id)!
    const b = openStream(`/api/embed/stream?k=${fresh.publicKey}&visitorId=${V1}`)
    await b.answered
    expect(b.read().status).toBe(200)
    await embeds.remove(embed.id)
    await b.done
    expect(b.read().text).toMatch(/event: closed/)
  })

  it('refuses a bad origin (404, no CORS), a bad visitorId (400) and a bad key (404)', async () => {
    await start()
    const bad = openStream(path, 'https://evil.example')
    await bad.done
    expect(bad.read().status).toBe(404)
    expect(bad.read().headers['access-control-allow-origin']).toBeUndefined()
    const none = openStream(path, null)
    await none.done
    expect(none.read().status).toBe(404)
    const id = openStream(`/api/embed/stream?k=${KEY}&visitorId=nope`)
    await id.done
    expect(id.read().status).toBe(400)
    const key = openStream(`/api/embed/stream?k=zzz&visitorId=${V1}`)
    await key.done
    expect(key.read().status).toBe(404)
  })

  it('frees the subscription when the client goes away', async () => {
    await start()
    const s = openStream(path)
    await s.answered
    expect(listeners.size).toBe(1)
    s.close()
    await vi.waitFor(() => expect(listeners.size).toBe(0), { timeout: 5000 })
  })

  it('allows only a few open streams per address', async () => {
    await start()
    const open = Array.from({ length: 10 }, () => openStream(path))
    await Promise.all(open.map((s) => s.answered))
    expect(open.map((s) => s.read().status)).toEqual(Array(10).fill(200))
    const extra = openStream(path)
    await extra.done
    expect(extra.read().status).toBe(429)
    // A key and origin that check out may read the refusal (the widget stops on it); the 429 names nothing else.
    expect(extra.read().headers['access-control-allow-origin']).toBe(ORIGIN)
    expect(extra.read().text).toBe('{"error":"Too many"}')
    // Any other origin, or a key nobody has, gets the plain 404 and no CORS: it cannot tell a full address from a missing key.
    const evil = openStream(path, 'https://evil.example')
    await evil.done
    expect(evil.read().status).toBe(404)
    expect(evil.read().headers['access-control-allow-origin']).toBeUndefined()
    const nokey = openStream(`/api/embed/stream?k=pk_${'z'.repeat(22)}&visitorId=${V1}`)
    await nokey.done
    expect(nokey.read().status).toBe(404)
    open[0]!.close()
    // The server frees the slot when it sees the close, which a slow runner may not have done yet.
    let again = openStream(path)
    for (let i = 0; i < 50; i++) {
      await again.answered
      if (again.read().status !== 429) break
      await flush()
      again = openStream(path)
    }
    expect(again.read().status).toBe(200)
    again.close()
    open.forEach((s) => s.close())
  })
})

describe('GET /embed.js', () => {
  it('is served with no session, cacheable, readable cross-origin, and without a cookie', async () => {
    await start()
    const r = await call('GET', '/embed.js', { origin: null })
    expect(r.status).toBe(200)
    expect(r.text).toBe('console.log("widget")')
    expect(r.headers['content-type']).toMatch(/^text\/javascript/)
    expect(r.headers['cache-control']).toBe('public, max-age=300')
    expect(r.headers['cross-origin-resource-policy']).toBe('cross-origin')
    expect(r.headers['set-cookie']).toBeUndefined()
    expect((await call('GET', '/embed.js', { origin: 'https://anything.example' })).status).toBe(200)
  })

  it('is a 404 until the bundle is built, and serves nothing else from the folder', async () => {
    await start({ script: false })
    expect((await call('GET', '/embed.js')).status).toBe(404)
    await start()
    // These never reach the handler: they go on to the session gate (which this rig denies) and serve nothing.
    for (const p of ['/embed.js/../index.html', '/embed.js.map', '/api/embed/embed.js', '/api/embed/../index.html']) {
      const r = await call('GET', p, { origin: null })
      expect(r.status, p).not.toBe(200)
      expect(r.text).not.toContain('widget')
    }
    expect((await call('POST', '/embed.js')).status).toBe(404)
  })

  it('answers HEAD without a body', async () => {
    await start()
    const r = await call('HEAD', '/embed.js')
    expect(r.status).toBe(200)
    expect(r.text).toBe('')
  })
})

describe('stream keep-alive', () => {
  it('sends a ping comment on its period', async () => {
    rig = await startRig({ embed: (req, res, p) => handler(req, res, p) })
    const handler = createEmbedHandler({ service, mode: 'vps', clientIp, webDir: rig.webDir, pingMs: 30 })
    const s = openStream(`/api/embed/stream?k=${KEY}&visitorId=${V1}`)
    await new Promise((r) => setTimeout(r, 150))
    expect(s.read().text).toContain(': ping\n\n')
    s.close()
  })
})

describe('body deadline', () => {
  it('a body that never arrives is answered 408 and the socket is dropped, with no CORS', async () => {
    rig = await startRig({ embed: (req, res, p) => handler(req, res, p) })
    const handler = createEmbedHandler({ service, mode: 'vps', clientIp, webDir: rig.webDir, bodyMs: 60 })
    const out = await new Promise<{ status: number; headers: IncomingHttpHeaders; closed: boolean }>((resolve, reject) => {
      const req = httpRequest(`${rig.base}/api/embed/messages`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'content-length': '50' }
      })
      req.on('response', (res) => {
        res.resume()
        res.on('close', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, closed: true }))
      })
      req.on('error', reject)
      req.flushHeaders() // the headers, never the body
    })
    expect(out.status).toBe(408)
    expect(out.headers['access-control-allow-origin']).toBeUndefined()
    expect(await chatStore.list()).toEqual([])
  })

  it('a body that arrives in time is read as usual', async () => {
    rig = await startRig({ embed: (req, res, p) => handler(req, res, p) })
    const handler = createEmbedHandler({ service, mode: 'vps', clientIp, webDir: rig.webDir, bodyMs: 2000 })
    const r = await postMsg({ k: KEY, visitorId: V1, text: 'hi', clientId: 'client-msg-0001' })
    expect(r.status).toBe(202)
  })
})
