import { chatSource, isPrivateChat, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import type { GuestMark, ChatMeta, ChatPush, QuestionAnswers } from '@zumibot/shared/types'
import { turnKey, type TurnCost } from '@zumibot/shared/missionControl'
import { engineChatMode, runMode, type ServerMode } from '@zumibot/shared/chatRun'
import { chatEngine, engineCaps, spendCapRefusal, isLocalAgent } from '@zumibot/shared/engine'
import type { InviteCreate, InviteScope } from '@zumibot/shared/invite'
import { newScratchFolder } from '../core/chat/scratchFolder'
import type { AgentStore } from '../core/agents/agentStore'
import { InviteService } from '../core/invites/inviteService'
import { InviteStore } from '../core/invites/inviteStore'
import type { ChatStore } from '../core/store/chatStore'
import { createGuestHandlers } from '../rpc/handlers/guestHandlers'
import { createGuestHub } from '../rpc/guestHub'
import type { ConnHandlers } from '../rpc/hub'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'

const SWEEP_MS = 60 * 60_000
// A cost event can come twice a second per turn; the owner's list only needs to follow about once a second.
const SPEND_TELL_MS = 1000

export interface InvitesNeeds {
  chats: Pick<ChatStore, 'get' | 'list' | 'create' | 'update' | 'loadItems'>
  agents: Pick<AgentStore, 'list'>
  /** The OWNER's items feed: it holds the unfiltered lists, so a guest's answer finds cards the guest's own feed would drop. */
  feed: Pick<ItemsFeed, 'peek'>
  /** Late: ChatService, the task queue and `push` are built after this (they call the guest hub through `push`). */
  stopChat(chatId: string): Promise<void>
  sendGuestText(chatId: string, text: string, guest: GuestMark): Promise<void>
  answerQuestions(chatId: string, requestId: string, answers: QuestionAnswers | null, agent?: string): Promise<void>
  answerPlan(chatId: string, requestId: string, approve: boolean, feedback?: string, agent?: string): Promise<void>
  push(p: ChatPush): void
  /** The server's permission mode (a closure: app.ts reads it from wireProcesses, built after this). */
  serverMode(): ServerMode
}

/** Why a spend cap cannot hold for the chat's agent(s): an engine with no USD cost (ACP, Antigravity, a remote agent) never counts. */
export function capRefusalOf(agents: Parameters<typeof chatEngine>[1], chat: Parameters<typeof chatEngine>[0]): string | null {
  const names = chat.group ? chat.group.members : [chat.agentName]
  for (const name of names) {
    const engine = chatEngine(chat, agents, chat.group ? name : undefined)
    if (!engineCaps(engine).cost) return spendCapRefusal(engine, name)
  }
  return null
}

export const TURBO_REFUSAL = 'This agent runs tools without asking, so guests cannot use it'

/** Native Antigravity in `auto` (Turbo) runs every tool with no card: no guest may reach it. Read per send (the owner can switch modes). */
export function turboRefusalOf(
  agents: Parameters<typeof chatEngine>[1],
  chat: Parameters<typeof chatEngine>[0] & { permissionMode?: ChatMeta['permissionMode'] },
  server: ServerMode
): string | null {
  const names = chat.group ? chat.group.members : [chat.agentName]
  for (const name of names) {
    if (chatEngine(chat, agents, chat.group ? name : undefined) !== 'agy') continue
    // A room has no chat mode of its own: its members run the server's.
    if (runMode(server, chat.group ? undefined : engineChatMode('agy', chat)) === 'auto') return TURBO_REFUSAL
  }
  return null
}

/**
 * Scoped invites (docs/architecture/invites.md): the store (loaded now, fail closed), the service, the guest hub with the
 * guest RPC handlers, and an hourly sweep. The owner-facing service is wrapped so every change tells the owner's tabs.
 */
export async function wireInvites(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home' | 'broadcast' | 'undo'>, needs: InvitesNeeds) {
  const { chats } = needs
  const log = (line: string): void => console.error(line)
  const store = new InviteStore(ctx.dataDir, { log })
  try {
    await store.load()
  } catch {
    // EACCES, EISDIR: the file is there but unreadable. Run with no invites rather than fail the start (every link is off).
    log('invites: file was not readable, every invite is off')
  }
  const sweep = (): void => {
    store.sweep().catch(() => log('invites: sweep failed'))
  }
  sweep()
  const sweepTimer = setInterval(sweep, SWEEP_MS)
  sweepTimer.unref()

  // The guest hub reads its handlers per call, and they need the hub's own feed: filled right after.
  const guestHandlers: ConnHandlers = {}
  const guestHub = createGuestHub({
    handlers: guestHandlers,
    isValid: async (id) => store.get(id) !== null,
    invite: (id) => store.get(id),
    anyLive: () => store.list().length > 0,
    chatOf: async (id) => {
      const meta = await chats.get(id)
      return isPrivateChat(meta) ? null : meta
    },
    log
  })
  const service = new InviteService({
    store,
    mode: ctx.config.mode,
    chatTitle: async (id) => {
      const m = await chats.get(id)
      return m === null || isPrivateChat(m) ? null : m.title || 'Untitled chat'
    },
    agentExists: async (name) => (await needs.agents.list()).some((a) => a.name === name && a.error === null && !isLocalAgent(a)),
    closeGuest: (id) => guestHub.closeSession(id),
    stopChat: (id) => needs.stopChat(id),
    chatsOf: async (id) => (await chats.list()).filter((m) => m.invite === id).map((m) => m.id),
    chatMeta: (id) => chats.get(id)
  })

  const changed = (): void => ctx.broadcast({ event: 'invites:changed', payload: null })
  let tellTimer: NodeJS.Timeout | undefined
  let toldAt = 0
  const spendChanged = (): void => {
    const wait = toldAt + SPEND_TELL_MS - Date.now()
    if (wait <= 0) {
      toldAt = Date.now()
      changed()
    } else if (tellTimer === undefined) {
      // The last change of a burst still gets told, so the owner's list ends on the final figure.
      tellTimer = setTimeout(() => {
        tellTimer = undefined
        toldAt = Date.now()
        changed()
      }, wait)
      tellTimer.unref()
    }
  }

  Object.assign(
    guestHandlers,
    createGuestHandlers({
      invites: service,
      store,
      feed: guestHub.feed,
      chat: (id) => chats.get(id),
      loadItems: async (id) => {
        if (chatSource(await chats.get(id)) === 'private') return []
        const held = needs.feed.peek(id)
        return held !== null ? [...held] : chats.loadItems(id)
      },
      listChats: () => chats.list(),
      createChat: async (agent, invite): Promise<ChatMeta> => {
        // A scratch folder of its own, as a sidebar group's + makes one: the guest never picks or sees a folder.
        const made = await chats.create(agent, await newScratchFolder(ctx.home))
        const meta = await chats.update(made.id, { invite })
        needs.push({ chatId: meta.id, kind: 'meta', meta })
        return meta
      },
      capRefusal: async (chat) => capRefusalOf(await needs.agents.list(), chat),
      turboRefusal: async (chat) => turboRefusalOf(await needs.agents.list(), chat, needs.serverMode()),
      sendGuestText: (chatId, text, guest) => needs.sendGuestText(chatId, text, guest),
      stop: (id) => needs.stopChat(id),
      answerQuestions: (chatId, requestId, answers, agent) =>
        needs.answerQuestions(chatId, requestId, answers as QuestionAnswers | null, agent),
      answerPlan: (chatId, requestId, approve, feedback, agent) => needs.answerPlan(chatId, requestId, approve, feedback, agent)
    })
  )

  // The owner's view of the service: each change also tells every tab.
  const invites = {
    create: async (o: InviteCreate) => {
      if (o.scope.kind === 'chat' && isPrivateChat(await chats.get(o.scope.chatId)))
        throw new Error("Private chats can't be shared with a guest.")
      const r = await service.create(o)
      changed()
      return r
    },
    list: (scope?: InviteScope) => service.list(scope),
    revoke: async (id: string) => {
      try {
        await service.revoke(id)
      } finally {
        changed() // also when the write failed: the guests were cut off all the same
      }
    }
  }

  // The previous running total of each chat+agent's turn: TurnCost.usd grows through a turn, the service wants the step.
  const lastCost = new Map<string, { startedAt: number; usd: number }>()
  const turnCost = (c: TurnCost): void => {
    const key = turnKey(c.chatId, c.agent)
    const prev = lastCost.get(key)
    const prevUsd = prev !== undefined && prev.startedAt === c.startedAt ? prev.usd : 0
    if (c.endedAt !== undefined) lastCost.delete(key)
    else lastCost.set(key, { startedAt: c.startedAt, usd: c.usd })
    if (store.list().length === 0) return // no invite, no spend to count
    const before = store.list().reduce((n, i) => n + i.spentUsd, 0)
    service
      .turnCost(c, prevUsd)
      .then(() => {
        if (store.list().reduce((n, i) => n + i.spentUsd, 0) !== before) spendChanged()
      })
      // The line names no chat content: a failed stop or write only.
      .catch(() => log('invites: counting a turn cost failed'))
  }

  ctx.undo.push('invites', async () => {
    clearInterval(sweepTimer)
    if (tellTimer !== undefined) clearTimeout(tellTimer)
    guestHub.dispose()
  })

  return {
    inviteStore: store,
    guestHub,
    /** For the owner's RPC (invites:create|list|revoke). */
    invites,
    turnCost,
    /** True when a live invite covering the chat has spent its cap (the queue drops a waiting guest message then). */
    chatCapped: (chat: ChatMeta): boolean => service.chatOverCap(chat),
    /** What guest:send also refuses (Turbo, a cap that cannot count), read again by the queue when a waiting guest message starts. */
    guestRefusal: async (chat: ChatMeta): Promise<string | null> => {
      const agents = await needs.agents.list()
      const turbo = turboRefusalOf(agents, chat, needs.serverMode())
      if (turbo !== null) return turbo
      return service.owning(chat).some((i) => i.spendCapUsd !== null) ? capRefusalOf(agents, chat) : null
    },
    /** A deleted chat's invites end with it, caught: the log names the chat only. */
    chatRemoved: (chatId: string): void => {
      service.chatRemoved(chatId).then(changed, () => log(`revoking invites of a deleted chat failed: ${chatId}`))
    },
    /** An agent removed or renamed away: invites naming it reach nothing (or the wrong agent). */
    agentGone: async (name: string): Promise<void> => {
      try {
        await service.agentGone(name)
        changed()
      } catch {
        log('revoking invites of a gone agent failed')
      }
    },
    /** The agents that live agent-scoped invites name: the agents-folder watcher's removal pass reads these as remembered. */
    agents: (): string[] => store.list().flatMap((i) => (i.scope.kind === 'agent' ? [i.scope.agent] : []))
  }
}
