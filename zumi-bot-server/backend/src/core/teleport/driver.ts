import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import {
  checkCheckAnswer,
  checkFactsAnswer,
  checkOffers,
  checkTransferState,
  isLocked,
  isProblem,
  TELEPORT_CAPS,
  TELEPORT_V,
  type CheckKind,
  type Offer,
  type TeleportCheck,
  type TeleportProblem,
  type TeleportProgress,
  type TeleportReport,
  type TransferState
} from '@zumibot/shared/teleport'
import type { ChatMeta } from '@zumibot/shared/types'
import type { PeerClient } from '../peers/peerClient'
import type { OutboundPeer } from '../peers/peerStore'
import { teleportError, TeleportError, type Courier, type Packed } from './courier'
import type { Transfer, Transfers } from './transfers'

export interface DriverDeps {
  courier: Courier
  transfers: Transfers
  client: Pick<PeerClient, 'teleport'>
  outbound(): Promise<OutboundPeer[]>
  progress(e: TeleportProgress): void
  now(): number
  log(line: string): void
  /** Waits; ends early when aborted. Tests make it short. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}
export interface MoveOptions {
  folder?: string
  ignored: string[]
}

const TRIES = 6
const BACKOFF_MS = 1000
const BACKOFF_MAX_MS = 300_000
const LOOK_MS = 30_000

const sleepDefault = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = (): void => {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const t = setTimeout(done, ms)
    t.unref()
    signal.addEventListener('abort', done, { once: true })
  })

const BLOCK_PROBLEM: Partial<Record<CheckKind, TeleportProblem>> = {
  noRepo: 'noRepo',
  newerThere: 'newer',
  runningThere: 'busy',
  version: 'version',
  disk: 'disk'
}
const blocked = (r: TeleportReport): void => {
  const first = r.blocks[0]
  if (first) throw new TeleportError(BLOCK_PROBLEM[first.kind] ?? 'refused')
}
// These pass by themselves, so an offer is tried again instead of being handed back to the user.
const PASSING: readonly TeleportProblem[] = ['busy', 'changed', 'unreachable', 'refused', 'cancelled']

/**
 * The half that calls (docs/architecture/teleport.md): it sends a chat out and collects one, always from the server that
 * holds the outbound pairing. Before each step whose answer can be lost, the record says so on disk.
 */
export class TeleportDriver {
  private readonly end = new AbortController()
  private readonly jobs = new Set<Promise<void>>()
  private readonly polling = new Set<string>()
  // One transfer at a time per server: the owner takes no more.
  private readonly lines = new Map<string, Promise<unknown>>()
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>

  constructor(private readonly d: DriverDeps) {
    this.sleep = d.sleep ?? sleepDefault
  }

  async recover(): Promise<void> {
    for (const t of this.d.transfers.list()) {
      if (t.kind === 'push') {
        if (t.phase === 'packing') await this.giveUp(t, 'failed')
        // Cut between the record and the unlock.
        else if (t.phase === 'cancelled') await this.d.courier.unlock(t)
        else if (t.phase === 'committed') {
          await this.d.courier.unsure(t)
          this.job(() => this.settle(t))
        }
      } else if (t.kind === 'pull') {
        if (t.phase === 'receiving') {
          await this.d.transfers.update(t.id, { phase: 'cancelled', problem: 'failed' })
          this.job(() => this.tellCancelled(t))
        } else if (t.phase === 'claiming' || t.phase === 'placing') this.job(() => this.finish(t))
        else if (t.phase === 'ack') this.job(() => this.ack(t))
        else if (t.phase === 'release') this.job(() => this.release(t))
      }
    }
    this.job(() => this.watch())
  }

  async stop(): Promise<void> {
    this.end.abort()
    await Promise.allSettled([...this.jobs])
  }

  private job(fn: () => Promise<void>): void {
    const p = fn()
      .catch((e: unknown) => void teleportError(e, this.d.log))
      .finally(() => this.jobs.delete(p))
    this.jobs.add(p)
  }

  /** Settles once the background work so far is over; for tests. */
  async idle(): Promise<void> {
    while (this.lines.size > 0) await Promise.allSettled([...this.lines.values()])
  }

  private inLine(peerId: string, fn: () => Promise<void>): void {
    const run = (this.lines.get(peerId) ?? Promise.resolve()).then(fn).catch((e: unknown) => void teleportError(e, this.d.log))
    this.lines.set(peerId, run)
    this.job(async () => {
      await run
      if (this.lines.get(peerId) === run) this.lines.delete(peerId)
    })
  }

