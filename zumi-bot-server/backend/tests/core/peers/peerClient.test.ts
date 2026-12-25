import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PEER_V, type PeerAskBody, type PeerPoll } from '@zumibot/shared/peers'
import { CONNECT_ATTEMPT_MS, PeerClient, peerErrorText, peerRequest } from '../../../src/core/peers/peerClient'
import { PeerStore } from '../../../src/core/peers/peerStore'

const fakeVault = () => ({
  sealExtra: async (id: string, at: number, body: unknown) =>
    `s:${id}:${at}:${Buffer.from(JSON.stringify(body)).reverse().toString('base64')}`,
  openExtra: (id: string, at: number, sealed: string): unknown => {
    const prefix = `s:${id}:${at}:`
    return sealed.startsWith(prefix) ? JSON.parse(Buffer.from(sealed.slice(prefix.length), 'base64').reverse().toString()) : null
  }
})

const TOKEN = 'T'.repeat(43)
const SECRET = 'S'.repeat(43)
const OWN_ID = 'f'.repeat(16)
const PEER_ID = 'c'.repeat(16)
const BOOT = 'boot-1'

interface Seen {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}
type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void
let server: Server
let port = 0
let seen: Seen[] = []
let handler: Handler
let dir: string
let store: PeerStore
let clock: number
let sleeps: number[]

const poll = (o: Partial<PeerPoll> = {}): PeerPoll => ({ v: PEER_V, bootId: BOOT, state: 'working', pending: 0, chatId: '', ...o })
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
const drop = (req: IncomingMessage) => req.socket.destroy()
// Answers each call in turn from a script; the last entry repeats.
const script = (...steps: Handler[]): Handler => {
  let i = 0
  return (req, res, s) => steps[Math.min(i++, steps.length - 1)]!(req, res, s)
}
const sendPoll =
  (status: number, o: Partial<PeerPoll> = {}): Handler =>
  (_q, res) =>
    json(res, status, poll(o))

const sleep = async (ms: number) => {
  sleeps.push(ms)
  clock += ms
}
const make = (over: Partial<ConstructorParameters<typeof PeerClient>[0]> = {}) =>
  new PeerClient({ store, ownServerId: async () => OWN_ID, ownLabel: async () => 'vps', now: () => clock, sleep, ...over })
const ASK = { agent: 'bob', message: 'hi', from: { agent: 'alice', chatKey: 'a'.repeat(32) }, chain: [] } satisfies Omit<
  PeerAskBody,
  'v' | 'askId'
>

