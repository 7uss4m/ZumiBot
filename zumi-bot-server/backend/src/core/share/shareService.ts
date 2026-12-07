import type { ShareCreate, ShareLink } from '@zumibot/shared/share'
import type { ShareStore } from './shareStore'

export interface ShareDeps {
  store: Pick<ShareStore, 'create' | 'list' | 'revoke' | 'revokeChat'>
  /** The export's web page (`renderExportPage`); null when the chat or the reply is gone. */
  render(chatId: string, o: Omit<ShareCreate, 'ttl'>): Promise<{ html: string; title: string } | null>
}

/** Share links (docs/architecture/chat-export.md): the export page frozen at a private link until it expires or is revoked. */
export class ShareService {
  constructor(private readonly d: ShareDeps) {}

  async create(chatId: string, o: ShareCreate): Promise<ShareLink> {
    const page = await this.d.render(chatId, { item: o.item, steps: o.steps, timeZone: o.timeZone })
    if (page === null) throw new Error(o.item === null ? 'This chat no longer exists' : 'That reply is no longer in this chat')
    return this.d.store.create({ chatId, item: o.item, steps: o.steps, title: page.title, ttl: o.ttl, html: page.html })
  }

  list(chatId: string): ShareLink[] {
    return this.d.store.list(chatId)
  }

  async revoke(id: string): Promise<void> {
    await this.d.store.revoke(id)
  }

  revokeChat(chatId: string): Promise<number> {
    return this.d.store.revokeChat(chatId)
  }
}
