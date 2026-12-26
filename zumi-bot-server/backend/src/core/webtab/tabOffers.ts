import type { TabOffer } from '@zumibot/shared/webTab'
export type BoundTabOffer = TabOffer & { connId: string }
// Only used offers end at idle; queued messages retain their own binding.
export class TabOffers {
  private readonly chats = new Map<string, Map<string, { tab: BoundTabOffer; used: boolean }>>()
  offer(chatId: string, messageId: string, tab: BoundTabOffer): void {
    let messages = this.chats.get(chatId)
    if (!messages) this.chats.set(chatId, (messages = new Map()))
    if (messages.has(messageId)) throw new Error('Tab already offered')
    messages.set(messageId, { tab: { ...tab }, used: false })
  }
  take(chatId: string, messageId: string): BoundTabOffer | null {
    const entry = this.chats.get(chatId)?.get(messageId)
    if (!entry) return null
    entry.used = true
    return { ...entry.tab }
  }
  drop(chatId: string, messageId: string): void {
    const messages = this.chats.get(chatId)
    messages?.delete(messageId)
    if (!messages?.size) this.chats.delete(chatId)
  }
  idle(chatId: string): void {
    for (const [id, entry] of this.chats.get(chatId) ?? []) if (entry.used) this.drop(chatId, id)
  }
  dropConnection(connId: string): void {
    for (const [chatId, messages] of this.chats) for (const [id, entry] of messages) if (entry.tab.connId === connId) this.drop(chatId, id)
  }
}