async function addPeer(url = `http://127.0.0.1:${port}`): Promise<void> {
  await store.addOutbound({ serverId: PEER_ID, label: 'mac', url, token: TOKEN, agents: [], mine: false })
}
const stateOf = async () => (await store.outbound())[0]!.state

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  seen = []
  sleeps = []
  clock = 1_000_000
  handler = (_q, res) => json(res, 404, { error: 'Not found' })
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }
      seen.push(s)
      handler(req, res, s)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
  dir = await fs.mkdtemp(join(tmpdir(), 'peerclient-'))
  let n = 0
  store = new PeerStore({
    file: join(dir, 'peers.json'),
    vault: fakeVault(),
    now: () => clock,
    random: (k) => createHash('sha256').update(`s${++n}`).digest().subarray(0, k)
  })
})
afterEach(async () => {
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
  await store.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('ask', () => {
  it('posts, long-polls, reports every poll and ends done', async () => {
    await addPeer()
    handler = script(
      sendPoll(202, { state: 'working' }),
      sendPoll(200, { state: 'waiting', pending: 1 }),
      sendPoll(200, { state: 'done', reply: 'the answer', chatId: 'c1' })
    )
    const polls: PeerPoll[] = []
    const out = await make().ask(PEER_ID, ASK, new AbortController().signal, (p) => polls.push(p))
    expect(out).toEqual({ state: 'done', reply: 'the answer' })
    expect(polls.map((p) => p.state)).toEqual(['working', 'waiting', 'done'])
    const [post, g1] = seen
    expect(post!.method).toBe('POST')
    expect(post!.url).toBe('/api/peer/asks')
    expect(post!.headers.authorization).toBe(`Bearer ${TOKEN}`)
    const body = JSON.parse(post!.body) as PeerAskBody
    expect(body).toMatchObject({ v: PEER_V, agent: 'bob', message: 'hi' })
    expect(body.askId).toMatch(/^[0-9a-f-]{36}$/)
    expect(g1!.method).toBe('GET')
    expect(g1!.url).toBe(`/api/peer/asks/${body.askId}?wait=25&v=${PEER_V}`)
    expect(g1!.headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('runs a side ask on the side routes', async () => {
    await addPeer()
    handler = script(sendPoll(202), sendPoll(200, { state: 'done', reply: 'short' }))
    const out = await make().side(
      PEER_ID,
      { agent: 'bob', question: 'why?', from: { agent: 'alice', chatKey: 'a'.repeat(32) } },
      new AbortController().signal
    )
    expect(out).toEqual({ state: 'done', reply: 'short' })
    expect(seen[0]!.url).toBe('/api/peer/side')
    const sideId = (JSON.parse(seen[0]!.body) as { sideId: string }).sideId
    expect(seen[1]!.url).toBe(`/api/peer/side/${sideId}?wait=25&v=${PEER_V}`)
  })

  it('maps every final poll', async () => {
    await addPeer()
    const cases: [Partial<PeerPoll>, unknown][] = [
      [{ state: 'stopped' }, { state: 'stopped' }],
      [{ state: 'failed' }, { state: 'failed' }],
      [{ state: 'busy' }, { state: 'busy' }],
      [
        { state: 'limited', resetsAt: 77 },
        { state: 'limited', resetsAt: 77 }
      ],
      [{ state: 'limited' }, { state: 'limited', resetsAt: null }],
      [{ state: 'failed', refusal: 'notExposed' }, { refusal: 'notExposed' }]
    ]
    for (const [p, want] of cases) {
      handler = sendPoll(202, p)
      expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual(want)
    }
  })

  it('sends DELETE and ends stopped when the signal aborts', async () => {
    await addPeer()
    let held: ServerResponse | null = null
    let deleted: () => void = () => {}
    const gotDelete = new Promise<void>((r) => (deleted = r))
    handler = (req, res, s) => {
      if (s.method === 'POST') return json(res, 202, poll())
      if (s.method === 'DELETE') {
        res.writeHead(204)
        res.end()
        return deleted()
      }
      held = res // the long-poll is never answered
    }
    const ac = new AbortController()
    const run = make().ask(PEER_ID, ASK, ac.signal, (p) => {
      if (p.state === 'working') setTimeout(() => ac.abort(), 20)
    })
    expect(await run).toEqual({ state: 'stopped' })
    await gotDelete
    const del = seen.find((s) => s.method === 'DELETE')!
    const askId = (JSON.parse(seen[0]!.body) as PeerAskBody).askId
    expect(del.url).toBe(`/api/peer/asks/${askId}?v=${PEER_V}`)
    expect(del.headers.authorization).toBe(`Bearer ${TOKEN}`)
    void held
  })

  it('retries with 1 s doubling backoff while the owner is down, then resumes', async () => {
    await addPeer()
    handler = script(sendPoll(202), drop, drop, sendPoll(200, { state: 'done', reply: 'back' }))
    const out = await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})
    expect(out).toEqual({ state: 'done', reply: 'back' })
    expect(sleeps).toEqual([1000, 2000])
  })

  it('retries a first POST with the same askId', async () => {
    await addPeer()
    handler = script(drop, sendPoll(202), sendPoll(200, { state: 'done', reply: 'ok' }))
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ state: 'done', reply: 'ok' })
    const ids = seen.filter((s) => s.method === 'POST').map((s) => (JSON.parse(s.body) as PeerAskBody).askId)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
  })

  it('retries 5xx and 429 like a dropped connection', async () => {
    await addPeer()
    handler = script(
      (_q, res) => json(res, 503, { error: 'x' }),
      (_q, res) => json(res, 429, { error: 'Too many' }),
      sendPoll(202, { state: 'done', reply: 'r' })
    )
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ state: 'done', reply: 'r' })
    expect(sleeps).toEqual([1000, 2000])
  })

  it('caps the backoff at 30 s and gives up past 10 minutes without an answer', async () => {
    await addPeer()
    handler = drop
    const out = await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})
    expect(out).toEqual({ gone: true })
    expect(sleeps.slice(0, 6)).toEqual([1000, 2000, 4000, 8000, 16000, 30000])
    expect(Math.max(...sleeps)).toBe(30000)
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThan(600_000)
  })

  it('counts the give-up clock from the last answer, not from the start', async () => {
    await addPeer()
    handler = script(
      sendPoll(202),
      (req, res, s) => {
        clock += 500_000 // a long long-poll answered
        sendPoll(200)(req, res, s)
      },
      drop
    )
    const out = await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})
    expect(out).toEqual({ gone: true })
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThan(600_000)
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeLessThan(700_000)
  })

  it('ends restarted when the bootId changes or the owner says restarted', async () => {
    await addPeer()
    handler = script(sendPoll(202), sendPoll(200, { bootId: 'boot-2' }))
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ refusal: 'restarted' })
    handler = script(sendPoll(202), sendPoll(200, { state: 'failed', refusal: 'restarted' }))
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ refusal: 'restarted' })
  })

  it('marks the peer revoked on 401 and version on 409', async () => {
    await addPeer()
    handler = (_q, res) => json(res, 401, { error: 'Unauthorized' })
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ revoked: true })
    expect(await stateOf()).toBe('revoked')
    handler = (_q, res) => json(res, 409, { v: 2 })
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ version: true })
    expect(await stateOf()).toBe('version')
  })

  it('also treats 401 on a long-poll as revoked', async () => {
    await addPeer()
    handler = script(sendPoll(202), (_q, res) => json(res, 401, { error: 'Unauthorized' }))
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ revoked: true })
    expect(await stateOf()).toBe('revoked')
  })

  it('sets the state back to ok after a good answer', async () => {
    await addPeer()
    await store.updateOutbound(PEER_ID, { state: 'unreachable' })
    handler = script(sendPoll(202), sendPoll(200, { state: 'done', reply: 'x' }))
    await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})
    expect(await stateOf()).toBe('ok')
  })

  it('never follows a redirect, and ends at once as unreachable', async () => {
    await addPeer()
    handler = (_q, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/elsewhere` })
      res.end()
    }
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ gone: true })
    expect(seen.map((s) => s.url)).toEqual(['/api/peer/asks'])
    expect(sleeps).toEqual([])
    expect(await stateOf()).toBe('unreachable')
  })

  it('spaces the polls of an owner that ignores wait', async () => {
    await addPeer()
    let n = 0
    handler = (_q, res) =>
      ++n < 5 ? json(res, n === 1 ? 202 : 200, poll({ state: 'working' })) : json(res, 200, poll({ state: 'done', reply: 'x' }))
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ state: 'done', reply: 'x' })
    // The fake clock does not move while the fake answers, so every non-final poll answered in no time is spaced by a second.
    expect(sleeps).toEqual([1000, 1000, 1000])
  })

  it('returns revoked when the peer is removed while the owner is failing', async () => {
    await addPeer()
    handler = script(sendPoll(202), async (req) => {
      await store.removeOutbound(PEER_ID)
      drop(req)
    })
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ revoked: true })
    expect(await store.outbound()).toEqual([])
  })

  it('uses the new token when the peer is paired again during an outage', async () => {
    await addPeer()
    const NEW = 'N'.repeat(43)
    handler = script(
      sendPoll(202),
      async (req) => {
        await store.addOutbound({ serverId: PEER_ID, label: 'mac', url: `http://127.0.0.1:${port}`, token: NEW, agents: [], mine: false })
        drop(req)
      },
      sendPoll(200, { state: 'done', reply: 'again' })
    )
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ state: 'done', reply: 'again' })
    expect(seen.at(-1)!.headers.authorization).toBe(`Bearer ${NEW}`)
  })

  it('ends revoked at the next poll when the peer is removed while polling goes well', async () => {
    await addPeer()
    handler = script(sendPoll(202), async (_q, res) => {
      await store.removeOutbound(PEER_ID)
      json(res, 200, poll())
    })
    const polls: PeerPoll[] = []
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, (p) => polls.push(p))).toEqual({ revoked: true })
    // The POST and the one poll that was in flight; none after the removal.
    expect(seen.map((x) => x.method)).toEqual(['POST', 'GET'])
  })

  it('uses the new token at the next poll when the peer is paired again while polling goes well', async () => {
    await addPeer()
    const NEW = 'N'.repeat(43)
    handler = script(
      sendPoll(202),
      async (_q, res) => {
        await store.addOutbound({ serverId: PEER_ID, label: 'mac', url: `http://127.0.0.1:${port}`, token: NEW, agents: [], mine: false })
        json(res, 200, poll())
      },
      sendPoll(200, { state: 'done', reply: 'again' })
    )
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ state: 'done', reply: 'again' })
    expect(seen.map((x) => x.headers.authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`, `Bearer ${NEW}`])
  })

  it('refuses plain http without the dev hook, before any connection', async () => {
    await addPeer()
    delete process.env['ZUMIBOT_TEST_PEER_HTTP']
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ gone: true })
    expect(seen).toHaveLength(0)
  })

  it('refuses an answer past 256 KB as unreachable', async () => {
    await addPeer()
    handler = (_q, res) => json(res, 202, poll({ state: 'done', reply: 'x'.repeat(300_000) }))
    expect(await make().ask(PEER_ID, ASK, new AbortController().signal, () => {})).toEqual({ gone: true })
  })

  it('is gone for an unknown peer', async () => {
    expect(await make().ask('nope', ASK, new AbortController().signal, () => {})).toEqual({ gone: true })
  })
})

describe('pair', () => {
  const code = () => `http://127.0.0.1:${port}#${SECRET}`
  const answer = { v: PEER_V, serverId: PEER_ID, token: TOKEN, agents: [{ name: 'bob', description: 'd', color: null, icon: null }] }

  it('redeems the code and stores the peer with its token', async () => {
    handler = (_q, res) => json(res, 200, answer)
    expect(await make().pair(code(), 'mac', true)).toEqual({ ok: true })
    expect(seen[0]!.method).toBe('POST')
    expect(seen[0]!.url).toBe('/api/peer/pair')
    expect(seen[0]!.headers.authorization).toBeUndefined()
    expect(JSON.parse(seen[0]!.body)).toEqual({ v: PEER_V, code: SECRET, serverId: OWN_ID, label: 'vps' })
    const [p] = await store.outbound()
    expect(p).toMatchObject({ id: PEER_ID, label: 'mac', url: `http://127.0.0.1:${port}`, mine: true, agents: answer.agents })
    expect(await store.tokenOf(PEER_ID)).toBe(TOKEN)
  })

  it('answers with a fixed sentence for each failure, none holding the secret or a path', async () => {
    const c = make()
    const check = async (h: Handler | null, want: RegExp, pairCode = code()) => {
      if (h) handler = h
      const out = await c.pair(pairCode, 'mac', false)
      expect(out).toHaveProperty('error')
      const e = (out as { error: string }).error
      expect(e).toMatch(want)
      expect(e).not.toContain(SECRET)
      expect(e).not.toContain(TOKEN)
      expect(e).not.toContain('/api')
    }
    await check(null, /not a valid pair code/i, 'garbage')
    await check(null, /not a valid pair code/i, `https://mac.example.com#short`)
    await check((_q, res) => json(res, 401, { error: 'Unauthorized' }), /used or has expired/i)
    await check((_q, res) => json(res, 409, { v: 2 }), /another ZumiBot version/i)
    await check((_q, res) => json(res, 429, { error: 'Too many' }), /too many attempts/i)
    await check((_q, res) => json(res, 200, { nonsense: true }), /not a ZumiBot peer|did not answer/i)
    await check(drop, /could not reach 127\.0\.0\.1/i)
    expect(await store.outbound()).toHaveLength(0)
  })

  it('reports a taken or bad label and a full peer list', async () => {
    handler = (_q, res) => json(res, 200, answer)
    await make().pair(code(), 'mac', false)
    handler = (_q, res) => json(res, 200, { ...answer, serverId: 'd'.repeat(16) })
    const taken = await make().pair(code(), 'mac', false)
    expect((taken as { error: string }).error).toMatch(/label/i)
    const bad = await make().pair(code(), 'Has Space', false)
    expect((bad as { error: string }).error).toMatch(/label/i)
    for (let i = 0; i < 8; i++) {
      handler = (_q, res) => json(res, 200, { ...answer, serverId: `${i}`.repeat(16) })
      expect(await make().pair(code(), `p${i}`, false)).toEqual({ ok: true })
    }
    handler = (_q, res) => json(res, 200, { ...answer, serverId: 'e'.repeat(16) })
    expect(((await make().pair(code(), 'extra', false)) as { error: string }).error).toMatch(/too many peers/i)
  })
})

