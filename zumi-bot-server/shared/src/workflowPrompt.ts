import type { ChatItem, ChatMeta } from './types'

// A workflow step's message: its input blocks, and whether a workflow sent it (the chat's boxes and the outline read both).

export type PromptPart = { kind: 'text'; text: string } | { kind: 'input'; from: string; text: string }

// Exactly the shape inputBlock writes. Material has every `</input` escaped, so the first `\n</input>` ends the block,
// and an opening tag inside material stays material.
const BLOCK_RE = /<input from="([^"\r\n]*)">\n([\s\S]*?)\n<\/input>/g

// Undoes escapeMaterial for the reader. Material that held a literal `<\/input` shows it as `</input`, a harmless slip.
const unescape = (s: string): string => s.replace(/<\\\/(input)/gi, '</$1')

export function promptParts(text: string): PromptPart[] {
  const parts: PromptPart[] = []
  const pushText = (s: string): void => {
    const t = s.trim()
    if (t !== '') parts.push({ kind: 'text', text: t })
  }
  let at = 0
  for (const m of text.matchAll(BLOCK_RE)) {
    pushText(text.slice(at, m.index))
    parts.push({ kind: 'input', from: m[1], text: unescape(m[2]) })
    at = m.index + m[0].length
  }
  if (at === 0) return [{ kind: 'text', text }]
  pushText(text.slice(at))
  return parts
}

/**
 * Whether a workflow sent a user message. A `workflowSent` item says so itself, in any chat (a Chat step posts into the
 * user's own chat), and wins. In a workflow's own chat items carry no sender, so the chat is read: the workflow made it
 * and sent its first message (`first`: this is the chat's first user message and the whole history is loaded), and every
 * later step message (a loop's revisit) holds an input block. A usage limit's `continue` reads as the user's.
 */
export function sentByWorkflow(
  item: Extract<ChatItem, { type: 'user' }>,
  chat: Pick<ChatMeta, 'workflow' | 'workflowTest'>,
  first: boolean
): boolean {
  if (item.workflowSent) return true
  if (item.from !== undefined) return false
  if (!chat.workflow && chat.workflowTest === undefined) return false
  return first || (!item.command && !item.todo && promptParts(item.text).some((p) => p.kind === 'input'))
}