  private async peer(id: string): Promise<OutboundPeer> {
    const p = (await this.d.outbound()).find((o) => o.id === id)
    if (!p?.mine) throw new TeleportError('notAllowed')
    return p
  }

  private markOf(p: OutboundPeer): { id: string; label: string; url: string | null; dir: 'out' } {
    return { id: p.id, label: p.label, url: p.url, dir: 'out' }
  }

  /** One call; null when no answer came, so its effect is unknown. Any refusal is thrown. */
  private async call(
    peer: string,
    o: Parameters<PeerClient['teleport']>[1],
    signal: AbortSignal | undefined = this.end.signal
  ): Promise<unknown> {
    for (let slow = 0; ; slow++) {
      const r = await this.d.client.teleport(peer, { ...o, signal })
      if (r === 'gone') throw new TeleportError('notAllowed')
      if (r === null || r.status >= 500) return null
      if (r.status === 200) return r.json ?? {}
      if (r.status === 429 && slow < TRIES) {
        await this.sleep(BACKOFF_MS * 2 ** slow, this.end.signal)
        if (this.end.signal.aborted) return null
        continue
      }
      if (r.status === 429) return null
      if (r.status === 401 || r.status === 403) throw new TeleportError('notAllowed')
      const said = (r.json ?? {}) as { size?: unknown; problem?: unknown }
      if (r.status === 409) {
        if (typeof said.size === 'number') return said
        throw new TeleportError('version')
      }
      if (r.status === 422) throw new TeleportError(isProblem(said.problem) ? said.problem : 'failed')
      // A server that knows no such route is an older one.
      if (r.status === 404 && ['check', 'facts', 'offers'].includes(o.route)) throw new TeleportError('version')
      throw new TeleportError('failed')
    }
  }

  /** For calls that may be sent again: a few tries, then 'unreachable'. */
  private async sure(peer: string, o: Parameters<PeerClient['teleport']>[1]): Promise<unknown> {
    for (let i = 0; ; i++) {
      const r = await this.call(peer, o)
      if (r !== null) return r
      if (i === TRIES || this.end.signal.aborted) throw new TeleportError('unreachable')
      await this.sleep(BACKOFF_MS * 2 ** i, this.end.signal)
    }
  }

  private stateOf(x: unknown): TransferState {
    const s = checkTransferState(x)
    if (!s) throw new TeleportError('failed')
    return s
  }

  // ---- Checks ----

  private async ask(peer: string, chatId: string, folder?: string) {
    const mine = await this.d.courier.facts(chatId)
    const said = await this.call(peer, {
      method: 'POST',
      route: 'check',
      body: { chatId, facts: mine.facts, folder: folder ?? null }
    })
    if (said === null) throw new TeleportError('unreachable')
    const answer = checkCheckAnswer(said)
    if (!answer) throw new TeleportError('version')
    return { ...answer, ignored: mine.ignored, more: mine.more }
  }

  private async look(peer: string, chatId: string, folder?: string) {
    const said = await this.call(peer, { method: 'POST', route: 'facts', body: { chatId } })
    if (said === null) throw new TeleportError('unreachable')
    const theirs = checkFactsAnswer(said)
    if (!theirs) throw new TeleportError('version')
    return { ...(await this.d.courier.judge(chatId, theirs.facts, folder)), ignored: theirs.ignored, more: theirs.more }
  }

  /** What stands in the way and what will be missing: of a move there, or of a chat that is there coming back. */
  async check(chatId: string, peerId: string, folder?: string): Promise<TeleportCheck> {
    await this.peer(peerId)
    const meta = await this.d.courier.d.store.get(chatId)
    const back = meta?.teleport?.state === 'away' && meta.teleport.peer.dir === 'out' && meta.teleport.peer.id === peerId
    const { report, ignored, more } = back ? await this.look(peerId, chatId, folder) : await this.ask(peerId, chatId, folder)
    return { ...report, ignored, more }
  }

  // ---- Moving out ----

