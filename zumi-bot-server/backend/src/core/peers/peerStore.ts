import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { HUB_MODULES_DEFAULT, HUB_MODULE_KEYS, type HubModules, type HubSetting } from '@zumibot/shared/hub'
import { PEER_CAPS, isPeerLabel, normalizePeerLabel, type PeerAgent, type PeersView } from '@zumibot/shared/peers'
import { writeFileAtomic } from '../fsutil'

/** The part of VaultStore this needs: sealing under the vault key, without ever handing the key out. */
export interface Sealer {
  sealExtra(id: string, updatedAt: number, body: unknown): Promise<string>
  openExtra(id: string, updatedAt: number, sealed: string): unknown
}

export type OutboundState = 'ok' | 'unreachable' | 'revoked' | 'version'

/** A server that may ask this one. The token hash never leaves the store. */
export interface InboundPeer {
  id: string
  label: string
  mine: boolean
  teleport: boolean
  agents: string[]
  auto: boolean
  sendWithoutOk: boolean
  dailyCap: number
  addedAt: number
  lastUsedAt: number | null
  asks: { day: string; count: number } | null
}
/** A server this one may ask. Its token is read through `tokenOf`. */
export interface OutboundPeer {
  id: string
  label: string
  url: string
  mine: boolean
  teleport: boolean
  agents: PeerAgent[]
  agentsAt: number | null
  state: OutboundState
  addedAt: number
}

/** `code`: which limit or rule said no. The message is fixed; it never holds a token. */
export class PeerStoreError extends Error {
  constructor(readonly code: 'invites' | 'peers' | 'label' | 'permission') {
    super(`peer store: ${code}`)
  }
}

interface InboundRec extends InboundPeer {
  tokenHash: string
}
interface OutboundRec extends OutboundPeer {
  updatedAt: number
  sealed: string
}
interface InviteRec {
  codeHash: string
  agents: string[]
  auto: boolean
  mine: boolean
  expiresAt: number
}
interface PeersFile {
  v: 1
  serverId: string
  inbound: InboundRec[]
  outbound: OutboundRec[]
  invites: InviteRec[]
  /** The outbound peer this server uses as its hub; absent = none. */
  hub?: HubSetting
}

export interface PeerStoreDeps {
  file: string
  vault: Sealer
  now?: () => number
  random?: (n: number) => Buffer
  /** Only a server with a public address can be an owner; the wiring knows. */
  ownerAllowed?: boolean
}

const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest()
// timingSafeEqual throws on different lengths, so a bad stored hash must read as no match, not as an error.
const sameHash = (storedHex: string, want: Buffer): boolean => {
  const b = Buffer.from(storedHex, 'hex')
  return b.length === want.length && timingSafeEqual(b, want)
}
const sealId = (id: string) => `peer-token:${id}`
// A use only writes the file when the stored time is this old, so a busy peer does not rewrite it per call.
const USED_WRITE_MS = 60_000

export { normalizePeerLabel }

