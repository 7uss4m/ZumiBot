import { EMBED_COPY, type VisitorItem } from '@zumibot/shared/embeds'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'

/** True while the chat's agent turn runs: the caller passes it to `visitorItems` so the half-done turn stays hidden. */
export const turnRunning = (meta: Pick<ChatMeta, 'inFlight'>): boolean => meta.inFlight

// Visitor-safe lines the server wrote itself into an error item; any other error text may hold a path or a stack.
const OWN_COPY: ReadonlySet<string> = new Set([EMBED_COPY.timeout, EMBED_COPY.cap])

/**
 * What a website visitor may see of their chat: their own messages, Support-team replies, and the agent's final text of
 * each turn (a turn = the agent items between one visitor message and the next; every text block is its own `assistant`
 * item, so the texts after the turn's last tool call are the answer and the text before it is narration). Nothing else.
 * A Support reply sent while the agent works does not split the turn; it is shown in place. The agent's text passes `scrub`
 * (the vault's values); a Support reply is the owner's own words and goes out as written.
 * `running`: the last turn is still going, so its agent items are hidden and the widget shows "typing" instead.
 */
export function visitorItems(items: ChatItem[], scrub: (t: string) => string, running = false): VisitorItem[] {
  const out: VisitorItem[] = []
  let turn: ChatItem[] = []
  const flush = (hide: boolean): void => {
    out.push(...turnItems(turn, scrub, hide))
    turn = []
  }
  for (const it of items) {
    if (it.type === 'user' && it.by !== 'support') {
      flush(false)
      out.push({ id: it.id, role: 'visitor', text: it.text, at: it.ts })
    } else turn.push(it)
  }
  flush(running)
  return out
}

function turnItems(turn: ChatItem[], scrub: (t: string) => string, running: boolean): VisitorItem[] {
  // A turn the owner stopped (to jump in) ended mid-thought: what it said so far is no answer, and nobody should read it as one.
  const cut = turn.some((it) => it.type === 'notice' && (it.kind === 'stopped' || it.kind === 'interrupted'))
  const hide = running || cut
  let lastTool = -1
  turn.forEach((it, i) => {
    if (it.type === 'tool') lastTool = i
  })
  const out: VisitorItem[] = []
  turn.forEach((it, i) => {
    // The owner wrote a support reply themselves, so it goes out as written (no vault scrub); the agent's text is scrubbed.
    if (it.type === 'user') out.push({ id: it.id, role: 'support', text: it.text, at: it.ts })
    else if (hide) return
    else if (it.type === 'assistant' && i > lastTool && it.text.trim() !== '')
      out.push({ id: it.id, role: 'agent', text: scrub(it.text), at: it.ts })
    else if (it.type === 'error')
      out.push({ id: it.id, role: 'agent', text: OWN_COPY.has(it.text) ? it.text : EMBED_COPY.error, at: it.ts })
  })
  return out
}