  /** Settles once the chat is locked; the rest runs on, told by `progress` and by the chat's mark. */
  async move(chatId: string, peerId: string, o: MoveOptions): Promise<void> {
    const { courier, transfers } = this.d
    const peer = await this.peer(peerId)
    const meta = await courier.chat(chatId)
    if (transfers.ofChat(chatId)) throw new TeleportError('busy')
    const { report, haves } = await this.ask(peerId, chatId, o.folder)
    blocked(report)
    const prev = meta.teleport ?? null
    const t = await transfers.create({
      id: randomUUID(),
      kind: 'push',
      peer: peerId,
      chatId,
      phase: 'packing',
      prev,
      folder: report.folder,
      ignored: o.ignored
    })
    let packed: Packed
    try {
      packed = await courier.lock(chatId, { id: t.id, peer: this.markOf(peer) }, (m) => {
        if ((m.teleport?.id ?? null) !== (prev?.id ?? null)) throw new TeleportError('refused')
      })
    } catch (e) {
      const known = teleportError(e, this.d.log)
      await transfers.update(t.id, { phase: 'cancelled', problem: known.problem })
      throw known
    }
    this.inLine(peerId, () => this.push(t, packed, haves))
  }

  private async push(t: Transfer, packed: Packed, haves: readonly string[]): Promise<void> {
    const { courier, transfers } = this.d
    const wanted = (): void => {
      if (transfers.get(t.id)?.phase !== 'packing') throw new TeleportError('cancelled')
      if (this.end.signal.aborted) throw new TeleportError('unreachable')
    }
    try {
      wanted()
      this.d.progress({ chatId: t.chatId, step: 'packing' })
      const { sha256, bytes } = await courier.pack(t, packed, haves)
      wanted()
      await this.send(t, bytes, wanted)
      await courier.unchanged(t.chatId)
      wanted()
      this.d.progress({ chatId: t.chatId, step: 'placing' })
      const sent = await transfers.update(t.id, { phase: 'committed', sha256 }, ['packing'])
      if (!sent) throw new TeleportError('cancelled')
      await this.commit(sent)
    } catch (e) {
      // Nothing was told to commit yet, so nothing can be live there.
      await this.giveUp(t, teleportError(e, this.d.log).problem)
    } finally {
      await courier.release(packed)
    }
  }

  private async send(t: Transfer, bytes: number, wanted: () => void): Promise<void> {
    let offset = 0
    let stuck = 0
    while (offset < bytes) {
      this.d.progress({ chatId: t.chatId, step: 'sending', done: offset, total: bytes })
      const length = Math.min(TELEPORT_CAPS.partBytes, bytes - offset)
      const said = (await this.sure(t.peer, {
        method: 'PUT',
        route: `${t.id}/part`,
        query: { chat: t.chatId, offset: String(offset), size: String(bytes) },
        upload: { file: this.d.transfers.body(t.id), offset, length }
      })) as { size?: unknown }
      wanted()
      if (typeof said.size !== 'number' || !Number.isSafeInteger(said.size) || said.size < 0 || said.size > bytes)
        throw new TeleportError('damaged')
      // A piece whose answer was lost arrived after all: go on from what the other side holds, but never round and round.
      stuck = said.size > offset ? 0 : stuck + 1
      if (stuck > TRIES) throw new TeleportError('damaged')
      offset = said.size
    }
  }

  /** Never throws: from here on only the other server's own word may unlock this chat. */
  private async commit(t: Transfer): Promise<void> {
    let said: unknown = null
    try {
      said = await this.call(t.peer, {
        method: 'POST',
        route: `${t.id}/commit`,
        body: { v: TELEPORT_V, sha256: t.sha256, folder: t.folder ?? null }
      })
    } catch {
      // A refusal is no proof either: an earlier copy of this request may have been taken.
    }
    const s = checkTransferState(said)
    if (s && (await this.ended(t, s))) return
    if (!s) await this.d.courier.unsure(t)
    await this.settle(t, s?.state === 'placing')
  }

  private async ended(t: Transfer, s: TransferState): Promise<boolean> {
    if (s.state === 'done') {
      await this.d.courier.away(t)
      await this.d.transfers.update(t.id, { phase: 'done' }, ['committed'])
      this.d.progress({ chatId: t.chatId, end: true })
      return true
    }
    if (s.state === 'cancelled') {
      const problem = s.problem ?? 'unreachable'
      if (await this.d.transfers.update(t.id, { phase: 'cancelled', problem }, ['committed'])) await this.d.courier.unlock(t)
      this.d.progress({ chatId: t.chatId, end: true, problem })
      return true
    }
    return false
  }

