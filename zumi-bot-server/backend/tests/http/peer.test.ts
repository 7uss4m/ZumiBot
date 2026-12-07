import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PEER_CAPS, PEER_V, type PeerAskBody, type PeerPairAnswer, type PeerPoll, type PeerSideBody } from '@zumibot/shared/peers'
import type { AgentSummary } from '@zumibot/shared/types'
import { createLimiter } from '../../src/auth/rateLimit'
import { PeerAskRegistry, PEER_LIVE_MAX, type PeerFinal } from '../../src/core/peers/peerAsks'
import { auditedPeerRuns } from '../../src/core/peers/peerAudit'
import { PeerStore, type InboundPeer } from '../../src/core/peers/peerStore'
import { createPeerHandler } from '../../src/http/peer'
import { allowGate, startRig, type Rig } from './helpers'

const SID_A = 'a'.repeat(16)
const SID_B = 'b'.repeat(16)
const OWN_SID = 'f'.repeat(16)

const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: `${name} does things\nsecond line`,
  color: 'blue',
  icon: 'bot',
  error: null,
  builtIn: false,
  ...o
})
const AGENTS: AgentSummary[] = [
  agent('bob'),
  agent('carol'),
  agent('zumi-bot', { builtIn: true }),
  agent('broken', { error: 'bad file' }),
  agent('remote', { provider: 'ag-ui' }),
  agent('Zumi-Bot'),
  agent('Bob'),
  agent('messy', { description: 'first\rhidden\u0007 line\nsecond' })
]

// A reversible fake seal, as the store tests use.
const fakeVault = () => ({
  sealExtra: async (id: string, at: number, body: unknown) => `s:${id}:${at}:${Buffer.from(JSON.stringify(body)).toString('base64')}`,
  openExtra: (id: string, at: number, sealed: string): unknown => {
    const prefix = `s:${id}:${at}:`
    return sealed.startsWith(prefix) ? JSON.parse(Buffer.from(sealed.slice(prefix.length), 'base64').toString()) : null
  }
})

let dir: string
let rig: Rig
let store: PeerStore
let registry: PeerAskRegistry
let clock: number
let seed: number
let runs: { peer: InboundPeer; body: PeerAskBody; signal: AbortSignal; finish(f: PeerFinal): void }[]
let sides: { peer: InboundPeer; body: PeerSideBody; finish(f: PeerFinal): void }[]
let audited: { peerId: string; label: string; kind: string; agent: string }[]

const random = (n: number) => createHash('sha256').update(`seed-${++seed}`).digest().subarray(0, n)

async function start(o: { mode?: 'vps' | 'local'; gateAllow?: boolean } = {}): Promise<void> {
  dir = await mkdtemp(join(tmpdir(), 'cb-peer-'))
  clock = 1_000_000
  seed = 0
  runs = []
  sides = []
  audited = []
  store = new PeerStore({ file: join(dir, 'peers.json'), vault: fakeVault(), now: () => clock, random })
  await store.load()
  // The owner's checks, as far as these tests look: only bob may be asked. A refusal runs nothing and reports nothing.
  const asks = {
    runForPeer: (
      peer: InboundPeer,
      body: PeerAskBody,
      signal: AbortSignal,
      onState: (s: { state: 'working' | 'waiting'; pending: number }) => void
    ) => {
      if (body.agent !== 'bob') return Promise.resolve<PeerFinal>({ refusal: 'notExposed' })
      onState({ state: 'working', pending: 0 })
      return new Promise<PeerFinal>((resolve) => {
        signal.addEventListener('abort', () => resolve({ state: 'stopped' }))
        runs.push({ peer, body, signal, finish: resolve })
      })
    },
    sideForPeer: (peer: InboundPeer, body: PeerSideBody, _signal: AbortSignal, onAccepted?: (chatId: string) => void) => {
      if (body.agent !== 'bob') return Promise.resolve<PeerFinal>({ refusal: 'notExposed' })
      onAccepted?.('chat-s')
      return new Promise<PeerFinal>((resolve) => sides.push({ peer, body, finish: resolve }))
    }
  }
  registry = new PeerAskRegistry({
    ...auditedPeerRuns(asks, (e) => audited.push({ peerId: e.peer.id, label: e.peer.label, kind: e.kind, agent: e.agent })),
    bootId: 'boot-1'
  })
  const handler = createPeerHandler({
    store,
    registry,
    bootId: 'boot-1',
    agents: async () => AGENTS,
    mode: o.mode ?? 'vps',
    limiter: createLimiter({ now: () => clock }),
    now: () => clock
  })
  rig = await startRig({ gate: allowGate(o.gateAllow ?? true), peer: handler })
}

