import { isPrivateChat } from '@zumibot/shared/privateChat'
import { forGuest, GUEST_CHATS_MAX, inScope, type GuestChat, type GuestMe, type Invite } from '@zumibot/shared/invite'
import { PLAN_TOOL } from '@zumibot/shared/plans'
import { QUESTION_TOOL } from '@zumibot/shared/questions'
import type { ChatItem, ChatMeta, ItemsPage } from '@zumibot/shared/types'
import type { InviteService } from '../../core/invites/inviteService'
import type { InviteStore } from '../../core/invites/inviteStore'
import { bool, str } from '../args'
import type { ConnInfo, ConnHandlers } from '../hub'
import type { ItemsFeed } from '../itemsFeed'
import { questionAnswers } from './chatsHandlers'

export interface GuestHandlerDeps {
  invites: InviteService
  store: InviteStore
  /** The guests' own feed (GuestHub.feed): its lists are the filtered ones. */
  feed: ItemsFeed
  chat(id: string): Promise<ChatMeta | null>
  /** The chat's items as the owner's view holds them (the held list while it runs, else the stored one). */
  loadItems(id: string): Promise<ChatItem[]>
  listChats(): Promise<ChatMeta[]>
  /** A chat of the invite's agent in a scratch folder, with meta.invite set. */
  createChat(agent: string, invite: string): Promise<ChatMeta>
  /** Why a spend cap cannot hold for this chat's agent(s) (an engine that reports no USD cost), or null. Asked only for a capped invite. */
  capRefusal?(chat: Pick<ChatMeta, 'agentName' | 'group' | 'engine'>): Promise<string | null>
  /** Why a guest cannot use this chat's agent(s) now (native Antigravity in Turbo runs tools with no card), or null. Read at send time: the owner may switch modes. */
  turboRefusal?(chat: Pick<ChatMeta, 'agentName' | 'group' | 'engine' | 'permissionMode'>): Promise<string | null>
  sendGuestText(chatId: string, text: string, guest: { name: string; invite: string }): Promise<void>
  stop(chatId: string): Promise<void>
  /** `agent`: the card's agent, which tells a room's turns apart when two reuse a request id. */
  answerQuestions(chatId: string, requestId: string, answers: unknown, agent?: string): Promise<void>
  answerPlan(chatId: string, requestId: string, approve: boolean, feedback?: string, agent?: string): Promise<void>
}

export const GUEST_TEXT_MAX = 20_000

// One text for a missing chat and one outside the scope: a guest cannot probe for ids.
const NOT_FOUND = 'Not found'
const ENDED = 'This invite has ended'
const CAP_TEXT = 'This invite reached its spend cap'
// A guest's message would end the owner's Pause (the queue treats any non-routine message as the user's own): refused instead.
const PAUSED_TEXT = 'The owner paused this chat'

const optional = (v: unknown, what: string): string | undefined => (v === undefined || v === null ? undefined : str(v, what))

function toGuestChat(m: ChatMeta): GuestChat {
  return { id: m.id, title: m.title, running: m.inFlight, paused: m.pause !== undefined, updatedAt: m.updatedAt }
}

/**
 * The only RPC methods a guest socket can call. Each one starts from the connection's invite (its session key), so a
 * guest never names who it is, and checks the chat against that invite's scope before touching it.
 */
