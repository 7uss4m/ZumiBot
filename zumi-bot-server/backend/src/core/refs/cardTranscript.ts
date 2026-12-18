import { todosPath } from '@zumibot/shared/appPaths'
import { CHAT_READ_MAX } from '@zumibot/shared/automations'
import { commentFilesNote, liveComments, statusOf, TODO_STATUS_LABEL, type TodoItem } from '@zumibot/shared/todos'
import { cutLines } from '../chat/roomSummary'

const LINE_MAX = 20_000

// A closing tag inside notes or a comment could end the block early and pass the rest off as the caller's own words.
const defang = (s: string): string => s.replace(/<\/(card)(\s*)>/gi, '<\\/$1$2>')

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s)

const oneLine = (s: string): string => defang(s.replace(/\s+/g, ' ').trim())

// The reader is an agent, so the user is "user" in the text; only the Assignee line says "you", as the card does.
// A damaged file's time must not make toISOString throw.
const iso = (ms: number): string => (Number.isFinite(ms) ? new Date(ms).toISOString() : 'unknown')

const who = (by: string): string => (by === 'user' ? 'user' : `@${by}`)

/** A read-only text of a board card for an agent: one `<card id>` block that no note or comment can close, cut to `max`. */
export function cardTranscript(item: TodoItem, max = CHAT_READ_MAX, cardUrl: (id: string) => string = todosPath): string {
  const id = item.id.replace(/[^A-Za-z0-9-]/g, '')
  const head = [
    `<card id="${id}">`,
    `Title: ${clip(oneLine(item.text), 200)}`,
    `Link: ${cardUrl(id)}`,
    `Status: ${TODO_STATUS_LABEL[statusOf(item)]}`,
    `Assignee: ${item.assignee === 'user' ? 'you' : item.assignee ? `@${oneLine(item.assignee)}` : 'nobody'}`,
    `Created: ${iso(item.from.at)}`,
    `Updated: ${iso(item.updatedAt)}`,
    `Created by: ${who(item.addedBy)}${item.from.chatId ? ` (chat ${item.from.chatId.replace(/[^A-Za-z0-9-]/g, '')})` : ' (on the board)'}`
  ]
  if (item.task) head.push(`Task chat: /chat/${item.task.chatId.replace(/[^A-Za-z0-9-]/g, '')}`)
  if (item.attempts && item.attempts.attempts.length > 0) {
    const tries = item.attempts.attempts.map((a) => `${a.n}: @${oneLine(a.agent)} /chat/${a.chatId.replace(/[^A-Za-z0-9-]/g, '')}`)
    head.push(`Attempt chats: ${clip(tries.join(', '), 2000)}`)
  }
  if (item.pr) head.push(`PR: #${item.pr.number} ${oneLine(item.pr.url)} (${item.pr.state})`)
  // The snapshot is one text file: the card's files do not come along, only their names.
  if (item.files && item.files.length > 0) head.push(`Files not included: ${clip(item.files.map((f) => oneLine(f.name)).join(', '), 2000)}`)
  const top = head.join('\n')
  const close = '</card>'

  // The notes line always leads: cutLines keeps its first line, and that must never be the oldest comment.
  const notes = (item.description ?? '').trim()
  const lines: string[] = [notes ? `Notes:\n${defang(notes)}` : 'Notes: none']
  for (const q of item.questions ?? []) {
    const options = q.options.length > 0 ? ` (options: ${q.options.map(oneLine).join(' | ')})` : ''
    const answer = q.answer ? `answered: ${defang(q.answer.text)}` : 'not answered yet'
    lines.push(`question by ${who(q.by)}: ${defang(q.text)}${options} -> ${answer}`)
  }
  const all = item.comments ?? []
  for (const c of liveComments(item)) {
    const root = c.replyTo ? all.find((r) => r.id === c.replyTo) : undefined
    const tag = root ? `${who(c.by)}, reply to ${who(root.by)}` : who(c.by)
    const files = commentFilesNote(c)
    lines.push(`[${tag}] ${defang(c.text)}${files ? ` ${defang(files)}` : ''}`)
  }
  const capped = lines.map((l) => (l.length > LINE_MAX ? l.slice(0, LINE_MAX - 1) + '…' : l))
  // The notes stay; the newest lines fill the rest.
  const body = cutLines(capped, 0, Math.max(max - top.length - close.length - 2, 0), '…')
  return `${top}\n${body}\n${close}`
}
