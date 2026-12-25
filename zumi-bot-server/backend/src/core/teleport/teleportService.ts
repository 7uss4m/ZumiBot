import { isLocked, teleportRefusal, type TeleportCheck, type TeleportOptions, type TeleportTarget } from '@zumibot/shared/teleport'
import type { InboundPeer, OutboundPeer } from '../peers/peerStore'
import { teleportError, TeleportError, type Courier } from './courier'
import type { MoveOptions, TeleportDriver } from './driver'
import type { TeleportOwner } from './owner'
import type { Transfers } from './transfers'

export interface TeleportServiceDeps {
  courier: Courier
  driver: TeleportDriver
  owner: TeleportOwner
  transfers: Transfers
  peers(): Promise<{ outbound: OutboundPeer[]; inbound: Pick<InboundPeer, 'id' | 'label' | 'mine' | 'teleport'>[] }>
  log(line: string): void
}

/** What the page can do with a chat's place (docs/architecture/teleport.md): the calling and the answering half as one. */
export class TeleportService {
  /** False until the records are read back: an answer before that could be wrong about a transfer. */
  ready = false

  constructor(private readonly d: TeleportServiceDeps) {}

  /** Before anything else may lock or unlock a chat. */
  async recover(): Promise<void> {
    await this.d.transfers.load()
    await this.d.owner.recover()
    this.ready = true
    await this.d.driver.recover()
  }

  async stop(): Promise<void> {
    await Promise.all([this.d.driver.stop(), this.d.owner.stop()])
  }

  private async known<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.ready) throw new TeleportError('refused')
    try {
      return await fn()
    } catch (e) {
      throw teleportError(e, this.d.log)
    }
  }

  options(chatId: string): Promise<TeleportOptions> {
    return this.known(async () => {
      const meta = await this.d.courier.chat(chatId)
      const { outbound, inbound } = await this.d.peers()
      const targets: TeleportTarget[] = [
        ...outbound.filter((p) => p.mine).map((p) => ({ id: p.id, label: p.label, dir: 'out' as const, state: p.state })),
        ...inbound.filter((p) => p.mine && p.teleport).map((p) => ({ id: p.id, label: p.label, dir: 'in' as const, state: 'ok' as const }))
      ]
      return { refusal: teleportRefusal(meta), targets }
    })
  }

  check(chatId: string, to: Pick<TeleportTarget, 'id' | 'dir'>, folder?: string): Promise<TeleportCheck> {
    return this.known(async () => {
      if (to.dir === 'out') return this.d.driver.check(chatId, to.id, folder)
      const f = await this.d.courier.facts(chatId)
      return {
        blocks: [],
        warnings: [
          ...(f.facts.history ? [] : [{ kind: 'history' as const }]),
          ...(f.facts.kind === 'none' ? [{ kind: 'filesStay' as const }] : []),
          ...(f.facts.processes > 0 ? [{ kind: 'processes' as const, name: String(f.facts.processes) }] : [])
        ],
        folder: null,
        bytes: f.facts.bytes,
        ignored: f.ignored,
        more: f.more,
        pending: true
      }
    })
  }

  move(chatId: string, to: Pick<TeleportTarget, 'id' | 'dir'>, o: MoveOptions): Promise<void> {
    return this.known(async () => {
      if (to.dir === 'out') return this.d.driver.move(chatId, to.id, o)
      const peer = (await this.d.peers()).inbound.find((p) => p.id === to.id && p.mine && p.teleport)
      if (!peer) throw new TeleportError('refused')
      return this.d.owner.offer(chatId, peer, o.ignored)
    })
  }

  bringBack(chatId: string, o: MoveOptions): Promise<void> {
    return this.known(() => this.d.driver.bringBack(chatId, o))
  }

  /** False when it is too late to cancel. */
  cancel(chatId: string): Promise<boolean> {
    return this.known(async () => (await this.d.owner.withdraw(chatId)) || (await this.d.driver.cancel(chatId)))
  }

  /** For a server that is gone: the copy here becomes usable, whatever happened there. */
  unlock(chatId: string): Promise<void> {
    return this.known(async () => {
      const meta = await this.d.courier.chat(chatId)
      if (!isLocked(meta)) return
      const t = this.d.transfers.ofChat(chatId)
      // Still on its way, with a Cancel of its own; only one that hangs on the other server's word may be forced.
      if (t && !['committed', 'claimed'].includes(t.phase)) throw new TeleportError('busy')
      await this.d.driver.forget(chatId)
      await this.d.courier.force(chatId)
    })
  }
}