  /**
   * Asks until the other side says how the commit ended. While it is known to be placing, a look is enough; otherwise a
   * DELETE, which either stops it for good or learns that it is done.
   */
  private async settle(t: Transfer, placing = false): Promise<void> {
    let wait = BACKOFF_MS
    let known = placing
    while (!this.end.signal.aborted && this.d.transfers.get(t.id)?.phase === 'committed') {
      let s: TransferState | null = null
      try {
        const o = known ? ({ method: 'GET', route: t.id, query: { wait: '20' } } as const) : ({ method: 'DELETE', route: t.id } as const)
        s = checkTransferState(await this.call(t.peer, o))
      } catch {
        // Removed, not allowed or unknown there: none of these says that it is not live.
      }
      if (this.d.transfers.get(t.id)?.phase !== 'committed') return
      if (s && (await this.ended(t, s))) return
      if (s?.state === 'placing') {
        known = true
        wait = BACKOFF_MS
        await this.sleep(BACKOFF_MS / 4, this.end.signal)
        continue
      }
      if (this.end.signal.aborted) return
      known = false
      await this.d.courier.unsure(t)
      await this.sleep(wait, this.end.signal)
      wait = Math.min(wait * 2, BACKOFF_MAX_MS)
    }
  }

  private async giveUp(t: Transfer, problem: TeleportProblem): Promise<void> {
    await this.d.transfers.update(t.id, { phase: 'cancelled', problem }, ['packing'])
    await this.d.courier.unlock(t)
    this.d.progress({ chatId: t.chatId, end: true, problem })
    this.job(() => this.tellCancelled(t))
  }

  /** So the other side need not hold the pieces until they expire. */
  private async tellCancelled(t: Transfer): Promise<void> {
    await this.call(t.peer, { method: 'DELETE', route: t.id }).catch(() => null)
  }

  // ---- Bringing back ----

  async bringBack(chatId: string, o: MoveOptions): Promise<void> {
    const mark = (await this.d.courier.chat(chatId)).teleport
    if (mark?.state !== 'away' || mark.peer.dir !== 'out') throw new TeleportError('refused')
    await this.collect(chatId, mark.peer.id, o)
  }

  private async collect(chatId: string, peerId: string, o: MoveOptions): Promise<void> {
    await this.peer(peerId)
    if (this.d.transfers.ofChat(chatId)) throw new TeleportError('busy')
    const { report, haves } = await this.look(peerId, chatId, o.folder)
    blocked(report)
    if (this.d.transfers.ofChat(chatId)) throw new TeleportError('busy')
    const t = await this.d.transfers.create({
      id: randomUUID(),
      kind: 'pull',
      peer: peerId,
      chatId,
      phase: 'receiving',
      prev: null,
      folder: report.folder,
      ignored: o.ignored
    })
    this.inLine(peerId, () => this.pull(t, haves))
  }

  private async pull(t: Transfer, haves: string[]): Promise<void> {
    const { transfers } = this.d
    const wanted = (): void => {
      if (transfers.get(t.id)?.phase !== 'receiving') throw new TeleportError('cancelled')
    }
    try {
      wanted()
      this.d.progress({ chatId: t.chatId, step: 'packing' })
      let s = this.stateOf(
        await this.sure(t.peer, {
          method: 'POST',
          route: 'pack',
          body: { v: TELEPORT_V, id: t.id, chatId: t.chatId, haves, ignored: t.ignored ?? [] }
        })
      )
      while (s.state === 'packing') {
        wanted()
        s = this.stateOf(await this.sure(t.peer, { method: 'GET', route: t.id, query: { wait: '20' } }))
      }
      if (s.state !== 'ready' || s.size === undefined || !s.sha256) throw new TeleportError(s.problem ?? 'failed')
      if (!(await transfers.fits(s.size))) throw new TeleportError('disk')
      await this.receive(t, s.size, wanted)
      if (!(await transfers.verify(t.id, s.sha256))) throw new TeleportError('damaged')
      // On disk before the other side is asked to let go: a restart then goes on from here.
      const claiming = await transfers.update(t.id, { phase: 'claiming', sha256: s.sha256 }, ['receiving'])
      if (!claiming) throw new TeleportError('cancelled')
      await this.finish(claiming)
    } catch (e) {
      const { problem } = teleportError(e, this.d.log)
      await transfers.update(t.id, { phase: 'cancelled', problem }, ['receiving'])
      this.d.progress({ chatId: t.chatId, end: true, problem })
      await this.tellCancelled(t)
      await this.answerOffer(t.peer, t.chatId, problem)
    }
  }

