import { chatSource } from '@zumibot/shared/privateChat'
import { rewriteIssue } from '@zumibot/shared/rewrite'
import type { ChatStore } from '../store/chatStore'
import { rewriteContext, type RewriteInput } from './rewrite'

export interface RewriteDeps {
  store: Pick<ChatStore, 'get' | 'loadItems'>
  description(agent: string): Promise<string>
  // Null: no answer (claude missing, a failure, the timeout, an abort).
  read(chatId: string, input: RewriteInput, signal: AbortSignal): Promise<string | null>
}

/** The composer's Rewrite (see docs/architecture/ui.md). Nothing is stored or sent: the rewrite goes back to the box. */
export class Rewrites {
  private readonly calls = new Map<string, AbortController>()
  private closed = false

  constructor(private readonly d: RewriteDeps) {}

  async rewrite(chatId: string, draft: string): Promise<string | null> {
    const issue = rewriteIssue(draft)
    if (issue !== null) throw new Error(issue)
    if (this.closed) return null
    const meta = await this.d.store.get(chatId)
    if (!meta) throw new Error('No such chat')
    if (chatSource(meta) === 'private') return null
    const { agents, lastReply } = rewriteContext(meta, await this.d.store.loadItems(chatId))
    const input: RewriteInput = {
      agents: await Promise.all(agents.map(async (name) => ({ name, description: await this.d.description(name) }))),
      draft: draft.trim(),
      lastReply
    }
    if (this.closed) return null
    // A second press (another tab, an edited draft) supersedes the first: only the latest one is worth paying for.
    this.calls.get(chatId)?.abort()
    const ctl = new AbortController()
    this.calls.set(chatId, ctl)
    try {
      const out = await this.d.read(chatId, input, ctl.signal)
      return ctl.signal.aborted ? null : out
    } catch (err) {
      // Only the code: the draft must never reach a log.
      const code = (err as { code?: unknown } | null)?.code
      console.error('rewrite failed:', chatId, typeof code === 'string' ? code : 'error')
      return null
    } finally {
      if (this.calls.get(chatId) === ctl) this.calls.delete(chatId)
    }
  }

  close(): void {
    this.closed = true
    for (const ctl of this.calls.values()) ctl.abort()
    this.calls.clear()
  }
}
