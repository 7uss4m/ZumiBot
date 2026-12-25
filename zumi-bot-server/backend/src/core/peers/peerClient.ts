import { createReadStream } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import {
  PEER_CAPS,
  PEER_V,
  checkPeerAgentsAnswer,
  checkPeerPairAnswer,
  checkPeerPoll,
  isPeerLabel,
  parsePairCode,
  type PeerAgent,
  type PeerAskBody,
  type PeerPoll,
  type PeerSideBody
} from '@zumibot/shared/peers'
import { TELEPORT_V } from '@zumibot/shared/teleport'
import type { AddressLookup } from '../addressGuard'
import { pinnedLookup, resolvePeerTarget } from '../agui/aguiEndpoint'
import { peerTestHttp } from '../../devEnv'
import type { PeerFinal } from './peerAsks'
import { PeerStoreError, type PeerStore } from './peerStore'

// The asker side of peer asks (docs/architecture/peer-asks.md): pair with an owner, list its agents, send an ask and
// long-poll it to the end. Every call goes to the exact origin of the pairing, through the pinned address, with no redirect.
// Nothing here logs, and no error text holds a token, a code secret or a path.

const REQUEST_MS = 30_000
const DELETE_MS = 5_000
const BODY_MAX = 256 * 1024
const BACKOFF_START_MS = 1_000
// Node's default gives each address 250 ms to connect: a far server or a slow line needs more, or every address is dropped.
export const CONNECT_ATTEMPT_MS = 2_000
// No connection on any address by then: the call fails, whatever its own timeout.
const CONNECT_MS = 8_000

export type PeerCallEnd = { gone: true } | { version: true } | { revoked: true }

export interface PeerClientDeps {
  store: Pick<PeerStore, 'addOutbound' | 'outbound' | 'tokenOf' | 'updateOutbound'>
  ownServerId(): Promise<string>
  /** What this server calls itself when it pairs; the owner makes its label for us from it. */
  ownLabel(): Promise<string>
  now?: () => number
  /** Wakes early when the signal aborts. Injected so tests use fake time. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** Injected so tests never hit real DNS. */
  lookup?: AddressLookup
  /** Aborts when the server shuts down: a list refresh then makes no request and writes nothing. */
  shutdown?: AbortSignal
}

/** `unsent`: it failed before the connection was up, so the other server never saw it and it is safe to send again. */
export type Failure = { why: 'blocked' | 'net'; code?: string | null; unsent?: true }
export type Raw = { ok: true; status: number; body: string; bytes: Buffer; type: string } | ({ ok: false } & Failure)

const CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH'
])

// A redirect or a bad certificate does not heal by waiting, so the call ends at once instead of retrying for ten minutes.
export const isFatal = (f: Failure): boolean => f.why === 'blocked' || f.code === 'REDIRECT' || (!!f.code && CERT_CODES.has(f.code))

/** The sentence for a call that never got an answer. It names the host, never the path. */
export function peerErrorText(f: Failure, host: string): string {
  return f.why === 'net' && f.code && CERT_CODES.has(f.code) ? `${host}'s certificate is not trusted.` : `Could not reach ${host}.`
}

const sleepDefault = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const t = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })

export interface RequestOpts {
  url: URL
  method: 'GET' | 'POST' | 'DELETE' | 'PUT'
  token: string | null
  /** JSON text, or raw bytes sent as `contentType` (a card file to the hub). */
  body?: string | Buffer
  contentType?: string
  /** Extra headers (a file's name); never a token. */
  headers?: Record<string, string>
  /** The largest answer read (default 256 KB): the hub's board is bigger. */
  maxBytes?: number
  upload?: { file: string; offset: number; length: number }
  download?: { file: string; maxBytes: number }
  timeoutMs: number
  signal?: AbortSignal
  lookup?: AddressLookup
}