function uniqueLabel(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const c = base.slice(0, PEER_CAPS.labelMax - suffix.length).replace(/-+$/, '') + suffix
    if (!taken.has(c)) return c
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const HASH_RE = /^[0-9a-f]{64}$/
const STATES: readonly OutboundState[] = ['ok', 'unreachable', 'revoked', 'version']

function readInbound(x: unknown): InboundRec | null {
  if (!isRec(x) || typeof x.id !== 'string' || typeof x.label !== 'string' || typeof x.tokenHash !== 'string' || !HASH_RE.test(x.tokenHash))
    return null
  const mine = x.mine === true
  const a = isRec(x.asks) && typeof x.asks.day === 'string' ? { day: x.asks.day, count: num(x.asks.count, 0) } : null
  return {
    id: x.id,
    label: x.label,
    tokenHash: x.tokenHash,
    mine,
    teleport: mine && x.teleport === true,
    agents: strings(x.agents),
    auto: x.auto === true,
    sendWithoutOk: typeof x.sendWithoutOk === 'boolean' ? x.sendWithoutOk : mine,
    dailyCap: num(x.dailyCap, PEER_CAPS.dailyAsks),
    addedAt: num(x.addedAt, 0),
    lastUsedAt: typeof x.lastUsedAt === 'number' ? x.lastUsedAt : null,
    asks: a
  }
}
function readOutbound(x: unknown): OutboundRec | null {
  if (!isRec(x) || typeof x.id !== 'string' || typeof x.label !== 'string' || typeof x.url !== 'string') return null
  if (typeof x.sealed !== 'string' || typeof x.updatedAt !== 'number') return null
  return {
    id: x.id,
    label: x.label,
    url: x.url,
    mine: x.mine === true,
    teleport: x.mine === true && x.teleport === true,
    agents: Array.isArray(x.agents) ? (x.agents as PeerAgent[]) : [],
    agentsAt: typeof x.agentsAt === 'number' ? x.agentsAt : null,
    state: STATES.includes(x.state as OutboundState) ? (x.state as OutboundState) : 'ok',
    addedAt: num(x.addedAt, 0),
    updatedAt: x.updatedAt,
    sealed: x.sealed
  }
}
function readInvite(x: unknown): InviteRec | null {
  if (!isRec(x) || typeof x.codeHash !== 'string' || !HASH_RE.test(x.codeHash) || typeof x.expiresAt !== 'number') return null
  return { codeHash: x.codeHash, agents: strings(x.agents), auto: x.auto === true, mine: x.mine === true, expiresAt: x.expiresAt }
}

const pubInbound = ({ tokenHash: _h, ...p }: InboundRec): InboundPeer => ({ ...p, agents: [...p.agents], asks: p.asks && { ...p.asks } })
const pubOutbound = ({ updatedAt: _u, sealed: _s, ...p }: OutboundRec): OutboundPeer => ({ ...p, agents: p.agents.map((a) => ({ ...a })) })

/** Moves an agent name in every inbound list and pending invite; true when anything changed. */
function swapAgent(f: PeersFile, from: string, to: string): boolean {
  let changed = false
  const swap = (list: string[]): string[] => {
    if (!list.includes(from)) return list
    changed = true
    return [...new Set(list.map((n) => (n === from ? to : n)))]
  }
  for (const p of f.inbound) p.agents = swap(p.agents)
  for (const i of f.invites) i.agents = swap(i.agents)
  return changed
}

/**
 * peers.json (0600): the servers paired with this one, in both directions, plus pending pair invites. Inbound tokens
 * and invite secrets are kept as sha256 only; outbound tokens are sealed under the vault key (`peer-token:<id>`). Per
 * machine, never synced. State lives in memory after the first read (one process owns the data dir) and every change
 * is written through a serial queue. Nothing here logs or throws a token.
 */
export class PeerStore {
  private readonly file: string
  private readonly vault: Sealer
  private readonly now: () => number
  private readonly random: (n: number) => Buffer
  private readonly ownerAllowed: boolean
  private queue: Promise<unknown> = Promise.resolve()
  private data: PeersFile | null = null
  private writing = false
  private renamedMeanwhile: [string, string][] = []
  private tokens = new Map<string, string>()
  private removedFns = new Set<(id: string) => void>()

  constructor(deps: PeerStoreDeps) {
    this.file = deps.file
    this.vault = deps.vault
    this.now = deps.now ?? Date.now
    this.random = deps.random ?? randomBytes
    this.ownerAllowed = deps.ownerAllowed ?? true
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** Resolves when every queued write is done. */
  flush(): Promise<void> {
    return this.queue.then(() => undefined)
  }

  /** Reads the file (and opens the outbound tokens). Called by the wiring at start so `secrets()` is full. */
  load(): Promise<void> {
    return this.run(() => this.ensure().then(() => undefined))
  }

  private async ensure(): Promise<PeersFile> {
    if (this.data) return this.data
    let raw: string | null = null
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (e) {
      // Only a missing file is a new store; any other error (EACCES, EIO) must not lead to overwriting real pairings.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    let f: PeersFile | null = null
    if (raw !== null) {
      try {
        const j = JSON.parse(raw) as unknown
        if (isRec(j) && j.v === 1 && typeof j.serverId === 'string') {
          f = {
            v: 1,
            serverId: j.serverId,
            inbound: (Array.isArray(j.inbound) ? j.inbound : []).map(readInbound).filter((e): e is InboundRec => !!e),
            outbound: (Array.isArray(j.outbound) ? j.outbound : []).map(readOutbound).filter((e): e is OutboundRec => !!e),
            invites: (Array.isArray(j.invites) ? j.invites : []).map(readInvite).filter((e): e is InviteRec => !!e)
          }
          const hub = readHub(j.hub)
          // A hub that names no pairing (removed by hand) is no hub.
          if (hub && f.outbound.some((o) => o.id === hub.peerId)) f.hub = hub
        }
      } catch {
        /* unreadable: moved aside below */
      }
      // Never overwrite a file this version cannot read: keep it for the user.
      if (!f) await fs.rename(this.file, `${this.file}.bad`).catch(() => undefined)
    }
    const fresh = !f
    f ??= { v: 1, serverId: this.random(8).toString('hex'), inbound: [], outbound: [], invites: [] }
    // A token that does not open (the vault key is missing or another) stays sealed in the file and reads as null.
    for (const o of f.outbound) {
      const body = this.vault.openExtra(sealId(o.id), o.updatedAt, o.sealed) as { token?: unknown } | null
      if (body && typeof body.token === 'string' && body.token !== '') this.tokens.set(o.id, body.token)
    }
    // Kept only once the first write worked, so a failed write leaves no store that disk does not have.
    if (fresh) await this.write(f)
    this.data = f
    return f
  }

  private write(f: PeersFile): Promise<void> {
    return writeFileAtomic(this.file, JSON.stringify(f, null, 2), 0o600)
  }

  private pruneInvites(f: PeersFile): void {
    const t = this.now()
    f.invites = f.invites.filter((i) => i.expiresAt > t)
  }

  /**
   * Change a copy, write it, and only then make it the state: when the write fails, memory still equals the disk (a
   * revoked peer is not revoked in memory only). `fn` returns `save: false` for "nothing changed". A `renameAgent`
   * that lands during the write is replayed on the copy, so the synchronous move is never lost.
   */
  private async edit<T>(fn: (d: PeersFile) => { out: T; save?: boolean }): Promise<T> {
    const cur = await this.ensure()
    const draft = structuredClone(cur)
    const r = fn(draft)
    if (r.save === false) return r.out
    this.writing = true
    this.renamedMeanwhile = []
    try {
      await this.write(draft)
      // `renameAgent` swapped the old data, which may not hold a name this draft added, so it queued no write.
      let moved = false
      for (const [a, b] of this.renamedMeanwhile) moved = swapAgent(draft, a, b) || moved
      this.data = draft
      if (moved) void this.run(() => this.write(this.data!)).catch(() => undefined)
    } finally {
      this.writing = false
    }
    return r.out
  }

  /** Every outbound token, for the vault's scrub set. */
  secrets(): string[] {
    return [...this.tokens.values()]
  }

  /** Agent names exposed to any inbound peer or pending invite (in memory; empty before the first load). */
  exposedAgents(): string[] {
    const d = this.data
    return d ? [...new Set([...d.inbound.flatMap((p) => p.agents), ...d.invites.flatMap((i) => i.agents)])] : []
  }

  serverId(): Promise<string> {
    return this.run(async () => (await this.ensure()).serverId)
  }

  /** A pair code for an owner: `<origin>#<secret>`. Only the secret's hash is kept. */
  invite(origin: string, o: { agents: string[]; auto: boolean; mine: boolean }): Promise<{ code: string; expiresAt: number }> {
    return this.run(() =>
      this.edit((f) => {
        this.pruneInvites(f)
        if (f.invites.length >= PEER_CAPS.invites) throw new PeerStoreError('invites')
        const secret = this.random(32).toString('base64url')
        const expiresAt = this.now() + PEER_CAPS.inviteMs
        f.invites.push({ codeHash: sha256(secret).toString('hex'), agents: [...o.agents], auto: o.auto, mine: o.mine, expiresAt })
        return { out: { code: `${origin}#${secret}`, expiresAt } }
      })
    )
  }

  /**
   * Burns the invite and makes the inbound entry plus its token (shown once, stored as a hash). Null for an unknown,
   * used or expired secret, when the peer list is full, and when that serverId is already paired: the serverId comes
   * from the caller, so a stranger with any valid invite could otherwise replace someone's entry. The invite is not
   * burned then; the owner removes the old entry first.
   */
  redeem(secret: string, o: { serverId: string; label: string }): Promise<{ inboundId: string; token: string } | null> {
    return this.run(() =>
      this.edit((f) => {
        this.pruneInvites(f)
        const want = sha256(String(secret))
        // Compare against every invite, so the time does not show which one matched.
        let hit = -1
        f.invites.forEach((i, idx) => {
          if (sameHash(i.codeHash, want)) hit = idx
        })
        if (hit < 0) return { out: null, save: false }
        if (f.inbound.some((p) => p.id === o.serverId) || f.inbound.length >= PEER_CAPS.peers) return { out: null, save: false }
        const [inv] = f.invites.splice(hit, 1)
        const label = uniqueLabel(normalizePeerLabel(o.label), new Set(f.inbound.map((p) => p.label)))
        const token = this.random(32).toString('base64url')
        f.inbound.push({
          id: o.serverId,
          label,
          tokenHash: sha256(token).toString('hex'),
          mine: inv.mine,
          teleport: false,
          agents: inv.agents,
          auto: inv.auto,
          sendWithoutOk: inv.mine,
          dailyCap: PEER_CAPS.dailyAsks,
          addedAt: this.now(),
          lastUsedAt: null,
          asks: null
        })
        return { out: { inboundId: o.serverId, token } }
      })
    )
  }

  /** The inbound peer a bearer token belongs to, or null. Compares the sha256 of every stored one in constant time. */
  inboundByToken(token: string): Promise<InboundPeer | null> {
    return this.run(async () => {
      const f = await this.ensure()
      const want = sha256(String(token))
      let hit: InboundRec | null = null
      for (const p of f.inbound) if (sameHash(p.tokenHash, want)) hit = p
      if (!hit) return null
      const t = this.now()
      if (hit.lastUsedAt !== null && t - hit.lastUsedAt < USED_WRITE_MS) {
        hit.lastUsedAt = t
        return pubInbound(hit)
      }
      const id = hit.id
      try {
        return await this.edit((d) => {
          const p = d.inbound.find((e) => e.id === id)!
          p.lastUsedAt = t
          return { out: pubInbound(p) }
        })
      } catch {
        // Best effort: a full disk must not turn every peer call into an error. Kept in memory so it is not retried per call.
        hit.lastUsedAt = t
        return pubInbound(hit)
      }
    })
  }

  onInboundRemoved(fn: (id: string) => void): () => void {
    this.removedFns.add(fn)
    return () => void this.removedFns.delete(fn)
  }
  private fireRemoved(id: string): void {
    for (const fn of this.removedFns) {
      try {
        fn(id)
      } catch {
        /* a listener must not break the store */
      }
    }
  }

  /** False for an unknown peer. */
  updateInbound(
    id: string,
    patch: Partial<{
      label: string
      mine: boolean
      teleport: boolean
      agents: string[]
      auto: boolean
      sendWithoutOk: boolean
      dailyCap: number
    }>
  ): Promise<boolean> {
    return this.run(() =>
      this.edit((f) => {
        const p = f.inbound.find((e) => e.id === id)
        if (!p) return { out: false, save: false }
        if (patch.label !== undefined) {
          if (!isPeerLabel(patch.label) || f.inbound.some((e) => e.id !== id && e.label === patch.label)) throw new PeerStoreError('label')
          p.label = patch.label
        }
        if (patch.teleport === true && !(patch.mine ?? p.mine)) throw new PeerStoreError('permission')
        if (patch.mine !== undefined) p.mine = patch.mine
        if (patch.teleport !== undefined) p.teleport = patch.teleport
        if (!p.mine) p.teleport = false
        if (patch.agents !== undefined) p.agents = [...patch.agents]
        if (patch.auto !== undefined) p.auto = patch.auto
        if (patch.sendWithoutOk !== undefined) p.sendWithoutOk = patch.sendWithoutOk
        if (patch.dailyCap !== undefined) p.dailyCap = patch.dailyCap
        return { out: true }
      })
    )
  }

  /** Revokes at once: the next call with its token finds nothing. */
  removeInbound(id: string): Promise<boolean> {
    return this.run(async () => {
      const gone = await this.edit((f) => {
        const n = f.inbound.length
        f.inbound = f.inbound.filter((p) => p.id !== id)
        return { out: f.inbound.length !== n, save: f.inbound.length !== n }
      })
      if (gone) this.fireRemoved(id)
      return gone
    })
  }

  /** Counts one ask for the UTC day; false once the day's count has reached the peer's cap (nothing counted then). */
  countAsk(inboundId: string): Promise<boolean> {
    return this.run(() =>
      this.edit((f) => {
        const p = f.inbound.find((e) => e.id === inboundId)
        if (!p) return { out: false, save: false }
        const day = new Date(this.now()).toISOString().slice(0, 10)
        const a = p.asks && p.asks.day === day ? p.asks : { day, count: 0 }
        if (a.count >= p.dailyCap) return { out: false, save: false }
        p.asks = { day, count: a.count + 1 }
        return { out: true }
      })
    )
  }

  /** Adds a server this one may ask; the same serverId again replaces it (a re-pair). */
  addOutbound(o: { serverId: string; label: string; url: string; token: string; agents: PeerAgent[]; mine: boolean }): Promise<void> {
    return this.run(async () => {
      const f = await this.ensure()
      const old = f.outbound.find((p) => p.id === o.serverId)
      if (!isPeerLabel(o.label) || f.outbound.some((p) => p.id !== o.serverId && p.label === o.label)) throw new PeerStoreError('label')
      if (!old && f.outbound.length >= PEER_CAPS.peers) throw new PeerStoreError('peers')
      const updatedAt = Math.max(this.now(), (old?.updatedAt ?? 0) + 1)
      const sealed = await this.vault.sealExtra(sealId(o.serverId), updatedAt, { token: o.token })
      await this.edit((d) => {
        const rec: OutboundRec = {
          id: o.serverId,
          label: o.label,
          url: o.url,
          mine: o.mine,
          teleport: false,
          agents: o.agents.map((a) => ({ ...a })),
          agentsAt: null,
          state: 'ok',
          addedAt: this.now(),
          updatedAt,
          sealed
        }
        d.outbound = [...d.outbound.filter((p) => p.id !== o.serverId), rec]
        return { out: undefined }
      })
      this.tokens.set(o.serverId, o.token)
    })
  }

  /** The servers that may call this one, token hashes left out. */
  inboundList(): Promise<InboundPeer[]> {
    return this.run(async () =>
      (await this.ensure()).inbound.map(({ tokenHash: _t, ...p }) => ({ ...p, agents: [...p.agents], asks: p.asks ? { ...p.asks } : null }))
    )
  }

  outbound(): Promise<OutboundPeer[]> {
    return this.run(async () => (await this.ensure()).outbound.map(pubOutbound))
  }

  /** The token to call a peer with; null for an unknown peer or one sealed under another vault key. */
  tokenOf(id: string): Promise<string | null> {
    return this.run(async () => {
      await this.ensure()
      return this.tokens.get(id) ?? null
    })
  }

  /** False for an unknown peer. */
  updateOutbound(
    id: string,
    patch: Partial<{ label: string; mine: boolean; teleport: boolean; agents: PeerAgent[]; agentsAt: number | null; state: OutboundState }>
  ): Promise<boolean> {
    return this.run(() =>
      this.edit((f) => {
        const p = f.outbound.find((e) => e.id === id)
        if (!p) return { out: false, save: false }
        if (patch.label !== undefined) {
          if (!isPeerLabel(patch.label) || f.outbound.some((e) => e.id !== id && e.label === patch.label)) throw new PeerStoreError('label')
          p.label = patch.label
        }
        if (patch.teleport === true && !(patch.mine ?? p.mine)) throw new PeerStoreError('permission')
        if (patch.mine !== undefined) p.mine = patch.mine
        if (patch.teleport !== undefined) p.teleport = patch.teleport
        if (!p.mine) p.teleport = false
        if (patch.agents !== undefined) p.agents = patch.agents.map((a) => ({ ...a }))
        if (patch.agentsAt !== undefined) p.agentsAt = patch.agentsAt
        if (patch.state !== undefined) p.state = patch.state
        return { out: true }
      })
    )
  }

  removeOutbound(id: string): Promise<boolean> {
    return this.run(async () => {
      const gone = await this.edit((f) => {
        const n = f.outbound.length
        f.outbound = f.outbound.filter((p) => p.id !== id)
        // Its pairing is gone, so it is no hub any more: this server goes back to its own board.
        if (f.hub?.peerId === id) delete f.hub
        return { out: f.outbound.length !== n, save: f.outbound.length !== n }
      })
      if (gone) this.tokens.delete(id)
      return gone
    })
  }

  /**
   * An agent was renamed: the move in memory is synchronous, so the agent-rename pipeline can order it before the next
   * step (like approvals); the write is queued (`flush()` waits for it). Before the first `load()` it is queued whole.
   * Unlike the other changes it is applied before the write: the agent is renamed whatever the disk says, and a failed
   * write is retried by the next change.
   */
  renameAgent(from: string, to: string): void {
    if (this.data) {
      if (this.writing) this.renamedMeanwhile.push([from, to])
      if (swapAgent(this.data, from, to)) void this.run(() => this.write(this.data!)).catch(() => undefined)
      return
    }
    void this.run(async () => {
      const f = await this.ensure()
      if (swapAgent(f, from, to)) await this.write(f)
    }).catch(() => undefined)
  }

  /** An agent was deleted: it leaves every inbound list and pending invite. */
  dropAgent(name: string): Promise<void> {
    return this.run(() =>
      this.edit((f) => {
        let changed = false
        for (const e of [...f.inbound, ...f.invites]) {
          if (!e.agents.includes(name)) continue
          e.agents = e.agents.filter((n) => n !== name)
          changed = true
        }
        return { out: undefined, save: changed }
      })
    )
  }

  /** The hub this server uses, or null. Read from memory after `load()`, so a per-call check costs nothing. */
  hub(): HubSetting | null {
    const h = this.data?.hub
    return h ? { peerId: h.peerId, modules: { ...h.modules } } : null
  }

  /** Sets (or with null clears) the hub. False when the peer is not an outbound one. */
  setHub(h: HubSetting | null): Promise<boolean> {
    return this.run(() =>
      this.edit((f) => {
        if (h === null) {
          if (!f.hub) return { out: true, save: false }
          delete f.hub
          return { out: true }
        }
        if (!f.outbound.some((o) => o.id === h.peerId)) return { out: false, save: false }
        f.hub = { peerId: h.peerId, modules: { ...h.modules } }
        return { out: true }
      })
    )
  }

  view(): Promise<PeersView> {
    return this.run(async () => {
      const f = await this.ensure()
      const t = this.now()
      return {
        serverId: f.serverId,
        ownerAllowed: this.ownerAllowed,
        inbound: f.inbound.map((p) => ({
          id: p.id,
          label: p.label,
          mine: p.mine,
          teleport: p.teleport,
          agents: [...p.agents],
          auto: p.auto,
          sendWithoutOk: p.sendWithoutOk,
          dailyCap: p.dailyCap,
          lastUsedAt: p.lastUsedAt
        })),
        outbound: f.outbound.map((p) => ({
          id: p.id,
          label: p.label,
          url: p.url,
          mine: p.mine,
          teleport: p.teleport,
          agents: p.agents.map((a) => ({ ...a })),
          agentsAt: p.agentsAt,
          state: p.state
        })),
        invites: f.invites.filter((i) => i.expiresAt > t).map((i) => ({ expiresAt: i.expiresAt }))
      }
    })
  }
}

function readHub(v: unknown): HubSetting | null {
  if (!isRec(v) || typeof v.peerId !== 'string' || v.peerId === '') return null
  const m = isRec(v.modules) ? v.modules : {}
  const modules = Object.fromEntries(
    HUB_MODULE_KEYS.map((k) => [k, typeof m[k] === 'boolean' ? m[k] : HUB_MODULES_DEFAULT[k]])
  ) as HubModules
  return { peerId: v.peerId, modules }
}