/** Pairs a server with the owner and returns its token. */
async function pair(serverId = SID_A, label = 'laptop', o: { agents?: string[]; mine?: boolean; auto?: boolean } = {}): Promise<string> {
  const { code } = await store.invite('https://owner.test', { agents: o.agents ?? ['bob'], auto: o.auto ?? false, mine: o.mine ?? false })
  const out = await store.redeem(code.split('#')[1]!, { serverId, label })
  return out!.token
}

const url = (path: string): string => `${rig.base}/api/peer/${path}`
const auth = (token: string | null): Record<string, string> => (token === null ? {} : { Authorization: `Bearer ${token}` })
const json = { 'Content-Type': 'application/json' }
const post = (path: string, token: string | null, body: unknown, extra: Record<string, string> = {}): Promise<Response> =>
  fetch(url(path), {
    method: 'POST',
    headers: { ...json, ...auth(token), ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
const get = (path: string, token: string | null): Promise<Response> => fetch(url(path), { headers: auth(token) })
const del = (path: string, token: string | null): Promise<Response> => fetch(url(path), { method: 'DELETE', headers: auth(token) })

const FROM = { agent: 'Ann', chatKey: 'a'.repeat(32) }
const askBody = (askId = 'ask-1', o: Partial<PeerAskBody> = {}): PeerAskBody => ({
  v: PEER_V,
  askId,
  agent: 'bob',
  message: 'hello secret message',
  from: FROM,
  chain: [],
  ...o
})
const sideBody = (sideId = 'side-1'): PeerSideBody => ({ v: PEER_V, sideId, agent: 'bob', question: 'quick q', from: FROM })

beforeEach(async () => {
  await start()
})
afterEach(async () => {
  await rig.close()
  registry.close()
  await rm(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('auth', () => {
  it('answers 401 with the same short body for no token, a wrong token and a malformed header', async () => {
    const token = await pair()
    const seen: [number, string][] = []
    for (const make of [
      () => get(`agents?v=${PEER_V}`, null),
      () => get(`agents?v=${PEER_V}`, 'x'.repeat(43)),
      () => get(`agents?v=${PEER_V}`, 'short'),
      () => fetch(url(`agents?v=${PEER_V}`), { headers: { Authorization: `Basic ${token}` } }),
      () => fetch(url(`agents?v=${PEER_V}`), { headers: { Authorization: `Bearer  ${token}` } }),
      () => post('asks', null, askBody())
    ]) {
      const r = await make()
      seen.push([r.status, await r.text()])
      clock += 120_000 // past the limiter's backoff, so each reaches the token check
    }
    for (const s of seen) expect(s).toEqual([401, '{"error":"Unauthorized"}'])
  })

  it('accepts the right token and marks every answer no-store', async () => {
    const token = await pair()
    const r = await get(`agents?v=${PEER_V}`, token)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    const bad = await get(`agents?v=${PEER_V}`, null)
    expect(bad.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses a revoked peer at once', async () => {
    const token = await pair()
    expect((await get(`agents?v=${PEER_V}`, token)).status).toBe(200)
    await store.removeInbound(SID_A)
    expect((await get(`agents?v=${PEER_V}`, token)).status).toBe(401)
  })

  it('is reachable without a session cookie while the other /api/ routes still need one', async () => {
    await rig.close()
    await start({ gateAllow: false })
    const token = await pair()
    expect((await get(`agents?v=${PEER_V}`, token)).status).toBe(200)
    const other = await fetch(`${rig.base}/api/attachments/stage`, { method: 'POST' })
    expect(other.status).toBe(401)
  })

  it('does not check the Origin header: the token is the only auth', async () => {
    const token = await pair()
    const r = await post('side', token, sideBody(), { Origin: 'https://evil.test' })
    expect(r.status).toBe(202)
  })

  it('never puts the token into a log line, even when a call fails', async () => {
    const token = await pair()
    const lines: string[] = []
    for (const m of ['log', 'error', 'warn', 'info'] as const)
      vi.spyOn(console, m).mockImplementation((...a) => void lines.push(a.map(String).join(' ')))
    vi.spyOn(store, 'inboundByToken').mockRejectedValue(new Error(`boom ${token}`))
    const r = await get(`agents?v=${PEER_V}`, token)
    expect(r.status).toBe(500)
    expect(await r.text()).toBe('{"error":"Server error"}')
    expect(lines.join('\n')).not.toContain(token)
  })
})

describe('protocol version', () => {
  it('answers 409 {v} for a missing or wrong v, after the auth check', async () => {
    const token = await pair()
    for (const make of [
      () => get('agents', token),
      () => get('agents?v=2', token),
      () => post('asks', token, { ...askBody(), v: 2 }),
      () => post('asks', token, { askId: 'x' }),
      () => post('side', token, { ...sideBody(), v: '1' }),
      () => get('asks/ask-1?wait=0', token),
      () => del('asks/ask-1', token)
    ]) {
      const r = await make()
      expect([r.status, await r.json()]).toEqual([409, { v: PEER_V }])
    }
    // No token and a wrong v is a plain 401: the version is not told to strangers.
    clock += 120_000
    const r = await get('agents?v=2', null)
    expect(r.status).toBe(401)
  })
})

describe('GET agents', () => {
  it('lists only the agents exposed to this peer that are loadable, never Zumi Bot or a remote agent', async () => {
    const token = await pair(SID_A, 'laptop', { agents: ['bob', 'zumi-bot', 'broken', 'remote', 'ghost'] })
    const r = await get(`agents?v=${PEER_V}`, token)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({
      v: PEER_V,
      serverId: await store.serverId(),
      agents: [{ name: 'bob', description: 'bob does things', color: 'blue', icon: 'bot' }]
    })
  })

  it('lists an agent only under the exact name exposed: a file differing only in case is never listed', async () => {
    const token = await pair(SID_A, 'laptop', { agents: ['bob'] })
    const names = ((await (await get(`agents?v=${PEER_V}`, token)).json()) as { agents: { name: string }[] }).agents.map((a) => a.name)
    expect(names).toEqual(['bob'])
  })

  it('sends a description as one clean line, with no control character', async () => {
    const token = await pair(SID_A, 'laptop', { agents: ['messy'] })
    const body = (await (await get(`agents?v=${PEER_V}`, token)).json()) as { agents: { description: string }[] }
    expect(body.agents[0]!.description).toBe('first')
  })

  it('does not tell a peer about agents exposed only to another peer', async () => {
    await pair(SID_A, 'laptop', { agents: ['bob'] })
    const tokenB = await pair(SID_B, 'phone', { agents: ['carol'] })
    const body = (await (await get(`agents?v=${PEER_V}`, tokenB)).json()) as { agents: { name: string }[] }
    expect(body.agents.map((a) => a.name)).toEqual(['carol'])
  })
})

describe('POST pair', () => {
  const pairBody = (code: string, serverId = SID_A) => ({ v: PEER_V, code, serverId, label: 'My Laptop' })

  it('redeems a code once: the answer carries the token and the exposed agents, the same code again is 401', async () => {
    const { code } = await store.invite('https://owner.test', { agents: ['bob', 'ghost'], auto: false, mine: false })
    const secret = code.split('#')[1]!
    const r = await post('pair', null, pairBody(secret))
    expect(r.status).toBe(200)
    const out = (await r.json()) as PeerPairAnswer
    expect(out).toMatchObject({ v: PEER_V, serverId: await store.serverId(), agents: [{ name: 'bob' }] })
    expect(out.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // The new token works at once.
    expect((await get(`agents?v=${PEER_V}`, out.token)).status).toBe(200)
    clock += 120_000
    const again = await post('pair', null, pairBody(secret, SID_B))
    expect([again.status, await again.text()]).toEqual([401, '{"error":"Unauthorized"}'])
  })

  it('answers 401 for an unknown code and 400 for a body with extra keys or a bad shape', async () => {
    expect((await post('pair', null, pairBody('A'.repeat(43)))).status).toBe(401)
    clock += 120_000
    expect((await post('pair', null, { ...pairBody('A'.repeat(43)), extra: 1 })).status).toBe(400)
    clock += 120_000
    expect((await post('pair', null, '{not json')).status).toBe(400)
    clock += 120_000
    expect((await post('pair', null, { v: PEER_V })).status).toBe(400)
  })

  it('answers 409 for a wrong v', async () => {
    const r = await post('pair', null, { ...pairBody('A'.repeat(43)), v: 9 })
    expect([r.status, await r.json()]).toEqual([409, { v: PEER_V }])
  })

  it('rate-limits by IP: after a run of bad codes even a good one gets 429', async () => {
    const { code } = await store.invite('https://owner.test', { agents: ['bob'], auto: false, mine: false })
    const statuses: number[] = []
    for (let i = 0; i < 20; i++) statuses.push((await post('pair', null, pairBody('A'.repeat(43)))).status)
    expect(statuses).toContain(429)
    expect(statuses.filter((s) => s === 401).length).toBeLessThan(20)
    const good = await post('pair', null, pairBody(code.split('#')[1]!))
    expect([good.status, await good.text()]).toEqual([429, '{"error":"Too many"}'])
  })
})

describe('rate limit on a bad token', () => {
  it('counts against the same limiter, so the right token waits too', async () => {
    const token = await pair()
    for (let i = 0; i < 12; i++) await get(`agents?v=${PEER_V}`, 'y'.repeat(43))
    const r = await get(`agents?v=${PEER_V}`, token)
    expect([r.status, await r.text()]).toEqual([429, '{"error":"Too many"}'])
    clock += 20 * 60_000
    expect((await get(`agents?v=${PEER_V}`, token)).status).toBe(200)
  })
})

describe('body limits', () => {
  it('answers 413 for a body past the cap, before parsing it', async () => {
    const token = await pair()
    const r = await post('asks', token, 'x'.repeat(PEER_CAPS.bodyBytes + 1))
    expect([r.status, await r.text()]).toEqual([413, '{"error":"Too large"}'])
  })

  it('answers 400 for extra keys, a bad id, invalid JSON and deep nesting', async () => {
    const token = await pair()
    const bad = [
      { ...askBody(), extra: 1 },
      { ...askBody(), askId: 'has space' },
      { ...askBody(), askId: '../x' },
      { ...askBody(), from: { ...FROM, extra: 1 } },
      { ...askBody(), chain: 'no' },
      '{"v":1,',
      `{"v":1,"x":${'['.repeat(200)}${']'.repeat(200)}}`,
      '[]',
      'null'
    ]
    for (const b of bad) {
      const r = await post('asks', token, b)
      expect([r.status, await r.text()]).toEqual([400, '{"error":"Bad request"}'])
    }
    expect(runs).toHaveLength(0)
  })

  it('answers 404 for an unknown route', async () => {
    const token = await pair()
    for (const make of [() => get(`nope?v=${PEER_V}`, token), () => get(`asks?v=${PEER_V}`, token), () => post('agents', token, {})]) {
      const r = await make()
      expect([r.status, await r.text()]).toEqual([404, '{"error":"Not found"}'])
    }
  })
})

describe('asks', () => {
  it('starts an ask: 202 with the first poll, and runs it once however often the POST is retried', async () => {
    const token = await pair()
    const r = await post('asks', token, askBody())
    expect(r.status).toBe(202)
    expect(await r.json()).toEqual({ v: PEER_V, bootId: 'boot-1', state: 'working', pending: 0, chatId: '' })
    expect((await post('asks', token, askBody())).status).toBe(202)
    expect(runs).toHaveLength(1)
    expect(runs[0]!.peer.id).toBe(SID_A)
  })

  it('long-polls: answers at once on a change, with the reply when the run ends', async () => {
    const token = await pair()
    await post('asks', token, askBody())
    const pending = get(`asks/ask-1?v=${PEER_V}&wait=5`, token)
    setTimeout(() => runs[0]!.finish({ state: 'done', reply: 'the answer' }), 30)
    const r = await pending
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ v: PEER_V, bootId: 'boot-1', state: 'done', pending: 0, chatId: '', reply: 'the answer' })
  })

  it('answers a refusal as a failed poll', async () => {
    const token = await pair()
    await post('asks', token, askBody())
    runs[0]!.finish({ refusal: 'notExposed' })
    const r = await get(`asks/ask-1?v=${PEER_V}&wait=5`, token)
    expect((await r.json()) as PeerPoll).toMatchObject({ state: 'failed', refusal: 'notExposed' })
  })

  it("answers 200 failed/restarted for an unknown id, and for another peer's ask", async () => {
    const tokenA = await pair(SID_A, 'laptop')
    const tokenB = await pair(SID_B, 'phone')
    await post('asks', tokenA, askBody())
    const expected = { v: PEER_V, bootId: 'boot-1', state: 'failed', pending: 0, chatId: '', refusal: 'restarted' }
    for (const make of [() => get(`asks/nope?v=${PEER_V}&wait=0`, tokenA), () => get(`asks/ask-1?v=${PEER_V}&wait=0`, tokenB)]) {
      const r = await make()
      expect([r.status, await r.json()]).toEqual([200, expected])
    }
  })

  it('lets a peer stop only its own ask', async () => {
    const tokenA = await pair(SID_A, 'laptop')
    const tokenB = await pair(SID_B, 'phone')
    await post('asks', tokenA, askBody())
    const other = await del(`asks/ask-1?v=${PEER_V}`, tokenB)
    expect([other.status, await other.text()]).toEqual([204, ''])
    expect(runs[0]!.signal.aborted).toBe(false)
    const own = await del(`asks/ask-1?v=${PEER_V}`, tokenA)
    expect([own.status, await own.text()]).toEqual([204, ''])
    expect(runs[0]!.signal.aborted).toBe(true)
  })

  it('answers 400 for an id that is not an id, without touching the registry', async () => {
    const token = await pair()
    for (const id of ['a%20b', 'a'.repeat(65), '..%2Fx', 'a.b']) {
      const r = await get(`asks/${id}?v=${PEER_V}&wait=0`, token)
      expect([r.status, await r.text()]).toEqual([400, '{"error":"Bad request"}'])
    }
  })

  it('treats a bad wait as no wait', async () => {
    const token = await pair()
    await post('asks', token, askBody())
    for (const w of ['abc', '-5', 'Infinity']) {
      const r = await get(`asks/ask-1?v=${PEER_V}&wait=${w}`, token)
      expect(r.status).toBe(200)
    }
  })

  it('keeps the source chat id and title only for a peer marked mine', async () => {
    const tokenA = await pair(SID_A, 'laptop', { mine: false })
    const tokenB = await pair(SID_B, 'phone', { mine: true })
    const from = { ...FROM, chatId: 'chat-9', chatTitle: 'Private plans' }
    await post('asks', tokenA, askBody('a1', { from }))
    await post('asks', tokenB, askBody('b1', { from }))
    expect(runs[0]!.body.from).toEqual(FROM)
    expect(runs[1]!.body.from).toEqual(from)
  })

  it("stops a peer's running asks when it is removed", async () => {
    const token = await pair()
    store.onInboundRemoved((id) => registry.stopPeer(id))
    await post('asks', token, askBody())
    await store.removeInbound(SID_A)
    expect(runs[0]!.signal.aborted).toBe(true)
  })
})

describe('a token revoked while a poll is held', () => {
  it('answers 401, not restarted, for an ask and for a side ask', async () => {
    const token = await pair()
    store.onInboundRemoved((id) => registry.stopPeer(id))
    await post('asks', token, askBody())
    await post('side', token, sideBody())
    const ask = get(`asks/ask-1?v=${PEER_V}&wait=5`, token)
    const side = get(`side/side-1?v=${PEER_V}&wait=5`, token)
    await new Promise((r) => setTimeout(r, 50))
    await store.removeInbound(SID_A)
    for (const r of [await ask, await side]) expect([r.status, await r.text()]).toEqual([401, '{"error":"Unauthorized"}'])
  })

  it('still answers restarted for an unknown id of a peer that is still paired', async () => {
    const token = await pair()
    expect(await (await get(`asks/nope?v=${PEER_V}&wait=0`, token)).json()).toMatchObject({ state: 'failed', refusal: 'restarted' })
  })
})

describe('request budget per peer', () => {
  const agentsOf = (token: string) => get(`agents?v=${PEER_V}`, token)

  it('answers 429 Too many past 300 authenticated requests a minute, per peer, and starts again next minute', async () => {
    const a = await pair(SID_A, 'laptop')
    const b = await pair(SID_B, 'phone')
    const statuses: number[] = []
    for (let i = 0; i < 305; i++) statuses.push((await agentsOf(a)).status)
    expect(statuses.slice(0, 300).every((s) => s === 200)).toBe(true)
    expect(statuses.slice(300)).toEqual([429, 429, 429, 429, 429])
    const over = await agentsOf(a)
    expect([over.status, await over.text()]).toEqual([429, '{"error":"Too many"}'])
    // Another peer has its own budget.
    expect((await agentsOf(b)).status).toBe(200)
    clock += 60_000
    expect((await agentsOf(a)).status).toBe(200)
  })

  it('never counts against the IP limiter, and counts a long-poll once', async () => {
    const a = await pair(SID_A, 'laptop')
    await post('asks', a, askBody())
    for (let i = 0; i < 320; i++) await agentsOf(a)
    // 20 refusals would have locked the IP for 15 minutes had they counted as failures.
    clock += 60_000
    expect((await agentsOf(a)).status).toBe(200)
    const held = get(`asks/ask-1?v=${PEER_V}&wait=1`, a)
    expect((await held).status).toBe(200)
    // One request each: a bad token is still a plain 401 on the same IP, not a lock.
    expect((await agentsOf('X'.repeat(43))).status).toBe(401)
  })
})

describe('side', () => {
  it('starts, polls and stops a side ask like an ask', async () => {
    const token = await pair()
    const r = await post('side', token, sideBody())
    expect([r.status, ((await r.json()) as PeerPoll).state]).toEqual([202, 'working'])
    const pending = get(`side/side-1?v=${PEER_V}&wait=5`, token)
    setTimeout(() => sides[0]!.finish({ state: 'done', reply: 'short answer' }), 30)
    expect(await (await pending).json()).toMatchObject({ state: 'done', reply: 'short answer' })
    expect((await del(`side/side-1?v=${PEER_V}`, token)).status).toBe(204)
  })

  it("answers 400 for an ask body sent to side, and 200 restarted for another peer's side id", async () => {
    const tokenA = await pair(SID_A, 'laptop')
    const tokenB = await pair(SID_B, 'phone')
    expect((await post('side', tokenA, askBody())).status).toBe(400)
    await post('side', tokenA, sideBody())
    const r = await get(`side/side-1?v=${PEER_V}&wait=0`, tokenB)
    expect(await r.json()).toMatchObject({ state: 'failed', refusal: 'restarted' })
  })
})

describe('audit', () => {
  it('records each ask and side ask that runs with the peer id and label, never the text', async () => {
    const token = await pair(SID_A, 'laptop')
    await post('asks', token, askBody())
    await post('side', token, sideBody())
    expect(audited).toEqual([
      { peerId: SID_A, label: 'laptop', kind: 'ask', agent: 'bob' },
      { peerId: SID_A, label: 'laptop', kind: 'side', agent: 'bob' }
    ])
    expect(JSON.stringify(audited)).not.toContain('secret message')
  })

  it('writes one row for a retried POST', async () => {
    const token = await pair()
    await post('asks', token, askBody())
    await post('asks', token, askBody())
    await post('side', token, sideBody())
    await post('side', token, sideBody())
    expect(audited.map((a) => a.kind)).toEqual(['ask', 'side'])
  })

  it('writes no row for an ask the owner refuses, nor for a bad or unauthorized call', async () => {
    const token = await pair()
    const r = await post('asks', token, askBody('x1', { agent: 'carol' }))
    expect(r.status).toBe(202)
    const s = await post('side', token, { ...sideBody('x2'), agent: 'carol' })
    expect(s.status).toBe(202)
    expect(await (await get(`asks/x1?v=${PEER_V}&wait=5`, token)).json()).toMatchObject({ state: 'failed', refusal: 'notExposed' })
    await post('asks', token, { ...askBody(), extra: 1 })
    await post('asks', null, askBody())
    expect(audited).toEqual([])
  })
})

describe('live ask cap per peer', () => {
  it('answers 429 past the cap for that peer only, and never refuses a retry of a live ask', async () => {
    const tokenA = await pair(SID_A, 'laptop')
    const tokenB = await pair(SID_B, 'phone')
    for (let i = 0; i < PEER_LIVE_MAX - 1; i++) expect((await post('asks', tokenA, askBody(`a${i}`))).status).toBe(202)
    // Side asks count with asks.
    expect((await post('side', tokenA, sideBody('s0'))).status).toBe(202)
    const over = await post('asks', tokenA, askBody('over'))
    expect([over.status, await over.text()]).toEqual([429, '{"error":"Too many"}'])
    const overSide = await post('side', tokenA, sideBody('over-side'))
    expect(overSide.status).toBe(429)
    expect((await post('asks', tokenA, askBody('a0'))).status).toBe(202)
    expect((await post('asks', tokenB, askBody('b0'))).status).toBe(202)
    expect(runs).toHaveLength(PEER_LIVE_MAX - 1 + 1)
  })

  it('counts a finished ask until it is forgotten, and frees the room when the peer is cleared', async () => {
    const token = await pair()
    for (let i = 0; i < PEER_LIVE_MAX; i++) await post('asks', token, askBody(`a${i}`))
    runs[0]!.finish({ state: 'done', reply: 'x' })
    expect((await post('asks', token, askBody('over'))).status).toBe(429)
    registry.stopPeer(SID_A)
    expect((await post('asks', token, askBody('over'))).status).toBe(202)
  })
})

describe('paths and headers', () => {
  const raw = (path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: rig.port, path, headers }, (res) => {
        let body = ''
        res.on('data', (c: Buffer) => (body += c.toString()))
        res.on('end', () => resolve({ status: res.statusCode!, body }))
      })
      req.on('error', reject)
      req.end()
    })

  it('keeps dot segments, a lookalike prefix and an encoded route name off the peer routes', async () => {
    await rig.close()
    await start({ gateAllow: false })
    const token = await pair()
    const h = auth(token)
    // Under the peer prefix, so the peer handler answers (a 404 of its own), not the gate (a 401).
    expect(await raw('/api/peer/../chats', h)).toEqual({ status: 404, body: '{"error":"Not found"}' })
    expect(await raw('/api/peer/%70air', h)).toEqual({ status: 404, body: '{"error":"Not found"}' })
    expect(await raw('/api/peer/agents/..', h)).toEqual({ status: 404, body: '{"error":"Not found"}' })
    // Not under the prefix: the normal gate, which refuses here.
    expect(await raw('/api/peerx', h)).toEqual({ status: 401, body: '{"error":"Unauthorized"}' })
    expect(await raw('/api/peer', h)).toEqual({ status: 401, body: '{"error":"Unauthorized"}' })
  })

  it('buckets a caller by the rightmost X-Forwarded-For entry: a spoofed leftmost one mints no new bucket', async () => {
    const token = await pair()
    const xff = (left: string, right: string) => ({ ...auth('y'.repeat(43)), 'X-Forwarded-For': `${left}, ${right}` })
    for (let i = 0; i < 12; i++) await raw(`/api/peer/agents?v=${PEER_V}`, xff(`10.0.0.${i}`, '203.0.113.7'))
    const sameProxyHop = await raw(`/api/peer/agents?v=${PEER_V}`, { ...auth(token), 'X-Forwarded-For': '10.9.9.9, 203.0.113.7' })
    expect([sameProxyHop.status, sameProxyHop.body]).toEqual([429, '{"error":"Too many"}'])
    const otherClient = await raw(`/api/peer/agents?v=${PEER_V}`, { ...auth(token), 'X-Forwarded-For': '10.9.9.9, 203.0.113.8' })
    expect(otherClient.status).toBe(200)
  })

  it('refuses an Upgrade request to a peer route', async () => {
    const token = await pair()
    const outcome = await new Promise<string>((resolve) => {
      const req = httpRequest({
        host: '127.0.0.1',
        port: rig.port,
        path: '/api/peer/agents?v=1',
        headers: {
          ...auth(token),
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ=='
        }
      })
      req.on('upgrade', (_res, socket) => {
        socket.destroy()
        resolve('upgraded')
      })
      req.on('response', () => resolve('answered'))
      req.on('error', () => resolve('refused'))
      req.end()
    })
    expect(outcome).toBe('refused')
  })

  it('lists Zumi Bot under any capitalisation as never exposed', async () => {
    const token = await pair(SID_A, 'laptop', { agents: ['Zumi-Bot', 'bob'] })
    const r = await get(`agents?v=${PEER_V}`, token)
    const names = ((await r.json()) as { agents: { name: string }[] }).agents.map((a) => a.name)
    expect(names).toEqual(['bob'])
  })
})

describe('local mode', () => {
  it('answers 404 with no detail on every route, token or not', async () => {
    await rig.close()
    await start({ mode: 'local' })
    const token = await pair()
    for (const make of [
      () => get(`agents?v=${PEER_V}`, token),
      () => get(`agents?v=${PEER_V}`, null),
      () => post('pair', null, { v: PEER_V }),
      () => post('asks', token, askBody()),
      () => get(`asks/ask-1?v=${PEER_V}`, token),
      () => del('asks/ask-1', token),
      () => post('side', token, sideBody()),
      () => get(`side/side-1?v=${PEER_V}`, token),
      () => del('side/side-1', token),
      () => get('whatever', null)
    ]) {
      const r = await make()
      expect([r.status, await r.text()]).toEqual([404, '{"error":"Not found"}'])
    }
    expect(runs).toHaveLength(0)
  })
})