// One request to the pinned address. A redirect, an oversized answer, a timeout and any socket error are failures.
export async function peerRequest(o: RequestOpts): Promise<Raw> {
  if (
    o.upload &&
    (!Number.isSafeInteger(o.upload.offset) ||
      o.upload.offset < 0 ||
      !Number.isSafeInteger(o.upload.length) ||
      o.upload.length < 0 ||
      o.upload.length > 8 * 1024 * 1024)
  )
    return { ok: false, why: 'net', code: 'TOOBIG' }
  if (o.download && (!Number.isSafeInteger(o.download.maxBytes) || o.download.maxBytes < 0 || o.download.maxBytes > 8 * 1024 * 1024))
    return { ok: false, why: 'net', code: 'TOOBIG' }
  const allowLoopback = peerTestHttp()
  const target = await resolvePeerTarget(o.url, allowLoopback, o.lookup)
  if ('error' in target)
    return target.error === 'blocked' ? { ok: false, why: 'blocked' } : { ok: false, why: 'net', code: 'ENOTFOUND', unsent: true }
  if (o.signal?.aborted) return { ok: false, why: 'net', code: 'ABORT' }
  const tls = o.url.protocol === 'https:'
  return new Promise<Raw>((resolve) => {
    let settled = false
    let connected = false
    let req: http.ClientRequest | undefined
    const settle = (r: Raw) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(connectTimer)
      o.signal?.removeEventListener('abort', onAbort)
      if (!r.ok) req?.destroy()
      resolve(r)
    }
    const fail = (code: string) => settle({ ok: false, why: 'net', code, ...(connected ? {} : { unsent: true as const }) })
    let timer = setTimeout(() => fail('ETIMEDOUT'), o.timeoutMs)
    const connectTimer = setTimeout(() => {
      if (!connected) fail('ETIMEDOUT')
    }, CONNECT_MS)
    const streamed = o.upload !== undefined || o.download !== undefined
    // A big piece may take long; an ordinary call keeps its limit for the whole request.
    const touch = () => {
      if (!streamed) return
      clearTimeout(timer)
      timer = setTimeout(() => fail('ETIMEDOUT'), o.timeoutMs)
      timer.unref()
    }
    timer.unref()
    const onAbort = () => fail('ABORT')
    o.signal?.addEventListener('abort', onAbort, { once: true })
    const data = o.body === undefined ? null : typeof o.body === 'string' ? Buffer.from(o.body) : o.body
    const headers: Record<string, string> = { ...o.headers, Accept: 'application/json', Connection: 'close' }
    if (o.token !== null) headers['Authorization'] = `Bearer ${o.token}`
    if (data) {
      headers['Content-Type'] = o.contentType ?? 'application/json'
      headers['Content-Length'] = String(data.length)
    }
    if (o.upload) {
      headers['Content-Type'] = 'application/octet-stream'
      headers['Content-Length'] = String(o.upload.length)
    }
    try {
      req = (tls ? https : http).request({
        method: o.method,
        hostname: target.host,
        port: target.port,
        path: o.url.pathname + o.url.search,
        headers,
        // The connection goes to the checked addresses only, while SNI and Host keep the name.
        lookup: pinnedLookup(target.addresses),
        // Spread: it reaches net.connect, but the request types don't list it.
        ...{ autoSelectFamilyAttemptTimeout: CONNECT_ATTEMPT_MS },
        agent: false,
        // Asked for, not left to the default: NODE_TLS_REJECT_UNAUTHORIZED=0 in the env would turn the default off.
        ...(tls ? { rejectUnauthorized: true } : {}),
        ...(tls && isIP(target.host) === 0 ? { servername: target.host } : {})
      })
    } catch {
      return fail('EREQUEST')
    }
    req.on('socket', (s) => {
      s.once(tls ? 'secureConnect' : 'connect', () => {
        connected = true
      })
    })
    req.on('error', (e) => fail((e as NodeJS.ErrnoException).code ?? 'ERROR'))
    req.on('response', (m) => {
      const status = m.statusCode ?? 0
      // Never followed: a redirect would take the token to a host the user did not pair.
      if (status >= 300 && status < 400) return fail('REDIRECT')
      touch()
      if (o.download && status >= 200 && status < 300) {
        const dest = o.download
        const tmp = dest.file + '.' + randomUUID() + '.tmp'
        void (async () => {
          const f = await open(tmp, 'wx', 0o600)
          try {
            let bytes = 0
            for await (const chunk of m) {
              touch()
              bytes += chunk.length
              if (bytes > dest.maxBytes) throw new Error('cap')
              await f.writeFile(chunk)
            }
            if (settled) throw new Error('ended')
            await f.close()
            await rename(tmp, dest.file)
            settle({ ok: true, status, body: '', bytes: Buffer.alloc(0), type: '' })
          } finally {
            await f.close().catch(() => {})
            await rm(tmp, { force: true })
          }
        })().catch(() => fail('ECUT'))
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      m.on('data', (c: Buffer) => {
        touch()
        bytes += c.length
        if (bytes > (o.maxBytes ?? BODY_MAX)) return fail('TOOBIG')
        chunks.push(c)
      })
      m.on('end', () => {
        const all = Buffer.concat(chunks)
        settle({ ok: true, status, body: all.toString('utf8'), bytes: all, type: String(m.headers['content-type'] ?? '') })
      })
      m.on('error', () => fail('ECUT'))
      m.on('close', () => fail('ECUT'))
    })
    req.setTimeout(o.timeoutMs, () => fail('ETIMEDOUT'))
    if (o.upload && o.upload.length) {
      const src = createReadStream(o.upload.file, { start: o.upload.offset, end: o.upload.offset + o.upload.length - 1 })
      req.on('close', () => src.destroy())
      src.on('data', touch)
      src.on('error', () => fail('EREAD'))
      src.pipe(req)
    } else req.end(data ?? undefined)
  })
}

