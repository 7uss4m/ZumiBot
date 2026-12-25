import { chatSource, privateTitle } from '@zumibot/shared/privateChat'
import type { ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'
import { titleInput, type ChatTitleInput } from './chatTitle'
import { skipsChat } from './replyOptions'

export interface ChatTitlesDeps {
  store: Pick<ChatStore, 'get' | 'loadItems' | 'patchInPlace'>
  push(p: ChatPush): void
  // The Settings switch: off stops only the automatic title; Rename with AI is asked for by hand.
  enabled(): Promise<boolean>
  // Null: no answer (claude missing, a failure, the timeout, an abort).
  name(chatId: string, input: ChatTitleInput, signal: AbortSignal): Promise<string | null>
}

/** Names a chat with Haiku: once after its first reply, and again on Rename with AI (see docs/architecture/ui.md). */
export class ChatTitles {
  private readonly calls = new Map<string, AbortController>()
  private closed = false

  constructor(private readonly d: ChatTitlesDeps) {}

  /** ChatService's onIdle: a chat still on its first-message title gets a named one. Never throws. */
  async idle(chatId: string): Promise<void> {
    try {
      // A call already out (a room's member went idle while another still runs) answers for this idle too.
      if (this.closed || this.calls.has(chatId)) return
      const meta = await this.d.store.get(chatId)
      if (meta && chatSource(meta) === 'private') {
        if (meta.titlePending) {
          const first = (await this.d.store.loadItems(chatId)).find((i) => i.type === 'user')
          const saved = await this.d.store.patchInPlace(chatId, () => ({
            title: privateTitle(first?.type === 'user' ? first.text : '') || 'New chat',
            titlePending: undefined
          }))
          if (saved) this.d.push({ chatId, kind: 'meta', meta: saved })
        }
        return
      }
      if (!(await this.d.enabled())) return
      if (!meta?.titlePending || skipsChat(meta)) return
      const input = titleInput(await this.d.store.loadItems(chatId))
      // Named after the first reply: before it there is only the message the placeholder already shows.
      // Checked again after the awaits: another idle may have started its call meanwhile, or the server stopped.
      if (!input || input.reply === '' || this.closed || this.calls.has(chatId)) return
      const ctl = new AbortController()
      this.calls.set(chatId, ctl)
      let title: string | null
      try {
        title = await this.d.name(chatId, input, ctl.signal)
      } finally {
        if (this.calls.get(chatId) === ctl) this.calls.delete(chatId)
      }
      if (ctl.signal.aborted) return
      // One try: a failure keeps the placeholder rather than paying again at every idle. A rename meanwhile wins.
      const saved = await this.d.store.patchInPlace(chatId, (cur) =>
        cur.titlePending ? (title === null ? { titlePending: undefined } : { title, titlePending: undefined }) : null
      )
      if (saved) this.d.push({ chatId, kind: 'meta', meta: saved })
    } catch (err) {
      // Only the code: an fs error names the data folder, and chat text must never reach a log.
      const code = (err as { code?: unknown } | null)?.code
      console.error('chat title failed:', chatId, typeof code === 'string' ? code : 'error')
    }
  }

  /** Rename with AI: names the chat from all it holds now, whatever its title. */
  async rename(chatId: string): Promise<ChatMeta | null> {
    if (this.closed) throw new Error('The server is stopping')
    const meta = await this.d.store.get(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    if (chatSource(meta) === 'private') return null
    const input = titleInput(await this.d.store.loadItems(chatId))
    if (!input) throw new Error('Nothing to name yet: send a message first')
    // The user's ask replaces an automatic call still out, so the two never race to the title.
    this.calls.get(chatId)?.abort()
    const ctl = new AbortController()
    this.calls.set(chatId, ctl)
    let title: string | null
    try {
      title = await this.d.name(chatId, input, ctl.signal)
    } finally {
      if (this.calls.get(chatId) === ctl) this.calls.delete(chatId)
    }
    if (title === null) throw new Error('Could not name the chat. Try again.')
    // Keeps updatedAt: a new title does not move the chat up the sidebar.
    const saved = await this.d.store.patchInPlace(chatId, () => ({ title, titlePending: undefined }))
    if (!saved) throw new Error(`Chat not found: ${chatId}`)
    this.d.push({ chatId, kind: 'meta', meta: saved })
    return saved
  }

  close(): void {
    this.closed = true
    for (const ctl of this.calls.values()) ctl.abort()
    this.calls.clear()
  }
}