describe('agents', () => {
  const agentList = [{ name: 'bob', description: 'd', color: null, icon: null }]
  it('saves the list and the time, and sets the state ok', async () => {
    await addPeer()
    await store.updateOutbound(PEER_ID, { state: 'unreachable' })
    handler = (_q, res) => json(res, 200, { v: PEER_V, serverId: PEER_ID, agents: agentList })
    expect(await make().agents(PEER_ID)).toEqual(agentList)
    expect(seen[0]!.url).toBe(`/api/peer/agents?v=${PEER_V}`)
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`)
    const [p] = await store.outbound()
    expect(p).toMatchObject({ agents: agentList, agentsAt: clock, state: 'ok' })
  })
  it('returns null and sets the state on a failure', async () => {
    await addPeer()
    const c = make()
    handler = (_q, res) => json(res, 401, {})
    expect(await c.agents(PEER_ID)).toBeNull()
    expect(await stateOf()).toBe('revoked')
    handler = (_q, res) => json(res, 409, { v: 2 })
    expect(await c.agents(PEER_ID)).toBeNull()
    expect(await stateOf()).toBe('version')
    handler = drop
    expect(await c.agents(PEER_ID)).toBeNull()
    expect(await stateOf()).toBe('unreachable')
    expect(await c.agents('nope')).toBeNull()
  })
})

describe('agents and shutdown', () => {
  it('an aborted refresh writes nothing to the store, before or after the answer', async () => {
    await addPeer()
    await store.updateOutbound(PEER_ID, { state: 'unreachable' })
    const writes: string[] = []
    const spy = new Proxy(store, {
      get: (t, k, r) =>
        k === 'updateOutbound'
          ? (...a: unknown[]) => (writes.push(String(k)), (t.updateOutbound as (...x: unknown[]) => unknown)(...a))
          : Reflect.get(t, k, r)
    })
    const ctl = new AbortController()
    // The shutdown comes while the request is out; the answer that follows must not be stored.
    handler = (_q, res) => {
      ctl.abort()
      json(res, 200, { v: PEER_V, serverId: PEER_ID, agents: [{ name: 'late', description: '', color: null, icon: null }] })
    }
    expect(await make({ store: spy }).agents(PEER_ID, ctl.signal)).toBeNull()
    expect(writes).toEqual([])
    expect((await store.outbound())[0]).toMatchObject({ agents: [], state: 'unreachable' })
    // Already aborted: no request at all.
    seen = []
    expect(await make({ store: spy }).agents(PEER_ID, ctl.signal)).toBeNull()
    expect(seen).toEqual([])
    expect(writes).toEqual([])
  })

  it('the shutdown signal of the client does the same for every list refresh', async () => {
    await addPeer()
    const down = new AbortController()
    const writes: string[] = []
    const spy = new Proxy(store, {
      get: (t, k, r) =>
        k === 'updateOutbound'
          ? (...a: unknown[]) => (writes.push('w'), (t.updateOutbound as (...x: unknown[]) => unknown)(...a))
          : Reflect.get(t, k, r)
    })
    handler = (_q, res) => {
      down.abort()
      json(res, 401, {})
    }
    expect(await make({ store: spy, shutdown: down.signal }).agents(PEER_ID)).toBeNull()
    expect(writes).toEqual([])
    expect(await stateOf()).toBe('ok')
  })
})

describe('peerErrorText', () => {
  it('names a certificate problem, a blocked address and anything else apart', () => {
    for (const code of [
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID'
    ]) {
      expect(peerErrorText({ why: 'net', code }, 'mac.example.com')).toBe("mac.example.com's certificate is not trusted.")
    }
    expect(peerErrorText({ why: 'net', code: 'ECONNREFUSED' }, 'mac.example.com')).toBe('Could not reach mac.example.com.')
    expect(peerErrorText({ why: 'blocked', code: null }, 'mac.example.com')).toBe('Could not reach mac.example.com.')
  })
})

describe('peerRequest', () => {
  it('gives each address longer to connect than the 250 ms Node allows by default', async () => {
    let opts: https.RequestOptions | undefined
    const spy = vi.spyOn(https, 'request').mockImplementation(((o: https.RequestOptions) => {
      opts = o
      throw new Error('not sent')
    }) as never)
    try {
      const lookup = async () => [{ address: '93.184.215.14', family: 4 }]
      const r = await peerRequest({ url: new URL('https://office.example.com/x'), method: 'GET', token: null, timeoutMs: 1000, lookup })
      expect(r).toMatchObject({ ok: false, code: 'EREQUEST' })
      expect((opts as { autoSelectFamilyAttemptTimeout?: number }).autoSelectFamilyAttemptTimeout).toBe(CONNECT_ATTEMPT_MS)
      expect(CONNECT_ATTEMPT_MS).toBeGreaterThanOrEqual(1000)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('streamed peer requests', () => {
  it('sends a file range and downloads under a byte cap without following redirects', async () => {
    const { peerRequest } = await import('../../../src/core/peers/peerClient')
    const file = join(dir, 'source')
    const dest = join(dir, 'dest')
    await fs.writeFile(file, '0123456789')
    handler = (_q, res) => res.end('answer')
    const opts = { url: new URL(`http://127.0.0.1:${port}/api/peer/teleport/trip/part`), token: TOKEN, timeoutMs: 1000 }
    expect(await peerRequest({ ...opts, method: 'PUT', upload: { file, offset: 2, length: 3 } })).toMatchObject({ ok: true, status: 200 })
    expect(seen[0].body).toBe('234')
    expect(await peerRequest({ ...opts, method: 'GET', download: { file: dest, maxBytes: 6 } })).toMatchObject({ ok: true })
    expect(await fs.readFile(dest, 'utf8')).toBe('answer')
    expect(await peerRequest({ ...opts, method: 'GET', download: { file: dest, maxBytes: 2 } })).toMatchObject({ ok: false })
    handler = (_q, res) => {
      res.writeHead(302, { Location: '/elsewhere' })
      res.end()
    }
    expect(await peerRequest({ ...opts, method: 'GET' })).toMatchObject({ ok: false, code: 'REDIRECT' })
  })
})