export function createGuestHandlers(d: GuestHandlerDeps): ConnHandlers {
  const invite = (conn: ConnInfo): Invite => {
    const inv = d.store.get(conn.sessionKey)
    if (inv === null) throw new Error(ENDED)
    return inv
  }

  const scoped = async (conn: ConnInfo, chatId: unknown): Promise<{ inv: Invite; meta: ChatMeta }> => {
    const inv = invite(conn)
    const id = str(chatId, 'chatId')
    const meta = await d.chat(id)
    if (meta === null || isPrivateChat(meta) || !inScope(inv, meta)) throw new Error(NOT_FOUND)
    return { inv, meta }
  }

  // The pending question or plan card of the chat with this request id: what a guest may answer, and whose turn it belongs to.
  // Pending only: two turns (a room's members) can reuse a CLI request id, and a card already answered is not a target.
  const card = async (chatId: string, requestId: string, tool: string): Promise<ChatItem & { type: 'approval' }> => {
    const found = (await d.loadItems(chatId)).find(
      (i) => i.type === 'approval' && i.id === requestId && i.toolName === tool && i.status === 'pending'
    )
    if (found?.type !== 'approval') throw new Error(NOT_FOUND)
    return found
  }

  // New chats of an invite are counted and created one at a time, or two at once could both take the last place.
  const creating = new Map<string, Promise<unknown>>()
  const serial = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const out = (creating.get(key) ?? Promise.resolve()).then(run)
    const tail = out.catch(() => {})
    creating.set(key, tail)
    void tail.then(() => {
      if (creating.get(key) === tail) creating.delete(key)
    })
    return out
  }

  return {
    'guest:me': async (conn): Promise<GuestMe> => {
      const inv = invite(conn)
      const title = inv.scope.kind === 'agent' ? inv.scope.agent : ((await scoped(conn, inv.scope.chatId)).meta.title ?? '')
      return { guestName: inv.guestName, scope: inv.scope.kind, title, expiresAt: inv.expiresAt, allowPlans: inv.allowPlans }
    },

    'guest:chats': async (conn): Promise<GuestChat[]> => {
      const inv = invite(conn)
      if (inv.scope.kind === 'chat') {
        const m = await d.chat(inv.scope.chatId)
        return m === null || isPrivateChat(m) ? [] : [toGuestChat(m)]
      }
      return (await d.listChats())
        .filter((m) => !isPrivateChat(m) && inScope(inv, m))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(toGuestChat)
    },

    'guest:newChat': async (conn): Promise<GuestChat> => {
      const inv = invite(conn)
      if (inv.scope.kind !== 'agent') throw new Error('Not allowed')
      const agent = inv.scope.agent
      if (d.invites.overCap(inv)) throw new Error(CAP_TEXT)
      const turbo = await d.turboRefusal?.({ agentName: agent })
      if (turbo) throw new Error(turbo)
      if (inv.spendCapUsd !== null) {
        const refused = await d.capRefusal?.({ agentName: agent })
        if (refused) throw new Error(refused)
      }
      return serial(inv.id, async () => {
        const own = (await d.listChats()).filter((m) => !isPrivateChat(m) && inScope(inv, m))
        if (own.length >= GUEST_CHATS_MAX) throw new Error(`This invite can start at most ${GUEST_CHATS_MAX} chats`)
        return toGuestChat(await d.createChat(agent, inv.id))
      })
    },

    'guest:items': async (conn, chatId, before, until): Promise<ItemsPage> => {
      const { meta } = await scoped(conn, chatId)
      // The feed holds the filtered list, so a later push and every page build on what the guest may see.
      const load = async (): Promise<ChatItem[]> => (await d.loadItems(meta.id)).flatMap((i) => forGuest(i) ?? [])
      return d.feed.page(meta.id, load, optional(before, 'before'), optional(until, 'until'))
    },

    // Everything past the chat id and the text is ignored: no attachments, picks, steer, reply or command from a guest.
    'guest:send': async (conn, chatId, text): Promise<void> => {
      const { inv, meta } = await scoped(conn, chatId)
      const body = str(text, 'text')
      if (body.trim() === '') throw new Error('text must not be empty')
      if (body.length > GUEST_TEXT_MAX) throw new Error('text is too long')
      if (meta.pause !== undefined) throw new Error(PAUSED_TEXT)
      // Every invite that covers the chat counts: another invite's cap can stop this chat too.
      if (d.invites.chatOverCap(meta)) throw new Error(CAP_TEXT)
      const turbo = await d.turboRefusal?.(meta)
      if (turbo) throw new Error(turbo)
      // A cap that cannot count (no USD cost from the agent's engine) would let the guest spend without limit: refused.
      if (d.invites.owning(meta).some((i) => i.spendCapUsd !== null)) {
        const refused = await d.capRefusal?.(meta)
        if (refused) throw new Error(refused)
      }
      await d.sendGuestText(meta.id, body, { name: inv.guestName, invite: inv.id })
    },

    'guest:stop': async (conn, chatId): Promise<void> => {
      const { meta } = await scoped(conn, chatId)
      await d.stop(meta.id)
    },

    'guest:answerQuestions': async (conn, chatId, requestId, answers): Promise<void> => {
      const { meta } = await scoped(conn, chatId)
      const request = str(requestId, 'requestId')
      const given = questionAnswers(answers)
      const c = await card(meta.id, request, QUESTION_TOOL)
      await d.answerQuestions(meta.id, request, given, c.agent)
    },

    'guest:answerPlan': async (conn, chatId, requestId, approve, feedback): Promise<void> => {
      const { inv, meta } = await scoped(conn, chatId)
      if (!inv.allowPlans) throw new Error('The owner approves plans in this chat')
      const request = str(requestId, 'requestId')
      const yes = bool(approve, 'approve')
      const note = optional(feedback, 'feedback')
      const c = await card(meta.id, request, PLAN_TOOL)
      await d.answerPlan(meta.id, request, yes, note, c.agent)
    }
  }
}
