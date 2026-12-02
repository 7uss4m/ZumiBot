import { join } from 'node:path'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import { BrowserShots } from '../core/browser/browserShots'
import type { ChatService } from '../core/chat/chatService'
import { PickService, type PickServiceDeps } from '../core/picks/pickService'
import { PickStore } from '../core/picks/pickStore'
import type { ChatStore } from '../core/store/chatStore'
import type { VaultStore } from '../core/vault/vaultStore'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'

export interface PicksNeeds {
  chats: ChatStore
  files: AttachmentStore
  feed: ItemsFeed
  vault: Pick<VaultStore, 'secrets'>
  // Late: the browser manager records picks through this service, and the service reads the manager back.
  browser: PickServiceDeps['browser']
  // Late: built further down; only asked once a pick is made, after the server listens.
  chatService: () => Pick<ChatService, 'isRunning'>
}

/** Agent screenshots and picked elements (docs/architecture/browser.md). */
export function wirePicks(ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'now' | 'undo'>, needs: PicksNeeds) {
  const { chats, files, feed } = needs
  // Screenshots an agent kept for itself; removed with the chat, never synced.
  const browserShots = new BrowserShots(join(ctx.dataDir, 'browser-shots'))
  // Picked elements share the shots' root, so removing a chat's shots removes its picks.json too.
  const picks = new PickService({
    store: new PickStore(join(ctx.dataDir, 'browser-shots')),
    shots: browserShots,
    attachments: files,
    browser: needs.browser,
    items: async (chatId) => (await feed.snapshot(chatId, () => chats.loadItems(chatId))).items,
    running: (chatId) => needs.chatService().isRunning(chatId),
    broadcast: (chatId) => ctx.broadcast({ event: 'picks:changed', payload: { chatId } }),
    // A chat deleted while the user picked gets no folder back from a late pick.
    chatExists: async (chatId) => (await chats.get(chatId)) !== null,
    // The frozen block is scrubbed again at send: a secret saved after the pick was taken is still kept out of the prompt.
    secrets: () => needs.vault.secrets(),
    now: () => ctx.now()
  })
  // A shot waiting on the browser ends with the server.
  ctx.undo.push('picks', async () => picks.close())
  return { browserShots, picks }
}
