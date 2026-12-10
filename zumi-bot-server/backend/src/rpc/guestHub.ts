import type { WebSocket } from 'ws'
import { guestPush, inScope, isLive, type Invite } from '@zumibot/shared/invite'
import type { GuestWire } from '@zumibot/shared/rpc'
import type { ChatPush } from '@zumibot/shared/types'
import { createHub, type ConnHandlers } from './hub'
import { createItemsFeed, type ItemsFeed } from './itemsFeed'

export interface GuestHub {
  attach(ws: WebSocket, inviteId: string): void
  /** The only way an event reaches a guest: the raw push, before the owner's feed numbers it. */
  publishChat(p: ChatPush): Promise<void>
  closeSession(inviteId: string): void
  /** The guests' own items feed: its lists are the filtered ones, numbered apart from the owner's. */
  feed: ItemsFeed
  // Shutdown, as on the main hub: new calls are refused, and every socket gets this close code (1001 so guests reconnect).
  drain(): void
  closeAll(code: number): void
  dispose(): void
}

/**
 * A second hub for /guest/ws. It has no owner handlers and no broadcast: a guest socket only gets `guest:push` for a chat
 * its invite's scope covers, mapped through guestPush so nothing owner-only leaves the server.
 */
export function createGuestHub(o: {
  handlers: ConnHandlers
  isValid(inviteId: string): Promise<boolean>
  invite(id: string): Invite | null
  /** Whether any invite is live. Without one nobody can connect, so the owner's pushes cost nothing here. Default: yes. */
  anyLive?(): boolean
  chatOf(chatId: string): Promise<{ id: string; invite?: string } | null>
  pingMs?: number
  closeGraceMs?: number
  log?(line: string): void
}): GuestHub {
  const log = o.log ?? ((line: string) => console.error(line))
  const feed = createItemsFeed()
  const byInvite = new Map<string, Set<string>>()
  const inviteOf = new Map<string, string>()

  const hub = createHub(
    {}, // empty: no owner method is reachable from a guest socket
    {
      pingMs: o.pingMs,
      closeGraceMs: o.closeGraceMs,
      isValid: o.isValid,
      connHandlers: o.handlers,
      onDisconnect(connId) {
        const id = inviteOf.get(connId)
        inviteOf.delete(connId)
        if (id === undefined) return
        const set = byInvite.get(id)
        set?.delete(connId)
        if (set?.size === 0) byInvite.delete(id)
      }
    }
  )

  async function deliver(p: ChatPush): Promise<void> {
    const gp = guestPush(p)
    if (gp === null) return
    let chat
    try {
      chat = await o.chatOf(p.chatId)
    } catch {
      log('guests: chat lookup failed') // no chat content in the line
      return
    }
    if (!chat) return
    // Numbered for every chat that gets this far, listeners or not: a guest connecting later builds on the held list.
    const payload = (gp.kind === 'items' ? feed.wire(gp) : gp) as GuestWire
    const now = Date.now()
    for (const [inviteId, conns] of byInvite) {
      const inv = o.invite(inviteId)
      // isLive: an expired invite stops at once, not at the next ping.
      if (!inv || !isLive(inv, now) || !inScope(inv, chat)) continue
      for (const connId of conns) hub.sendTo(connId, { event: 'guest:push', payload })
    }
  }

  // One at a time: feed.wire numbers pushes in the order it sees them, and chatOf awaits.
  let tail: Promise<void> = Promise.resolve()

  return {
    attach(ws, inviteId) {
      const connId = hub.attach(ws, inviteId)
      inviteOf.set(connId, inviteId)
      let set = byInvite.get(inviteId)
      if (!set) byInvite.set(inviteId, (set = new Set()))
      set.add(connId)
    },
    publishChat(p) {
      // No live invite and no socket: no guest can see this list, so none is numbered or held (a new invite loads it afresh).
      if (byInvite.size === 0 && o.anyLive?.() === false) {
        feed.forget(p.chatId)
        return Promise.resolve()
      }
      // Nobody connected: only an items push still has to be numbered (see deliver), so skip the lookup for the rest.
      if (byInvite.size === 0 && p.kind !== 'items') return Promise.resolve()
      const run = tail.then(() => deliver(p))
      tail = run.catch(() => {}) // a failed lookup drops that push only
      return run.catch(() => {})
    },
    closeSession(inviteId) {
      byInvite.delete(inviteId)
      hub.closeSession(inviteId)
    },
    feed,
    drain: () => hub.drain(),
    closeAll: (code) => hub.closeAll(code),
    dispose() {
      hub.closeSession('all')
      hub.dispose()
    }
  }
}
