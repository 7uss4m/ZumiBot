import { EventEmitter } from 'node:events'
import {
  PEER_CAPS,
  PEER_V,
  type PeerAskBody,
  type PeerPoll,
  type PeerRefusalKey,
  type PeerSideBody,
  type PeerState
} from '@zumibot/shared/peers'
import type { InboundPeer } from './peerStore'

/** How a run ended. `refusal` is a refusal the owner decided on (not exposed, busy, ...); it reaches the asker as `failed`. */
export type PeerFinal =
  | { state: 'done'; reply: string }
  | { state: 'stopped' | 'failed' | 'busy' }
  | { state: 'limited'; resetsAt: number | null }
  | { refusal: PeerRefusalKey }

/** What a running ask reports; `chatId` is the owner's chat, known once the run has one. */
export interface PeerStateReport {
  // Final states come only through the run's result.
  state: 'working' | 'waiting'
  pending: number
  chatId?: string
}

export interface PeerTimers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface PeerAskDeps {
  run(peer: InboundPeer, body: PeerAskBody, signal: AbortSignal, onState: (s: PeerStateReport) => void): Promise<PeerFinal>
  side(peer: InboundPeer, body: PeerSideBody, signal: AbortSignal, onState?: (s: PeerStateReport) => void): Promise<PeerFinal>
  /** Changes with every server start, so an asker can tell the owner restarted and its asks are gone. */
  bootId: string
  /** Injected so tests use fake time; defaults to the globals. */
  timers?: PeerTimers
}

type Kind = 'ask' | 'side'

interface Entry {
  kind: Kind
  peerId: string
  id: string
  ctl: AbortController
  emitter: EventEmitter
  state: PeerState
  pending: number
  chatId: string
  final: PeerPoll | null
  // Counts state changes; `answered` is the last one a poll returned, so the asker never has to send a version.
  version: number
  answered: number
  finalSeen: boolean
  dead: boolean
  idleTimer: unknown
  forgetTimer: unknown
}

/** Asks and side asks one peer may hold at once (running, or finished and not yet forgotten). */
export const PEER_LIVE_MAX = 50

/** `start` past `PEER_LIVE_MAX`: the route answers 429. */
export class PeerLimitError extends Error {
  constructor() {
    super('peer live limit')
  }
}

const globalTimers: PeerTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout)
}

const keyOf = (kind: Kind, peerId: string, id: string): string => `${kind}\n${peerId}\n${id}`

/**
 * The asks a remote peer started on this server. The HTTP routes start, poll and stop them; the run itself is injected.
 * Entries are keyed by `(peerId, id)`, so one peer never sees another's. A peer that stops polling for `idleMs` has its
 * unfinished run aborted; a finished ask is kept `idleMs` after its final answer (or after it finished, if nobody asks)
 * and then forgotten.
 */
export class PeerAskRegistry {
  private readonly entries = new Map<string, Entry>()
  private readonly timers: PeerTimers
  private closed = false

  constructor(private readonly deps: PeerAskDeps) {
    this.timers = deps.timers ?? globalTimers
  }

  /** Throws `PeerLimitError` when the peer already holds `PEER_LIVE_MAX` entries. */
  start(peer: InboundPeer, body: PeerAskBody): PeerPoll {
    if (this.closed) return this.closedPoll()
    const old = this.entries.get(keyOf('ask', peer.id, body.askId))
    // A retried start (its answer was lost) must not run the ask twice.
    if (old) {
      this.touch(old)
      return this.snapshot(old)
    }
    this.checkRoom(peer.id)
    const e = this.create('ask', peer.id, body.askId)
    const onState = (s: PeerStateReport): void => this.update(peer.id, body.askId, s)
    this.launch(e, () => this.deps.run(peer, body, e.ctl.signal, onState))
    return this.snapshot(e)
  }

  startSide(peer: InboundPeer, body: PeerSideBody): PeerPoll {
    if (this.closed) return this.closedPoll()
    const old = this.entries.get(keyOf('side', peer.id, body.sideId))
    if (old) {
      this.touch(old)
      return this.snapshot(old)
    }
    this.checkRoom(peer.id)
    const e = this.create('side', peer.id, body.sideId)
    const onState = (s: PeerStateReport): void => this.update(peer.id, body.sideId, s, 'side')
    this.launch(e, () => this.deps.side(peer, body, e.ctl.signal, onState))
    return this.snapshot(e)
  }

  /** Null: unknown to this peer (never started, forgotten, or the server restarted). */
  poll(peerId: string, askId: string, waitS: number): Promise<PeerPoll | null> {
    return this.pollOf('ask', peerId, askId, waitS)
  }
  pollSide(peerId: string, sideId: string, waitS: number): Promise<PeerPoll | null> {
    return this.pollOf('side', peerId, sideId, waitS)
  }

  stop(peerId: string, askId: string): void {
    this.entries.get(keyOf('ask', peerId, askId))?.ctl.abort()
  }
  stopSide(peerId: string, sideId: string): void {
    this.entries.get(keyOf('side', peerId, sideId))?.ctl.abort()
  }

  /** The peer was revoked: abort and forget everything it has. */
  stopPeer(peerId: string): void {
    for (const e of [...this.entries.values()]) if (e.peerId === peerId) this.drop(e)
  }

  /** The server is stopping. */
  close(): void {
    this.closed = true
    for (const e of [...this.entries.values()]) this.drop(e)
  }

  /** Called by the run's `onState`. A finished ask ignores it, so a late report cannot undo the final answer. */
  update(peerId: string, askId: string, s: PeerStateReport, kind: Kind = 'ask'): void {
    const e = this.entries.get(keyOf(kind, peerId, askId))
    if (!e || e.final) return
    const chatId = s.chatId ?? e.chatId
    if (e.state === s.state && e.pending === s.pending && e.chatId === chatId) return
    e.state = s.state
    e.pending = s.pending
    e.chatId = chatId
    this.changed(e)
  }