  private async receive(t: Transfer, bytes: number, wanted: () => void): Promise<void> {
    const file = `${this.d.transfers.body(t.id)}.part`
    let offset = 0
    try {
      while (offset < bytes) {
        this.d.progress({ chatId: t.chatId, step: 'receiving', done: offset, total: bytes })
        await this.sure(t.peer, {
          method: 'GET',
          route: `${t.id}/part`,
          query: { offset: String(offset) },
          download: { file, maxBytes: TELEPORT_CAPS.partBytes }
        })
        wanted()
        const piece = await readFile(file)
        const r = await this.d.transfers.append(t.id, offset, piece)
        if (!r.ok || piece.byteLength === 0 || r.size > bytes) throw new TeleportError('damaged')
        offset = r.size
      }
    } finally {
      await rm(file, { force: true })
    }
  }

  /** Every byte is here. The other side lets go (and will not unlock by itself any more), then the chat is placed. */
  private async finish(t: Transfer): Promise<void> {
    const { courier, transfers } = this.d
    let wait = BACKOFF_MS
    let claimed = t.phase === 'placing'
    while (!claimed) {
      if (this.end.signal.aborted || transfers.get(t.id)?.phase !== 'claiming') return
      try {
        const s = checkTransferState(await this.call(t.peer, { method: 'POST', route: `${t.id}/claim` }))
        if (s?.state === 'cancelled') {
          const problem = s.problem ?? 'cancelled'
          await transfers.update(t.id, { phase: 'cancelled', problem }, ['claiming'])
          this.d.progress({ chatId: t.chatId, end: true, problem })
          return await this.answerOffer(t.peer, t.chatId, problem)
        }
        claimed = s?.state === 'claimed'
      } catch (e) {
        if (e instanceof TeleportError) return await this.fail(t, e.problem)
      }
      if (!claimed) {
        await this.sleep(wait, this.end.signal)
        wait = Math.min(wait * 2, BACKOFF_MAX_MS)
      }
    }
    this.d.progress({ chatId: t.chatId, step: 'placing' })
    // Only one of this and a Cancel can win.
    const now = await transfers.update(t.id, { phase: 'placing' }, ['claiming', 'placing'])
    if (!now) return
    try {
      const peer = await this.peer(t.peer)
      await courier.place(now, this.markOf(peer), async () => (await this.d.outbound()).some((p) => p.id === t.peer && p.mine))
      await transfers.update(t.id, { phase: 'ack' }, ['placing'])
    } catch (e) {
      return await this.fail(t, teleportError(e, this.d.log).problem)
    }
    this.d.progress({ chatId: t.chatId, end: true })
    await this.ack(t)
  }

  /** Nothing is live here, and nothing will be: only now may the other side be told to unlock. */
  private async fail(t: Transfer, problem: TeleportProblem): Promise<void> {
    await this.d.courier.undo(t.id)
    if (!(await this.d.transfers.update(t.id, { phase: 'release', problem }, ['claiming', 'placing']))) return
    this.d.progress({ chatId: t.chatId, end: true, problem })
    await this.release(t)
    await this.answerOffer(t.peer, t.chatId, problem)
  }

  private release(t: Transfer): Promise<void> {
    return this.repeat(t, 'release', { method: 'DELETE', route: t.id }, 'cancelled')
  }

  private ack(t: Transfer): Promise<void> {
    return this.repeat(t, 'ack', { method: 'POST', route: `${t.id}/ack` }, 'done')
  }

  /** Until the other side has heard how it ended: it stays locked, never usable, meanwhile. */
  private async repeat(
    t: Transfer,
    phase: 'ack' | 'release',
    o: Parameters<PeerClient['teleport']>[1],
    then: 'done' | 'cancelled'
  ): Promise<void> {
    let wait = BACKOFF_MS
    while (!this.end.signal.aborted && this.d.transfers.get(t.id)?.phase === phase) {
      const s = checkTransferState(await this.call(t.peer, o).catch(() => null))
      if (s?.state === 'done' || s?.state === 'cancelled') {
        await this.d.transfers.update(t.id, { phase: then }, [phase])
        return
      }
      // A server that was removed can never be told; the record goes with it.
      if (!(await this.d.outbound()).some((p) => p.id === t.peer)) {
        await this.d.transfers.update(t.id, { phase: then }, [phase])
        return
      }
      await this.sleep(wait, this.end.signal)
      wait = Math.min(wait * 2, BACKOFF_MAX_MS)
    }
  }

