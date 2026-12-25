import { chatSource } from '@zumibot/shared/privateChat'
import type { ChatItem, ChatPush, PeerReplyAnswer } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'

/** What a held reply came to: the text to send (as edited), the owner's No, or a stop. */
export type HeldAnswer = { send: string } | { declined: true } | { stopped: true }

/** The fixed error for an answer to a reply that is not waiting (answered, stopped, or lost in a restart). */
export const REPLY_GONE = 'Already answered or gone'

type Reply = Extract<ChatItem, { type: 'peerReply' }>

export interface PeerRepliesDeps {
  store: Pick<ChatStore, 'get' | 'loadItems' | 'saveItems'>
  push(p: ChatPush): void
  /**
   * Takes the chat once no run is on it (the list below is then ours alone), or null when `signal` aborts first. `onStop`:
   * told when the chat is stopped. The result releases the chat.
   */
  claim(chatId: string, signal: AbortSignal, onStop: () => void): Promise<(() => void) | null>
  /** The chat's waiting count, by key; 0 forgets the key (ChatService.setRemotePending). */
  pending(chatId: string, key: string, n: number, agent: string): void
  now(): number
  newId(): string
}

interface Waiter {
  text: string
  settle(a: HeldAnswer): void
}

/**
 * Replies to another person's server, held for the owner's OK (docs/architecture/peer-asks.md). The reply is a pending
 * `peerReply` item in the asked chat and one waiting card in its count; the answer decides what the asker gets. The waiters
 * live in memory only, so after a restart a pending item cannot be answered: ChatStore.recoverInterrupted marks it declined.
 */
export class PeerReplies {
  private readonly waiters = new Map<string, Waiter>()

  constructor(private readonly d: PeerRepliesDeps) {}

  /** Adds the pending item and waits for `answer`, or for the signal or a stop of the chat. Rejects when it cannot be stored: nothing is sent then. */
  async hold(chatId: string, o: { to: string; text: string; agent: string; signal: AbortSignal }): Promise<HeldAnswer> {
    if (chatSource(await this.d.store.get(chatId)) === 'private') return { declined: true }
    let settle: (a: HeldAnswer) => void = () => {}
    const answered = new Promise<HeldAnswer>((resolve) => (settle = resolve))
    const release = await this.d.claim(chatId, o.signal, () => settle({ stopped: true }))
    if (!release) return { stopped: true }
    const id = this.d.newId()
    const key = `${chatId}:${id}`
    const onAbort = (): void => settle({ stopped: true })
    try {
      const item: Reply = { type: 'peerReply', id, ts: this.d.now(), to: o.to, text: o.text, state: 'pending', agent: o.agent }
      await this.write(chatId, (items) => [...items, item])
      // Registered after the write, so an answer can only name an item that is stored.
      this.waiters.set(key, { text: o.text, settle })
      this.d.pending(chatId, id, 1, o.agent)
      o.signal.addEventListener('abort', onAbort)
      if (o.signal.aborted) onAbort()
      const a = await answered
      this.waiters.delete(key)
      this.d.pending(chatId, id, 0, o.agent)
      const text = 'send' in a ? a.send : o.text
      const state = 'send' in a ? 'sent' : 'declined'
      // The owner has decided: a failed record of it must not turn their answer into a failure. The restart cleanup reads a pending item as declined.
      await this.write(chatId, (items) => items.map((i) => (i.type === 'peerReply' && i.id === id ? { ...i, state, text } : i))).catch(
        (err) =>
          // Never the reply's text or the error's message (it may name a path).
          console.error('held peer reply not recorded:', (err as { code?: unknown } | null)?.code ?? 'error')
      )
      return chatSource(await this.d.store.get(chatId)) === 'private' ? { declined: true } : a
    } finally {
      o.signal.removeEventListener('abort', onAbort)
      this.waiters.delete(key)
      this.d.pending(chatId, id, 0, o.agent)
      release()
    }
  }

  /** Answers a held reply. Throws REPLY_GONE for one that is not waiting, so a second press does nothing. */
  answer(chatId: string, itemId: string, a: PeerReplyAnswer): void {
    const key = `${chatId}:${itemId}`
    const w = this.waiters.get(key)
    if (!w) throw new Error(REPLY_GONE)
    // Taken out first: two presses at once settle one and refuse the other.
    this.waiters.delete(key)
    w.settle('send' in a ? { send: a.text ?? w.text } : { declined: true })
  }

  private async write(chatId: string, change: (items: ChatItem[]) => ChatItem[]): Promise<void> {
    const items = change(await this.d.store.loadItems(chatId))
    await this.d.store.saveItems(chatId, items)
    this.d.push({ chatId, kind: 'items', items: [...items], clearStreaming: false })
  }
}
