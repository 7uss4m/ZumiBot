import { chatSource } from '@zumibot/shared/privateChat'
import type { ChatStore } from '../store/chatStore'
import { catchUpInput, type CatchUpInput } from './catchUp'

export const CATCH_UP_CACHE_MAX = 200

export interface CatchUpDeps {
  store: Pick<ChatStore, 'get' | 'loadItems'>
  // Null: no answer (claude missing, a failure, the timeout, an abort); nothing is kept then, so a later open tries again.
  read(chatId: string, input: CatchUpInput, signal: AbortSignal): Promise<string | null>
}

/**
 * The one-line summary shown at a chat's New line (see docs/architecture/unread-and-archive.md). Made only when a chat
 * opens with a long unread part, and kept per chat, line position and last item, so other tabs and reopens never pay twice.
 */
export class CatchUps {
  private readonly lines = new Map<string, string>()
  private readonly pending = new Map<string, Promise<string | null>>()
  private readonly calls = new Set<AbortController>()
  private closed = false

  constructor(private readonly d: CatchUpDeps) {}

  /** The line for the items after `since`; null when that part is short, the chat is gone or no answer came. */
  async get(chatId: string, since: number): Promise<string | null> {
    if (this.closed) return null
    const meta = await this.d.store.get(chatId)
    if (!meta || chatSource(meta) === 'private') return null
    const input = catchUpInput(meta, await this.d.store.loadItems(chatId), since)
    if (!input || this.closed) return null
    const key = `${chatId}\n${since}\n${input.last}`
    const kept = this.lines.get(key)
    if (kept !== undefined) return kept || null
    // Two tabs opening the same chat share one call.
    const running = this.pending.get(key)
    if (running) return running
    const call = this.call(chatId, key, input)
    this.pending.set(key, call)
    return call
  }

  private async call(chatId: string, key: string, input: CatchUpInput): Promise<string | null> {
    const ctl = new AbortController()
    this.calls.add(ctl)
    try {
      const line = await this.d.read(chatId, input, ctl.signal)
      if (line === null || ctl.signal.aborted) return null
      this.lines.set(key, line)
      // Oldest first out: a Map keeps insertion order.
      if (this.lines.size > CATCH_UP_CACHE_MAX) this.lines.delete(this.lines.keys().next().value as string)
      return line || null
    } catch (err) {
      // Only the code: chat text must never reach a log.
      const code = (err as { code?: unknown } | null)?.code
      console.error('catch up failed:', chatId, typeof code === 'string' ? code : 'error')
      return null
    } finally {
      this.calls.delete(ctl)
      this.pending.delete(key)
    }
  }

  close(): void {
    this.closed = true
    for (const ctl of this.calls) ctl.abort()
    this.calls.clear()
  }
}