  // A retried start finds its entry first and never gets here, so a retry is never refused for the cap.
  private checkRoom(peerId: string): void {
    let n = 0
    for (const e of this.entries.values()) if (e.peerId === peerId) n++
    if (n >= PEER_LIVE_MAX) throw new PeerLimitError()
  }

  private create(kind: Kind, peerId: string, id: string): Entry {
    const emitter = new EventEmitter()
    emitter.setMaxListeners(0)
    const e: Entry = {
      kind,
      peerId,
      id,
      ctl: new AbortController(),
      emitter,
      state: 'working',
      pending: 0,
      chatId: '',
      final: null,
      version: 0,
      answered: 0,
      finalSeen: false,
      dead: false,
      idleTimer: null,
      forgetTimer: null
    }
    // In the map before the run starts, so an `onState` during startup finds it.
    this.entries.set(keyOf(kind, peerId, id), e)
    this.touch(e)
    return e
  }

  private launch(e: Entry, run: () => Promise<PeerFinal>): void {
    // The async wrapper turns a synchronous throw into a rejection; the error is dropped, never sent to the asker.
    // `.catch` also covers a throw inside `finish` (a result that is not a PeerFinal), so no entry stays unfinished.
    void (async () => run())()
      .then((f) => this.finish(e, f))
      .catch(() => this.finish(e, { state: 'failed' }))
  }

  private finish(e: Entry, f: PeerFinal): void {
    if (e.dead || e.final) return
    e.final = this.finalPoll(e, f)
    e.state = e.final.state
    e.pending = 0
    this.timers.clearTimeout(e.idleTimer)
    e.idleTimer = null
    // Nobody may ever poll the answer, so it is forgotten on its own too.
    this.armForget(e)
    this.changed(e)
  }

  private finalPoll(e: Entry, f: PeerFinal): PeerPoll {
    const base = { v: PEER_V, bootId: this.deps.bootId, pending: 0, chatId: e.chatId }
    // `f` is the injected run's result; anything that is not a PeerFinal throws here and ends as `failed`.
    if ('refusal' in f) return { ...base, state: 'failed', refusal: f.refusal }
    if (f.state === 'done' && typeof f.reply === 'string') return { ...base, state: 'done', reply: f.reply }
    if (f.state === 'limited')
      return typeof f.resetsAt === 'number' ? { ...base, state: 'limited', resetsAt: f.resetsAt } : { ...base, state: 'limited' }
    if (f.state === 'stopped' || f.state === 'failed' || f.state === 'busy') return { ...base, state: f.state }
    return { ...base, state: 'failed' }
  }

  private changed(e: Entry): void {
    e.version++
    e.emitter.emit('change')
  }

  // After `close()` a start answers `failed` and runs nothing (the server is stopping; the asker sees an ended ask).
  private closedPoll(): PeerPoll {
    return { v: PEER_V, bootId: this.deps.bootId, state: 'failed', pending: 0, chatId: '' }
  }

  private snapshot(e: Entry): PeerPoll {
    return e.final ?? { v: PEER_V, bootId: this.deps.bootId, state: e.state, pending: e.pending, chatId: e.chatId }
  }

  private async pollOf(kind: Kind, peerId: string, id: string, waitS: number): Promise<PeerPoll | null> {
    const e = this.entries.get(keyOf(kind, peerId, id))
    if (!e) return null
    this.touch(e)
    // Not-a-number or negative waits answer at once; the cap keeps a held poll shorter than a proxy's timeout.
    const wait = Number.isFinite(waitS) ? Math.min(Math.max(waitS, 0), PEER_CAPS.waitS) : 0
    if (!e.final && e.version === e.answered && wait > 0) await this.waitForChange(e, wait * 1000)
    if (e.dead) return null
    this.touch(e)
    e.answered = e.version
    const out = this.snapshot(e)
    // The keep time counts from the first answer that carried the final state.
    if (e.final && !e.finalSeen) {
      e.finalSeen = true
      this.armForget(e)
    }
    return out
  }

  private waitForChange(e: Entry, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.timers.clearTimeout(timer)
        e.emitter.off('change', done)
        resolve()
      }
      const timer = this.timers.setTimeout(done, ms)
      e.emitter.once('change', done)
    })
  }

  // The idle clock only runs while the ask is unfinished; each poll and the start restart it.
  private touch(e: Entry): void {
    if (e.dead || e.final) return
    this.timers.clearTimeout(e.idleTimer)
    e.idleTimer = this.timers.setTimeout(() => {
      e.ctl.abort()
      // A run that ignores its signal never finishes; the hard drop keeps its entry from leaking.
      this.armForget(e)
    }, PEER_CAPS.idleMs)
    unref(e.idleTimer)
  }

  private armForget(e: Entry): void {
    this.timers.clearTimeout(e.forgetTimer)
    e.forgetTimer = this.timers.setTimeout(() => this.drop(e), PEER_CAPS.idleMs)
    unref(e.forgetTimer)
  }

  /** Aborts, forgets and wakes any waiting poll (it then answers null). */
  private drop(e: Entry): void {
    if (e.dead) return
    e.dead = true
    e.ctl.abort()
    this.timers.clearTimeout(e.idleTimer)
    this.timers.clearTimeout(e.forgetTimer)
    this.entries.delete(keyOf(e.kind, e.peerId, e.id))
    e.emitter.emit('change')
  }
}

// A pending ten-minute timer must not keep the process alive.
function unref(handle: unknown): void {
  const h = handle as { unref?: () => void } | null
  h?.unref?.()
}
