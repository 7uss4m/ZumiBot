import { randomUUID } from 'node:crypto'
import {
  isLocked,
  TELEPORT_CAPS,
  TELEPORT_V,
  teleportRefusal,
  type CommitBody,
  type FactsAnswer,
  type Offer,
  type PackBody,
  type TeleportFacts,
  type TeleportMark,
  type TeleportProblem,
  type TeleportReport,
  type TransferState
} from '@zumibot/shared/teleport'
import type { ChatMeta } from '@zumibot/shared/types'
import type { InboundPeer } from '../peers/peerStore'
import { teleportError, TeleportError, type Courier } from './courier'
import type { Transfer, Transfers } from './transfers'

export type OwnerPeer = Pick<InboundPeer, 'id' | 'label'>

export interface OwnerDeps {
  courier: Courier
  transfers: Transfers
  /** Null once it is removed or lost its permission: asked again before anything is written. */
  peer(peerId: string): Promise<OwnerPeer | null>
  /** A chat was placed here, or left from here, for this peer. */
  audit(e: { peer: OwnerPeer; chatId: string; agent: string }): void
  now(): number
  log(line: string): void
}

const EXPIRE_EVERY_MS = 60_000

/** One transfer at a time per peer. */
export class BusyError extends Error {}

/**
 * The half that answers `/api/peer/teleport/` (docs/architecture/teleport.md). It never calls the other server. A peer sees
 * only its own transfers, and reads only a chat whose mark names it.
 */
export class TeleportOwner {
  private readonly waiting = new Set<() => void>()
  private readonly jobs = new Set<Promise<void>>()
  private timer: NodeJS.Timeout | undefined
  private down = false

  constructor(private readonly d: OwnerDeps) {}

  /** After Transfers.load(): what a restart cut goes on or is given up. */
  async recover(): Promise<void> {
    for (const t of this.d.transfers.list()) {
      if (t.kind === 'take' && t.phase === 'placing') this.job(() => this.place(t))
      if (t.kind === 'give' && t.phase === 'packing') await this.drop(t, 'failed')
      if (t.kind === 'give' && t.phase === 'cancelled') await this.d.courier.unlock(t)
    }
    this.timer = setInterval(() => void this.expire().catch(() => this.d.log('teleport: old transfers not dropped')), EXPIRE_EVERY_MS)
    this.timer.unref()
  }

  async stop(): Promise<void> {
    this.down = true
    clearInterval(this.timer)
    this.wake()
    await Promise.allSettled([...this.jobs])
  }

  private job(fn: () => Promise<void>): void {
    const p = fn()
      .catch((e: unknown) => void teleportError(e, this.d.log))
      .finally(() => {
        this.jobs.delete(p)
        this.wake()
      })
    this.jobs.add(p)
  }

  private wake(): void {
    for (const fn of [...this.waiting]) fn()
  }

