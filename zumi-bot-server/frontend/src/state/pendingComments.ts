// Comments shown on a card before the server has them (TodoCard.tsx): posting can take a while, so the comment shows
// at once as sending, and stays as failed, with Retry, when the server refuses it.
import type { TodoComment } from '@zumibot/shared/todos'

export interface PendingComment {
  key: string
  text: string
  replyTo: string | null
  /** Staged image ids; the stored comment keeps the same ids, as committing moves a file without renaming it. */
  files: string[]
  /** The card's comment ids when it was sent: the stored copy is a new id, so an older comment never stands in for it. */
  known: ReadonlySet<string>
  /** `sent`: the server took it; it shows until its stored copy arrives, so it never blinks out between the two. */
  state: 'sending' | 'sent' | 'failed'
  error?: string
}

let seq = 0

export function newPending(
  text: string,
  replyTo: string | null,
  comments: readonly Pick<TodoComment, 'id'>[],
  files: string[] = []
): PendingComment {
  return { key: `pending-${++seq}`, text, replyTo, files, known: new Set(comments.map((c) => c.id)), state: 'sending' }
}

export const failPending = (list: readonly PendingComment[], key: string, error: string): PendingComment[] =>
  list.map((p) => (p.key === key ? { ...p, state: 'failed', error } : p))

export const retryPending = (list: readonly PendingComment[], key: string): PendingComment[] =>
  list.map((p) => (p.key === key ? { ...p, state: 'sending', error: undefined } : p))

export const sentPending = (list: readonly PendingComment[], key: string): PendingComment[] =>
  list.map((p) => (p.key === key ? { ...p, state: 'sent' } : p))

export const dropPending = (list: readonly PendingComment[], key: string): PendingComment[] => list.filter((p) => p.key !== key)

// The server stores a comment's text trimmed, with \r\n made \n.
const norm = (s: string): string => s.replace(/\r\n?/g, '\n').trim()
const sameFiles = (stored: Pick<TodoComment, 'files'>, ids: readonly string[]): boolean =>
  (stored.files ?? []).map((a) => a.id).join('\n') === ids.join('\n')
type Stored = Pick<TodoComment, 'id' | 'text' | 'by' | 'replyTo' | 'files'>

/**
 * The pending comments still to show: one whose stored copy has arrived (the push can beat the call's answer) is
 * hidden, each stored comment standing in for one pending comment at most.
 */
export function visiblePending(list: readonly PendingComment[], comments: readonly Stored[]): PendingComment[] {
  const used = new Set<string>()
  return list.filter((p) => {
    if (p.state === 'failed') return true
    const stored = comments.find(
      (c) =>
        !used.has(c.id) &&
        !p.known.has(c.id) &&
        c.by === 'user' &&
        (c.replyTo ?? null) === p.replyTo &&
        norm(c.text) === norm(p.text) &&
        sameFiles(c, p.files)
    )
    if (stored) used.add(stored.id)
    return stored === undefined
  })
}

/** The list without the sent comments whose stored copy has arrived: nothing is left to show for them. */
export function settledPending(list: readonly PendingComment[], comments: readonly Stored[]): PendingComment[] {
  const shown = new Set(visiblePending(list, comments).map((p) => p.key))
  return list.filter((p) => p.state !== 'sent' || shown.has(p.key))
}
