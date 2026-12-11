import {
  guestName,
  inScope,
  isShareTtl,
  SHARE_TTL_MS,
  type Invite,
  type InviteCreate,
  type InviteScope,
  type InviteView
} from '@zumibot/shared/invite'
import type { TurnCost } from '@zumibot/shared/missionControl'
import type { InviteStore } from './inviteStore'

export interface InviteDeps {
  store: InviteStore
  mode: 'vps' | 'local'
  chatTitle(chatId: string): Promise<string | null> // null = no such chat
  agentExists(name: string): boolean | Promise<boolean> // AgentStore reads the agents folder, so the real one is async
  closeGuest(inviteId: string): void // guest hub closeSession
  stopChat(chatId: string): Promise<void>
  chatsOf(inviteId: string): Promise<string[]> // chat ids with meta.invite === id
  chatMeta(chatId: string): Promise<{ id: string; invite?: string } | null>
}

const UNKNOWN_CHAT_TITLE = 'Deleted chat'

const sameScope = (a: InviteScope, b: InviteScope): boolean =>
  a.kind === 'chat' ? b.kind === 'chat' && a.chatId === b.chatId : b.kind === 'agent' && a.agent === b.agent

/** Invite rules on top of the store: what an invite may be created for, what ends it, and what it may spend. */
export class InviteService {
  // Turns already stopped for going over their invite's cap (chat, agent and start): a turn is stopped once, not on every cost
  // event, but a queued turn that starts later is a new key and is stopped on its own first event.
  private readonly capStopped = new Set<string>()

  constructor(private readonly d: InviteDeps) {}

  async create(o: InviteCreate): Promise<{ invite: InviteView; token: string }> {
    if (this.d.mode === 'local') throw new Error('Invites need a server reachable from the internet (VPS mode)')
    // Checked here, not in the store: a bad invite must never reach invites.json.
    const name = guestName(o.guestName)
    if (!isShareTtl(o.ttl)) throw new TypeError('ttl must be 1h, 1d, 7d or 30d')
    if (o.spendCapUsd !== null && !(typeof o.spendCapUsd === 'number' && Number.isFinite(o.spendCapUsd) && o.spendCapUsd > 0)) {
      throw new TypeError('spendCapUsd must be null or above 0')
    }
    if (typeof o.allowPlans !== 'boolean') throw new TypeError('allowPlans must be a boolean')
    const title = await this.scopeTitle(o.scope)
    if (title === null) {
      throw new Error(o.scope.kind === 'chat' ? 'This chat no longer exists' : `No agent named ${o.scope.agent}`)
    }
    const { invite, token } = await this.d.store.create({
      scope: o.scope,
      guestName: name,
      expiresAt: Date.now() + SHARE_TTL_MS[o.ttl],
      spendCapUsd: o.spendCapUsd,
      allowPlans: o.allowPlans
    })
    return { invite: this.view(invite, title), token }
  }

  async list(filter?: InviteScope): Promise<InviteView[]> {
    const out: InviteView[] = []
    for (const inv of this.d.store.list()) {
      if (filter !== undefined && !sameScope(inv.scope, filter)) continue
      const gone = inv.scope.kind === 'agent' ? inv.scope.agent : UNKNOWN_CHAT_TITLE
      out.push(this.view(inv, (await this.scopeTitle(inv.scope)) ?? gone))
    }
    return out
  }

  async revoke(id: string): Promise<void> {
    await this.revokeMatching((i) => i.id === id)
  }

  async chatRemoved(chatId: string): Promise<void> {
    this.forgetStops(chatId)
    await this.revokeMatching((i) => i.scope.kind === 'chat' && i.scope.chatId === chatId)
  }

  /** The agent was removed or renamed away: its invites would reach nothing (or the wrong agent). */
  async agentGone(name: string): Promise<void> {
    await this.revokeMatching((i) => i.scope.kind === 'agent' && i.scope.agent === name)
  }

  /** Adds this turn's new spend to every live invite that covers the chat; over any cap, the chat is stopped. */
  async turnCost(c: TurnCost, prevUsd: number): Promise<void> {
    const meta = await this.d.chatMeta(c.chatId)
    if (meta === null) return
    // `usd` is the turn's running total, so the new spend is the step since the last event.
    const delta = c.usd - prevUsd
    let over = false
    for (const inv of this.owning(meta)) {
      const updated = await this.d.store.addSpend(inv.id, delta)
      if (updated !== null && this.overCap(updated)) over = true
    }
    const key = `${c.chatId}\u0000${c.agent}\u0000${c.startedAt}`
    // The turn's end: nothing left to stop (and a stop now could hit the next turn the queue just started).
    if (c.endedAt !== undefined) {
      this.capStopped.delete(key)
      return
    }
    if (!over || this.capStopped.has(key)) return
    this.capStopped.add(key)
    try {
      await this.d.stopChat(c.chatId)
    } catch (err) {
      this.capStopped.delete(key) // the next cost event tries again
      throw err
    }
  }

  /** Whether any live invite covering this chat has spent its cap: no guest turn may start on it. */
  chatOverCap(chat: { id: string; invite?: string }): boolean {
    return this.owning(chat).some((i) => this.overCap(i))
  }

  overCap(inv: Invite): boolean {
    return inv.spendCapUsd !== null && inv.spentUsd >= inv.spendCapUsd
  }

  /** Every live invite whose scope covers this chat: each one's cap applies, so none may be skipped. */
  owning(chat: { id: string; invite?: string }): Invite[] {
    return this.d.store.list().filter((i) => inScope(i, chat))
  }

  // Ids are taken first: if the store's write fails after it marked them revoked, the guests are still cut off.
  private async revokeMatching(pred: (i: Invite) => boolean): Promise<void> {
    const hit = this.d.store.list().filter(pred)
    const ids = hit.map((i) => i.id)
    try {
      await this.d.store.revokeWhere(pred)
    } finally {
      // A new invite on the same chat starts clean: the old one's over-cap marks must not cover its turns.
      for (const i of hit) if (i.scope.kind === 'chat') this.forgetStops(i.scope.chatId)
      await this.end(ids)
    }
  }

  // Cuts the guests off first; stopping the chats they started is best effort and must not undo that.
  private async end(ids: string[]): Promise<void> {
    for (const id of ids) this.d.closeGuest(id)
    for (const id of ids) {
      let chats: string[] = []
      try {
        chats = await this.d.chatsOf(id)
      } catch {
        // nothing to stop
      }
      for (const chatId of chats) {
        this.forgetStops(chatId)
        await this.d.stopChat(chatId).catch(() => undefined)
      }
    }
  }

  private forgetStops(chatId: string): void {
    for (const k of this.capStopped) if (k.startsWith(`${chatId}\u0000`)) this.capStopped.delete(k)
  }

  private async scopeTitle(s: InviteScope): Promise<string | null> {
    if (s.kind === 'chat') return this.d.chatTitle(s.chatId)
    return (await this.d.agentExists(s.agent)) ? s.agent : null
  }

  private view(inv: Invite, title: string): InviteView {
    const { tokenHash: _hash, ...rest } = inv
    return { ...rest, title }
  }
}