  private wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.waiting.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.waiting.add(done)
      signal?.addEventListener('abort', done, { once: true })
      if (this.down || signal?.aborted) done()
    })
  }

  /** A receiver holds nothing of the user's yet, and an unclaimed package was placed nowhere: both may be given up. */
  async expire(): Promise<void> {
    for (const t of this.d.transfers.list()) {
      if (this.d.now() - t.at <= TELEPORT_CAPS.idleMs) continue
      if (t.kind === 'take' && t.phase === 'receiving') await this.drop(t, 'cancelled')
      if (t.kind === 'give' && t.phase === 'ready') await this.drop(t, 'cancelled')
    }
  }

  private async drop(t: Transfer, problem: TeleportProblem): Promise<void> {
    const gone = await this.d.transfers.update(t.id, { phase: 'cancelled', problem }, [t.phase])
    if (gone && t.kind === 'give') await this.d.courier.unlock(t)
    this.wake()
  }

  private mine(peer: OwnerPeer, id: string): Transfer | null {
    const t = this.d.transfers.get(id)
    return t && t.peer === peer.id && (t.kind === 'take' || t.kind === 'give') ? t : null
  }

  private oneAtATime(peer: OwnerPeer, id: string): void {
    const other = this.d.transfers
      .list()
      .some((t) => t.id !== id && t.peer === peer.id && ['receiving', 'placing', 'packing', 'ready'].includes(t.phase))
    if (other) throw new BusyError()
  }

  private async state(t: Transfer): Promise<TransferState> {
    const size = t.phase === 'receiving' || t.phase === 'ready' ? { size: await this.d.transfers.size(t.id) } : {}
    return {
      v: TELEPORT_V,
      state: t.phase as TransferState['state'],
      ...size,
      ...(t.sha256 && t.phase === 'ready' ? { sha256: t.sha256 } : {}),
      ...(t.problem ? { problem: t.problem } : {})
    }
  }

  private async now(id: string): Promise<TransferState> {
    return this.state(this.d.transfers.get(id)!)
  }

  check(chatId: string, facts: TeleportFacts, folder: string | null): Promise<{ report: TeleportReport; haves: string[] }> {
    return this.d.courier.judge(chatId, facts, folder ?? undefined)
  }

  /** The chat a peer asks for, or the same refusal whether it does not exist or is none of its business. */
  private async readable(peer: OwnerPeer, chatId: string): Promise<ChatMeta> {
    const meta = await this.d.courier.d.store.get(chatId)
    if (!meta || !this.names(peer, meta)) throw new TeleportError('notThere')
    return meta
  }

  private names(peer: OwnerPeer, meta: ChatMeta): boolean {
    const m = meta.teleport
    return !!m && m.peer.dir === 'in' && m.peer.id === peer.id && (m.state === 'here' || m.state === 'offered')
  }

  async facts(peer: OwnerPeer, chatId: string): Promise<FactsAnswer> {
    const no = teleportRefusal(await this.readable(peer, chatId))
    if (no) throw new TeleportError('refused')
    return this.d.courier.facts(chatId)
  }

  /** Null: not this peer's, or not receiving any more. Not ok: the piece starts elsewhere than at the end. */
  async part(peer: OwnerPeer, id: string, q: { chatId: string; offset: number; size: number }, piece: Uint8Array) {
    let t = this.mine(peer, id)
    if (!t && this.d.transfers.get(id)) return null
    if (!t) {
      this.oneAtATime(peer, id)
      if (this.d.transfers.ofChat(q.chatId)) throw new TeleportError('busy')
      if (!(await this.d.transfers.fits(q.size))) throw new TeleportError('disk')
      t = await this.d.transfers.create({ id, kind: 'take', peer: peer.id, chatId: q.chatId, phase: 'receiving', prev: null })
    }
    if (t.kind !== 'take' || t.chatId !== q.chatId) return null
    if (!(await this.d.transfers.fits(piece.byteLength))) {
      await this.drop(t, 'disk')
      throw new TeleportError('disk')
    }
    return this.d.transfers.append(id, q.offset, piece)
  }

  /** Starts placing. Safe to send again: whatever this id became is the answer. */
  async commit(peer: OwnerPeer, id: string, b: CommitBody): Promise<TransferState | null> {
    const t = this.mine(peer, id)
    if (t?.kind !== 'take') return null
    if (t.phase === 'receiving') {
      const started = await this.d.transfers.update(id, { phase: 'placing', sha256: b.sha256, folder: b.folder }, ['receiving'])
      if (started) this.job(() => this.place(started))
    }
    return this.now(id)
  }

  private async place(t: Transfer): Promise<void> {
    const { courier, transfers } = this.d
    try {
      const peer = await this.d.peer(t.peer)
      if (!peer) throw new TeleportError('notAllowed')
      const from: TeleportMark['peer'] = { id: peer.id, label: peer.label, url: null, dir: 'in' }
      const here = await courier.arrived(t)
      if (!here && (!t.sha256 || !(await transfers.verify(t.id, t.sha256)))) throw new TeleportError('damaged')
      const meta = await courier.place(t, from, async () => (await this.d.peer(t.peer)) !== null)
      await transfers.update(t.id, { phase: 'done' })
      this.d.audit({ peer, chatId: t.chatId, agent: meta.agentName })
    } catch (e) {
      const { problem } = teleportError(e, this.d.log)
      await courier.undo(t.id)
      await transfers.update(t.id, { phase: 'cancelled', problem })
    }
  }

  async poll(peer: OwnerPeer, id: string, waitS: number, signal?: AbortSignal): Promise<TransferState | null> {
    const until = this.d.now() + Math.min(Math.max(waitS || 0, 0), 25) * 1000
    for (;;) {
      const t = this.mine(peer, id)
      if (!t) return null
      const left = until - this.d.now()
      if ((t.phase !== 'packing' && t.phase !== 'placing') || left <= 0 || this.down || signal?.aborted) return this.state(t)
      await this.wait(left, signal)
    }
  }

  /**
   * Gives a transfer up and answers what became of it: 'cancelled' is final, so a commit still on its way does nothing. An id
   * never seen is remembered as cancelled for the same reason; another peer's reads the same as that.
   */
  async cancel(peer: OwnerPeer, id: string): Promise<TransferState> {
    const cancelled: TransferState = { v: TELEPORT_V, state: 'cancelled' }
    let t = this.mine(peer, id)
    if (!t) {
      if (this.d.transfers.get(id)) return cancelled
      // Its record may have expired after it was placed: the chat itself still tells.
      const placed = (await this.d.courier.d.store.list()).some(
        (c) => c.teleportId === id && !(isLocked(c) && c.teleport?.state === 'moving' && c.teleport.id === id)
      )
      if (placed) return { v: TELEPORT_V, state: 'done' }
      const made = await this.d.transfers
        .create({ id, kind: 'take', peer: peer.id, chatId: '', phase: 'cancelled', prev: null })
        .catch(() => null)
      if (made) return cancelled
      t = this.mine(peer, id)
      if (!t) return cancelled
    }
    const from: Transfer['phase'][] = t.kind === 'take' ? ['receiving'] : ['packing', 'ready', 'claimed']
    const gone = await this.d.transfers.update(id, { phase: 'cancelled', problem: 'cancelled' }, from)
    if (gone?.kind === 'give') await this.d.courier.unlock(gone)
    this.wake()
    return this.now(id)
  }

  async pack(peer: OwnerPeer, b: PackBody): Promise<TransferState | null> {
    const had = this.mine(peer, b.id)
    if (had) return had.kind === 'give' && had.chatId === b.chatId ? this.state(had) : null
    if (this.d.transfers.get(b.id)) return null
    const meta = await this.readable(peer, b.chatId)
    this.oneAtATime(peer, b.id)
    if (this.d.transfers.ofChat(b.chatId)) throw new TeleportError('busy')
    const prev = meta.teleport!
    // An offer's files are the ones ticked here; the caller's list counts only for a chat it sent here itself.
    const ignored = prev.state === 'offered' ? (prev.ignored ?? []) : b.ignored
    const t = await this.d.transfers.create({
      id: b.id,
      kind: 'give',
      peer: peer.id,
      chatId: b.chatId,
      phase: 'packing',
      prev,
      ignored
    })
    this.job(() => this.build(peer, t, b.haves))
    return this.now(t.id)
  }

  private async build(peer: OwnerPeer, t: Transfer, haves: readonly string[]): Promise<void> {
    const { courier, transfers } = this.d
    const packed = await courier
      .lock(t.chatId, { id: t.id, peer: { id: peer.id, label: peer.label, url: null, dir: 'in' } }, (m) => {
        if (!this.names(peer, m) || m.teleport?.id !== t.prev?.id) throw new TeleportError('notThere')
      })
      .catch(async (e: unknown) => {
        await this.drop(t, teleportError(e, this.d.log).problem)
        return null
      })
    if (!packed) return
    try {
      const { sha256 } = await courier.pack(t, packed, haves)
      const ready = await transfers.update(t.id, { phase: 'ready', sha256 }, ['packing'])
      // Cancelled while it was packed: the cancel may have come before the lock, so unlock here too.
      if (!ready) await courier.unlock(t)
    } catch (e) {
      await this.drop(t, teleportError(e, this.d.log).problem)
      await courier.unlock(t)
    } finally {
      await courier.release(packed)
    }
  }

  async piece(peer: OwnerPeer, id: string, offset: number): Promise<Buffer | null> {
    const t = this.mine(peer, id)
    return t?.kind === 'give' && t.phase === 'ready' ? this.d.transfers.piece(id, offset) : null
  }

  /** The other server has every byte and is about to place it: from here on only it can say how this ends. */
  async claim(peer: OwnerPeer, id: string): Promise<TransferState | null> {
    const t = this.mine(peer, id)
    if (t?.kind !== 'give') return null
    if (t.phase === 'ready') {
      try {
        await this.d.courier.unchanged(t.chatId)
        await this.d.transfers.update(id, { phase: 'claimed' }, ['ready'])
      } catch (e) {
        await this.drop(t, teleportError(e, this.d.log).problem)
      }
    }
    return this.now(id)
  }

  async ack(peer: OwnerPeer, id: string): Promise<TransferState | null> {
    const t = this.mine(peer, id)
    if (t?.kind !== 'give') return null
    if (t.phase === 'claimed') {
      await this.d.courier.away(t)
      await this.d.transfers.update(id, { phase: 'done' }, ['claimed'])
      const meta = await this.d.courier.d.store.get(t.chatId)
      this.d.audit({ peer, chatId: t.chatId, agent: meta?.agentName ?? '' })
    }
    return this.now(id)
  }

  // ---- Offers: a chat of this server that a peer we cannot call may collect. ----

  async offer(chatId: string, peer: OwnerPeer, ignored: string[]): Promise<void> {
    await this.d.courier.chat(chatId)
    await this.d.courier.d.queue.exclusive(chatId, async (meta) => {
      const no = teleportRefusal(meta)
      if (no) throw new TeleportError('refused', no)
      const back = meta.teleport?.state === 'here' ? meta.teleport : meta.teleport?.back
      const saved = await this.d.courier.d.store.patchInPlace(chatId, () => ({
        teleport: {
          state: 'offered',
          id: randomUUID(),
          peer: { id: peer.id, label: peer.label, url: null, dir: 'in' },
          at: this.d.now(),
          ignored,
          ...(back ? { back } : {})
        }
      }))
      if (saved) this.d.courier.d.changed(saved)
    })
    this.wake()
  }

  async withdraw(chatId: string): Promise<boolean> {
    const saved = await this.d.courier.d.store.patchInPlace(chatId, (cur) =>
      cur.teleport?.state === 'offered' ? { teleport: cur.teleport.back } : null
    )
    if (saved) this.d.courier.d.changed(saved)
    return !!saved
  }

  private async offered(peer: OwnerPeer): Promise<Offer[]> {
    return (await this.d.courier.d.store.list())
      .filter((m) => m.teleport?.state === 'offered' && this.names(peer, m) && !m.teleport.problem && teleportRefusal(m) === null)
      .map((m) => ({ chatId: m.id, at: m.teleport!.at, ignored: m.teleport!.ignored ?? [] }))
  }

  async offers(peer: OwnerPeer, waitS: number, signal?: AbortSignal): Promise<Offer[]> {
    const until = this.d.now() + Math.min(Math.max(waitS || 0, 0), 25) * 1000
    for (;;) {
      const list = await this.offered(peer)
      const left = until - this.d.now()
      if (list.length > 0 || left <= 0 || this.down || signal?.aborted) return list
      // Woken by a new offer; a chat that becomes idle is seen within seconds.
      await this.wait(Math.min(left, 3000), signal)
    }
  }

  async refused(peer: OwnerPeer, chatId: string, problem: TeleportProblem): Promise<void> {
    const saved = await this.d.courier.d.store.patchInPlace(chatId, (cur) =>
      cur.teleport?.state === 'offered' && this.names(peer, cur) ? { teleport: { ...cur.teleport, problem } } : null
    )
    if (saved) this.d.courier.d.changed(saved)
  }
}
