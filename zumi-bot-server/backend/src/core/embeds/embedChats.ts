import { isPrivateChat } from '@zumibot/shared/privateChat'
import { EMBED_DEFAULTS, shortId, type Embed } from '@zumibot/shared/embeds'
import { isArchived } from '@zumibot/shared/archive'
import type { ChatMeta } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'

/** True for a website visitor's chat: the one mark every owner-only feature checks to refuse it. */
export const isEmbedChat = (meta: Pick<ChatMeta, 'embed'> | null | undefined): boolean => !!meta?.embed

export interface EmbedChatsDeps {
  store: Pick<ChatStore, 'create' | 'list' | 'get'>
  now(): number
}

const keyOf = (embedId: string, visitorId: string): string => `${embedId}:${visitorId}`

/** Finds or makes the one chat per (embed, visitor). A chat that is archived or idle past `idleMs` is not that visitor's any more. */
export class EmbedChats {
  /** `embedId:visitorId` -> chat id; rebuilt from the store on first use, kept up by `chatFor`. */
  private index: Map<string, string> | null = null
  private loading: Promise<Map<string, string>> | null = null
  // One at a time, so two first messages of a visitor never make two chats.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: EmbedChatsDeps) {}

  async chatFor(embed: Embed, visitorId: string): Promise<ChatMeta> {
    return (await this.open(embed, visitorId)).chat
  }

  /** As `chatFor`, and whether this call made the chat (the visitor's first message). */
  open(embed: Embed, visitorId: string): Promise<{ chat: ChatMeta; created: boolean }> {
    const run = this.queue.then(async () => {
      const found = await this.find(embed.id, visitorId)
      if (found) return { chat: found, created: false }
      const meta = await this.d.store.create(embed.agent, embed.folder, {
        title: `${embed.name} · visitor ${shortId(visitorId)}`,
        embed: { embedId: embed.id, visitorId }
      })
      ;(await this.loadIndex()).set(keyOf(embed.id, visitorId), meta.id)
      return { chat: meta, created: true }
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  /** The same match as `chatFor`, without ever creating. */
  async existing(embed: Embed, visitorId: string): Promise<ChatMeta | null> {
    await this.queue
    return this.find(embed.id, visitorId)
  }

  private alive(c: ChatMeta, embedId: string, visitorId: string): boolean {
    return (
      !isPrivateChat(c) &&
      c.embed?.embedId === embedId &&
      c.embed.visitorId === visitorId &&
      !isArchived(c) &&
      this.d.now() - c.updatedAt <= EMBED_DEFAULTS.idleMs
    )
  }

  private async find(embedId: string, visitorId: string): Promise<ChatMeta | null> {
    const index = await this.loadIndex()
    const key = keyOf(embedId, visitorId)
    const id = index.get(key)
    if (id === undefined) return null
    const hit = await this.d.store.get(id)
    if (hit && this.alive(hit, embedId, visitorId)) return hit
    // The indexed chat was archived, went idle or was deleted; an older one may still qualify (unarchived since).
    const next = (await this.d.store.list()).find((c) => this.alive(c, embedId, visitorId)) // newest first
    if (next) index.set(key, next.id)
    else index.delete(key)
    return next ?? null
  }

  private loadIndex(): Promise<Map<string, string>> {
    if (this.index) return Promise.resolve(this.index)
    this.loading ??= this.d.store
      .list()
      .then((all) => {
        const m = new Map<string, string>()
        for (const c of all) {
          // `list` is newest first, so the first live chat of a pair wins.
          if (!c.embed || isArchived(c)) continue
          const k = keyOf(c.embed.embedId, c.embed.visitorId)
          if (!m.has(k)) m.set(k, c.id)
        }
        return (this.index = m)
      })
      .catch((e: unknown) => {
        // A failed read must not stay cached, or one hiccup breaks every later call until restart.
        this.loading = null
        throw e
      })
    return this.loading
  }
}