  // ---- Cancel and force ----

  /** False when it is too late: the other side may already have the chat. */
  async cancel(chatId: string): Promise<boolean> {
    const t = this.d.transfers.ofChat(chatId)
    if (!t) return false
    if (t.kind === 'push') {
      if (!(await this.d.transfers.update(t.id, { phase: 'cancelled', problem: 'cancelled' }, ['packing']))) return false
      await this.d.courier.unlock(t)
      this.job(() => this.tellCancelled(t))
      return true
    }
    if (t.kind !== 'pull') return false
    if (await this.d.transfers.update(t.id, { phase: 'cancelled', problem: 'cancelled' }, ['receiving'])) return true
    // Waiting for a server that went away with every byte here: nothing is placed yet, so it can still be told to keep it.
    const kept = await this.d.transfers.update(t.id, { phase: 'release', problem: 'cancelled' }, ['claiming'])
    if (!kept) return false
    this.job(() => this.release(kept))
    return true
  }

  /** The user took the chat back by force: what the other side says about it does not count any more. */
  async forget(chatId: string): Promise<void> {
    const t = this.d.transfers.ofChat(chatId)
    if (t) await this.d.transfers.update(t.id, { phase: 'cancelled', problem: 'cancelled' })
  }

  // ---- Offers: chats there that want to come here ----

  private async watch(): Promise<void> {
    while (!this.end.signal.aborted) {
      const away = (await this.d.courier.d.store.list()).filter((m) => m.teleport?.state === 'away' && m.teleport.peer.dir === 'out')
      for (const p of await this.d.outbound()) {
        const wanted = p.mine && (p.teleport || away.some((m) => m.teleport!.peer.id === p.id))
        if (wanted && !this.polling.has(p.id)) {
          this.polling.add(p.id)
          this.job(() => this.listen(p.id).finally(() => this.polling.delete(p.id)))
        }
      }
      await this.sleep(LOOK_MS, this.end.signal)
    }
  }

  private async home(chatId: string, peerId: string): Promise<ChatMeta | null> {
    const m = await this.d.courier.d.store.get(chatId)
    return m && isLocked(m) && m.teleport?.state === 'away' && m.teleport.peer.dir === 'out' && m.teleport.peer.id === peerId ? m : null
  }

  private async listen(peerId: string): Promise<void> {
    let wait = LOOK_MS
    while (!this.end.signal.aborted) {
      const p = (await this.d.outbound()).find((o) => o.id === peerId)
      const away = (await this.d.courier.d.store.list()).some(
        (m) => m.teleport?.state === 'away' && m.teleport.peer.dir === 'out' && m.teleport.peer.id === peerId
      )
      if (!p?.mine || !(p.teleport || away)) return
      const said = await this.call(peerId, { method: 'GET', route: 'offers', query: { wait: '25' } }).catch(() => null)
      const offers = said === null ? null : checkOffers(said)
      if (!offers) {
        await this.sleep(wait, this.end.signal)
        wait = Math.min(wait * 2, BACKOFF_MAX_MS)
        continue
      }
      wait = LOOK_MS
      for (const o of offers) await this.accept(peerId, o)
      // Offers that cannot be taken yet are listed again at once; look a little later.
      if (offers.length > 0) await this.sleep(BACKOFF_MS * 5, this.end.signal)
    }
  }

  private async accept(peerId: string, o: Offer): Promise<void> {
    if (this.d.transfers.ofChat(o.chatId)) return
    // Read now: the switch may have changed while the request for offers was held.
    const p = (await this.d.outbound()).find((x) => x.id === peerId && x.mine)
    if (!p) return
    if (!p.teleport && !(await this.home(o.chatId, p.id))) return this.answerOffer(p.id, o.chatId, 'notAllowed')
    try {
      await this.collect(o.chatId, p.id, { ignored: o.ignored })
      await this.lines.get(p.id)
    } catch (e) {
      await this.answerOffer(p.id, o.chatId, teleportError(e, this.d.log).problem)
    }
  }

  private async answerOffer(peerId: string, chatId: string, problem: TeleportProblem): Promise<void> {
    if (PASSING.includes(problem)) return
    await this.call(peerId, { method: 'POST', route: `offers/${chatId}/problem`, body: { problem } }).catch(() => null)
  }
}