// Checks and a claim read the repository first, which takes a while in a big one.
const TELEPORT_MS = 120_000

const parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

const FINAL_STATES = new Set(['done', 'stopped', 'failed', 'limited', 'busy'])

function finalOf(p: PeerPoll): PeerFinal | null {
  if (!FINAL_STATES.has(p.state)) return null
  if (p.refusal && p.state === 'failed') return { refusal: p.refusal }
  if (p.state === 'done') return { state: 'done', reply: p.reply ?? '' }
  if (p.state === 'limited') return { state: 'limited', resetsAt: p.resetsAt ?? null }
  return { state: p.state as 'stopped' | 'failed' | 'busy' }
}

const PAIR_TEXT = {
  invalid: 'That is not a valid pair code.',
  used: 'The pair code was already used or has expired.',
  version: 'That server runs another ZumiBot version. Update both and try again.',
  tooMany: 'Too many attempts. Try again later.',
  notPeer: 'That server did not answer like a ZumiBot peer.',
  peers: 'Too many peers. Remove one first.',
  labelTaken: 'That label is already taken. Pick another.',
  labelBad: 'A label may hold a-z, 0-9 and dashes, up to 24 characters.'
} as const

/** The asker's calls to an owner. Peers are read from the store on each call, so a rename or a removal takes effect at once. */
export class PeerClient {
  private readonly now: () => number
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>

