import { randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import type { AgentStore } from '../core/agents/agentStore'
import type { ChatService } from '../core/chat/chatService'
import type { ReadMarks } from '../core/chat/readMarks'
import { EmbedAdmin, isPrivateFolder } from '../core/embeds/embedAdmin'
import { CLAUDE_TOOLS, resolveEmbedRun, type EmbedRunSpec } from '../core/embeds/embedRun'
import { EmbedService } from '../core/embeds/embedService'
import { EmbedStore } from '../core/embeds/embedStore'
import { HumanMode } from '../core/embeds/humanMode'
import { fileGuardCommand } from '../core/isolation/fileGuard'
import type { EmbedNotice, NotifyService } from '../core/notify/notifyService'
import type { HookRuntime } from '../core/isolation/sandboxSettings'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { UsageService } from '../core/usage/usageService'
import type { VaultStore } from '../core/vault/vaultStore'
import { scrubOutbound } from '../core/channels/channelScrub'
import { clientIp as guardClientIp } from '../auth/guard'
import { embedTestHttp } from '../devEnv'
import { createEmbedHandler } from '../http/embed'
import { archivePatch } from '@zumibot/shared/archive'
import type { ChatPush } from '@zumibot/shared/types'
import type { WiringContext } from './context'

export const EMBEDS_FILE = 'embeds.json'

export interface EmbedsNeeds {
  chats: Pick<ChatService, 'send' | 'stop' | 'stopForEmbedCap' | 'addUserItems'>
  store: Pick<ChatStore, 'create' | 'list' | 'get' | 'loadItems' | 'patchInPlace'>
  usage: Pick<UsageService, 'chatsSpend' | 'noteEmbedChat'>
  /** Tells the owner (Needs you) of what a visitor or a cap did; wireNotify's service. */
  notify: Pick<NotifyService, 'embedNotice'>
  /** Marks a chat unread when a visitor wrote in a chat the owner answers; wireNotify's read marks. */
  reads: Pick<ReadMarks, 'visitorWrote'>
  settings: Pick<SettingsStore, 'timeZone'>
  vault: Pick<VaultStore, 'secrets'>
  agents: Pick<AgentStore, 'list' | 'inlineOf'>
  /** Every chat push (wireNotify's `onPush`); the service listens only while a visitor's stream is open. */
  onPush(fn: (p: ChatPush) => void): () => void
  /** Tells every tab (and the push listeners) a chat changed: wireNotify's `push`. */
  push(p: ChatPush): void
  /** How the file guard hook starts (wiring/isolation.ts `resolveFileHook`), or null when this build lacks it. */
  fileHook(): HookRuntime | null
  /** The caller's address; sign-in's by default. */
  clientIp?(req: IncomingMessage): string
}

/** What the agents sync calls so embeds follow an agent's file (agentsSync.ts). */
export interface EmbedAgentHooks {
  rename(from: string, to: string): Promise<void>
  /** The agent files are gone: their embeds go off until another agent is chosen. */
  removed(names: string[]): Promise<void>
  /** Agents the embeds still depend on, for the sync's check for agents deleted while the server was off. */
  agents(): string[]
}

/** `pk_` and 22 url-safe characters (128 bits). */
const newKey = (): string => `pk_${randomBytes(16).toString('base64url')}`

/** What `clientIp` gives for a request that came with no usable visitor address: the proxy's own, or nothing. */
const unproxiedIp = (ip: string): boolean => ip === '127.0.0.1' || ip === '::ffff:127.0.0.1' || ip === 'unknown'

/**
 * Notes whether the latest public embed request carried a visitor address. Behind a proxy that does not append X-Forwarded-For
 * every visitor looks like the proxy and shares one per-IP limit: Settings warns (`noProxyIp`).
 */
export function watchProxy(clientIp: (req: IncomingMessage) => string = guardClientIp) {
  let last = false
  return {
    ipOf: (req: IncomingMessage): string => {
      const ip = clientIp(req)
      last = unproxiedIp(ip)
      return ip
    },
    unproxied: (): boolean => last
  }
}

/**
 * Website embeds (docs/architecture/website-embed.md): the store (`embeds.json`), the visitor service, the owner's admin, the public
 * HTTP handler, and the run spec ChatService runs a visitor's turn on. One of each per process. Loads the file now.
 */
export async function wireEmbeds(
  ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home' | 'claudeDir' | 'keyDir' | 'now' | 'undo'>,
  needs: EmbedsNeeds
) {
  const { config, dataDir } = ctx
  const store = new EmbedStore({ file: join(dataDir, EMBEDS_FILE), now: ctx.now, newId: randomUUID, randomKey: newKey })
  await store.load()

  // The day the caps follow is the user's zone (else this machine's, as the spend caps): read through, cached for the sync reads.
  const fallbackZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  let zone = fallbackZone
  const refreshZone = (): Promise<void> =>
    needs.settings.timeZone().then(
      (z) => void (zone = z ?? fallbackZone),
      () => undefined
    )
  await refreshZone()

  const tell = (notice: EmbedNotice, e: { id: string; name: string }, chatId: string | null): void =>
    needs.notify.embedNotice({ notice, embedId: e.id, embedName: e.name, chatId })

  const service = new EmbedService({
    store,
    chatStore: needs.store,
    chats: {
      // `handBack` is send's last parameter (after the thirteen the chat's own paths use and the guest mark, which a visitor never has).
      send: (id, text, messageId, handBack) =>
        needs.chats.send(
          id,
          text,
          [],
          undefined,
          messageId,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          handBack
        ),
      addUserItems: (id, items) => needs.chats.addUserItems(id, items),
      stopForCap: (id) => needs.chats.stopForEmbedCap(id)
    },
    usage: {
      spentSince: (ids, from) => needs.usage.chatsSpend(ids, from),
      noteChat: (id, embedId) => needs.usage.noteEmbedChat(id, embedId)
    },
    onPush: needs.onPush,
    scrub: (text) => scrubOutbound(text, needs.vault.secrets()),
    timeZone: () => {
      void refreshZone()
      return zone
    },
    agentLook: async (name) => {
      const a = (await needs.agents.list()).find((x) => x.name === name)
      return a ? { color: a.color, icon: a.icon } : null
    },
    // What the owner is told; the title carries the embed's name, never a visitor's words.
    chatStarted: (e, chat) => tell('new', e, chat.id),
    humanAsked: (e, chat) => tell('human', e, chat.id),
    humanMessage: (e, chat) => {
      // No agent turn will answer it, so it is unread like a reply (the reads never reject).
      void needs.reads.visitorWrote(chat.id)
      tell('message', e, chat.id)
    },
    capHit: (e, scope) => tell(scope === 'embed' ? 'cap' : 'visitorCap', e, null),
    now: ctx.now,
    newId: randomUUID
  })
  ctx.undo.push('embeds', async () => service.close())

  // The owner's jump-in (docs/architecture/website-embed.md): drives the service's lane, stops the running turn, stores the replies.
  const human = new HumanMode({
    store: needs.store,
    chats: { stop: (id) => needs.chats.stop(id), addUserItems: (id, items) => needs.chats.addUserItems(id, items) },
    lane: service,
    push: needs.push,
    now: ctx.now,
    newId: randomUUID
  })

  const paths = { home: ctx.home, dataDir, keyDir: ctx.keyDir, claudeDir: ctx.claudeDir }
  const proxy = watchProxy(needs.clientIp)
  const admin = new EmbedAdmin({
    store,
    service,
    chats: {
      ofEmbed: async (embedId) => (await needs.store.list()).filter((c) => c.embed?.embedId === embedId).map((c) => c.id),
      archive: async (chatId) => {
        needs.chats.stop(chatId) // a turn running now ends; nothing is left to read its card
        // The same stamp the owner's archive makes (chats:archive); not refused for a running turn, which was just stopped.
        const meta = await needs.store.patchInPlace(chatId, (cur) => archivePatch(cur, true, ctx.now()))
        if (meta) needs.push({ chatId, kind: 'meta', meta })
      }
    },
    agents: needs.agents,
    mode: config.mode,
    origin: () => config.origin,
    httpLocalhost: () => embedTestHttp(),
    noProxyIp: proxy.unproxied,
    paths
  })

  // Given in both modes: Local answers 404 on every embed route itself, so no embed path ever falls through to the sign-in gate's page.
  const handler = createEmbedHandler({ service, mode: config.mode, clientIp: proxy.ipOf, webDir: config.webDir })

  /**
   * ChatService's spec for a visitor's turn, built fresh each turn from the chat's embed: null (the turn is refused) when the embed
   * is gone, off or lost its agent, or its folder is gone. A build without the file guard throws, so a turn never runs unguarded.
   */
  const embedRun = async (chatId: string): Promise<EmbedRunSpec | null> => {
    const meta = await needs.store.get(chatId)
    const embed = meta?.embed ? store.get(meta.embed.embedId) : null
    if (!embed || !embed.enabled || embed.agentMissing) return null
    const hook = needs.fileHook()
    if (hook === null) throw new Error('This server build has no file guard')
    // The agent file as it is now: the run gets it inline (`--agents`), since no settings source is read.
    const definition = await needs.agents.inlineOf(embed.agent)
    if (definition === null) return null
    const spec = await resolveEmbedRun(embed, {
      definition,
      origin: embed.origins.join(', '),
      guardCommand: (roots) => fileGuardCommand(hook, roots),
      allTools: CLAUDE_TOOLS
    })
    // The save's folder check again, on the real path: a link may point elsewhere now, and embeds.json may come from another host.
    if (spec === null || (await isPrivateFolder(spec.folder, paths))) return null
    return spec
  }

  const agentHooks: EmbedAgentHooks = {
    rename: async (from, to) => void (await store.renameAgent(from, to)),
    removed: async (names) => {
      for (const n of names) await store.markAgentMissing(n)
    },
    // An embed already off for a missing agent is not asked about again: it would be written again on every agents change.
    agents: () => [
      ...new Set(
        store
          .list()
          .filter((e) => !e.agentMissing)
          .map((e) => e.agent)
      )
    ]
  }

  return { store, service, human, admin, handler, embedRun, agentHooks }
}