  constructor(private readonly deps: PeerClientDeps) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? sleepDefault
  }

  /** Under the dev hook a loopback `http:` origin passes too; anything else is `parsePairCode`'s rule. */
  private parseCode(code: string): { origin: string; secret: string } | null {
    const p = parsePairCode(code)
    if (p || !peerTestHttp() || !code.startsWith('http://')) return p
    const q = parsePairCode(`https://${code.slice('http://'.length)}`)
    return q ? { origin: `http://${q.origin.slice('https://'.length)}`, secret: q.secret } : null
  }

  async pair(code: string, label: string, mine: boolean): Promise<{ ok: true } | { error: string }> {
    const parsed = this.parseCode(code)
    if (!parsed) return { error: PAIR_TEXT.invalid }
    if (!isPeerLabel(label)) return { error: PAIR_TEXT.labelBad }
    const url = new URL('/api/peer/pair', parsed.origin)
    const ownLabel =
      (await this.deps.ownLabel().catch(() => 'zumibot'))
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 60) || 'zumibot'
    const body = JSON.stringify({ v: PEER_V, code: parsed.secret, serverId: await this.deps.ownServerId(), label: ownLabel })
    const r = await peerRequest({ url, method: 'POST', token: null, body, timeoutMs: REQUEST_MS, lookup: this.deps.lookup })
    if (!r.ok) return { error: peerErrorText(r, url.host) }
    if (r.status === 401) return { error: PAIR_TEXT.used }
    if (r.status === 409) return { error: PAIR_TEXT.version }
    if (r.status === 429) return { error: PAIR_TEXT.tooMany }
    if (r.status === 400) return { error: PAIR_TEXT.invalid }
    const answer = r.status === 200 ? checkPeerPairAnswer(parseJson(r.body)) : null
    if (!answer) return { error: PAIR_TEXT.notPeer }
    if (answer.v !== PEER_V) return { error: PAIR_TEXT.version }
    try {
      await this.deps.store.addOutbound({
        serverId: answer.serverId,
        label,
        url: parsed.origin,
        token: answer.token,
        agents: answer.agents,
        mine
      })
    } catch (e) {
      if (e instanceof PeerStoreError) return { error: e.code === 'peers' ? PAIR_TEXT.peers : PAIR_TEXT.labelTaken }
      throw e
    }
    return { ok: true }
  }

  /**
   * The peer's current list, saved with its time; null when it did not answer (the state says why). An aborted signal
   * (the server is shutting down) ends it with no request and, whatever came back, no write to the store.
   */
  async agents(peerId: string, own?: AbortSignal): Promise<PeerAgent[] | null> {
    const parts = [own, this.deps.shutdown].filter((x): x is AbortSignal => !!x)
    const signal = parts.length > 1 ? AbortSignal.any(parts) : parts[0]
    if (signal?.aborted) return null
    const peer = await this.peerOf(peerId)
    if (!peer || signal?.aborted) return null
    const url = new URL(`/api/peer/agents?v=${PEER_V}`, peer.url)
    const r = await peerRequest({ url, method: 'GET', token: peer.token, timeoutMs: REQUEST_MS, signal, lookup: this.deps.lookup })
    if (signal?.aborted) return null
    if (!r.ok || r.status >= 500 || r.status === 429) {
      await this.deps.store.updateOutbound(peerId, { state: 'unreachable' })
      return null
    }
    if (r.status === 401) return this.mark(peerId, 'revoked')
    if (r.status === 409) return this.mark(peerId, 'version')
    const answer = r.status === 200 ? checkPeerAgentsAnswer(parseJson(r.body)) : null
    if (!answer) {
      await this.deps.store.updateOutbound(peerId, { state: 'unreachable' })
      return null
    }
    if (answer.v !== PEER_V) return this.mark(peerId, 'version')
    await this.deps.store.updateOutbound(peerId, { agents: answer.agents, agentsAt: this.now(), state: 'ok' })
    return answer.agents
  }

  ask(
    peerId: string,
    body: Omit<PeerAskBody, 'v' | 'askId'>,
    signal: AbortSignal,
    onPoll: (p: PeerPoll) => void
  ): Promise<PeerFinal | PeerCallEnd> {
    // The owner's start is idempotent on this id, so the first POST may be retried.
    const askId = randomUUID()
    return this.run(peerId, 'asks', askId, { v: PEER_V, askId, ...body }, signal, onPoll)
  }

  side(peerId: string, body: Omit<PeerSideBody, 'v' | 'sideId'>, signal: AbortSignal): Promise<PeerFinal | PeerCallEnd> {
    const sideId = randomUUID()
    return this.run(peerId, 'side', sideId, { v: PEER_V, sideId, ...body }, signal, () => {})
  }

  private async peerOf(id: string): Promise<{ url: string; token: string; state: string } | null> {
    const peer = (await this.deps.store.outbound()).find((p) => p.id === id)
    const token = peer ? await this.deps.store.tokenOf(id) : null
    return peer && token ? { url: peer.url, token, state: peer.state } : null
  }

  private async mark(peerId: string, state: 'revoked' | 'version'): Promise<null> {
    await this.deps.store.updateOutbound(peerId, { state })
    return null
  }

  // The same loop for both kinds: POST (retried with the same id), then GET ?wait until a final state.
  private async run(
    peerId: string,
    kind: 'asks' | 'side',
    id: string,
    startBody: object,
    signal: AbortSignal,
    onPoll: (p: PeerPoll) => void
  ): Promise<PeerFinal | PeerCallEnd> {
    const first = await this.peerOf(peerId)
    if (!first) return { gone: true }
    let peer: NonNullable<typeof first> = first
    let state = peer.state
    const call = (method: 'GET' | 'POST', wait: boolean): Promise<Raw> => {
      const path =
        method === 'POST' ? `/api/peer/${kind}` : `/api/peer/${kind}/${encodeURIComponent(id)}?wait=${PEER_CAPS.waitS}&v=${PEER_V}`
      return peerRequest({
        url: new URL(path, peer.url),
        method,
        token: peer.token,
        ...(method === 'POST' ? { body: JSON.stringify(startBody) } : {}),
        // The server holds a long-poll for `wait`, so the client waits a little longer.
        timeoutMs: wait ? (PEER_CAPS.waitS + 10) * 1000 : REQUEST_MS,
        signal,
        lookup: this.deps.lookup
      })
    }
    // Best effort: the owner stops the run, but an unreachable owner must not hold the caller.
    const stopped = async (): Promise<PeerFinal> => {
      await peerRequest({
        url: new URL(`/api/peer/${kind}/${encodeURIComponent(id)}?v=${PEER_V}`, peer.url),
        method: 'DELETE',
        token: peer.token,
        timeoutMs: DELETE_MS,
        lookup: this.deps.lookup
      }).catch(() => undefined)
      return { state: 'stopped' }
    }

    let lastOk = this.now()
    let delay = BACKOFF_START_MS
    let started = false
    let bootId: string | null = null
    for (;;) {
      if (signal.aborted) return stopped()
      // Read every round, so a removal or a new token applies to the next poll, not only after a failure.
      const fresh = await this.peerOf(peerId)
      if (!fresh) return { revoked: true }
      peer = fresh
      const sentAt = this.now()
      const r = await call(started ? 'GET' : 'POST', started)
      if (signal.aborted) return stopped()

      let p: PeerPoll | null = null
      if (r.ok && (r.status === 200 || r.status === 202)) p = checkPeerPoll(parseJson(r.body))
      if (!r.ok && isFatal(r)) {
        await this.deps.store.updateOutbound(peerId, { state: 'unreachable' })
        return { gone: true }
      }
      if (r.ok && r.status === 401) {
        await this.deps.store.updateOutbound(peerId, { state: 'revoked' })
        return { revoked: true }
      }
      if (r.ok && (r.status === 409 || (p && p.v !== PEER_V))) {
        await this.deps.store.updateOutbound(peerId, { state: 'version' })
        return { version: true }
      }
      // A rejected request the asker can do nothing about; the owner's wording is never passed on.
      if (r.ok && r.status >= 400 && r.status < 500 && r.status !== 429) return { refusal: 'broken' }

      if (!p) {
        // No answer (network, timeout, 5xx, 429 or one that is not a poll): the clock runs from the last good one.
        if (this.now() - lastOk > PEER_CAPS.giveUpMs) return { gone: true }
        await this.sleep(delay, signal)
        delay = Math.min(delay * 2, PEER_CAPS.retryMaxMs)
        continue
      }

      lastOk = this.now()
      delay = BACKOFF_START_MS
      const wasPoll = started
      started = true
      if (state !== 'ok') {
        state = 'ok'
        await this.deps.store.updateOutbound(peerId, { state: 'ok' })
      }
      bootId ??= p.bootId
      // A new boot id means the owner restarted and forgot the ask.
      if (p.bootId !== bootId || (p.state === 'failed' && p.refusal === 'restarted')) return { refusal: 'restarted' }
      try {
        onPoll(p)
      } catch {
        // A faulty listener never ends the ask.
      }
      const done = finalOf(p)
      if (done) return done
      // An owner that ignores `wait` would make this a hot loop: a long-poll is never answered faster than once a second.
      if (wasPoll && this.now() - sentAt < BACKOFF_START_MS) await this.sleep(BACKOFF_START_MS - (this.now() - sentAt), signal)
    }
  }

  /**
   * One call to a paired server's teleport routes (teleport.md). 'gone': not paired any more. null: no answer, so whether
   * the call had an effect is unknown.
   */
  async teleport(
    peerId: string,
    o: Pick<RequestOpts, 'method' | 'upload' | 'download' | 'signal'> & { route: string; query?: Record<string, string>; body?: object }
  ): Promise<{ status: number; json: unknown } | 'gone' | null> {
    const peer = await this.peerOf(peerId)
    if (!peer) return 'gone'
    const url = new URL(`/api/peer/teleport/${o.route}`, peer.url)
    url.searchParams.set('v', String(TELEPORT_V))
    for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v)
    const parts = [o.signal, this.deps.shutdown].filter((x): x is AbortSignal => !!x)
    const r = await peerRequest({
      url,
      method: o.method,
      token: peer.token,
      ...(o.body ? { body: JSON.stringify(o.body) } : {}),
      ...(o.upload ? { upload: o.upload } : {}),
      ...(o.download ? { download: o.download } : {}),
      timeoutMs: TELEPORT_MS,
      signal: parts.length > 1 ? AbortSignal.any(parts) : parts[0],
      lookup: this.deps.lookup
    })
    return r.ok ? { status: r.status, json: parseJson(r.body) } : null
  }
}
