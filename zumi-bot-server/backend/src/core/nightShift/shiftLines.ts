import type { ShiftReportEntry } from '@zumibot/shared/inbox'
import { shiftChatIds, shiftHold, shiftOutcome, type ShiftLine, type ShiftOutcome } from '@zumibot/shared/nightShift'
import { agentAssignee, attemptsRunning, type TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta, GitChanges } from '@zumibot/shared/types'

// The cards of a filed report that need the user, as a channel shows them: read from the live card and its chat when the
// report is sent, since the report itself is frozen only in its counts. Nothing the agent wrote, no review summary, no paths.

export interface ShiftLineDeps {
  items(): Promise<TodoItem[]>
  chat(id: string): Promise<ChatMeta | null>
  isRunning(chatId: string): boolean
  pending(): Record<string, number>
  /** The chat's changes since its base; a throw or null reads as no diff. */
  changes(chatId: string): Promise<GitChanges | null>
  /** Vault values out of a title, as chat titles already go. */
  scrub(text: string): string
}

/** What a channel lists, paused and waiting ones as a line without buttons: the rest (done, running, waiting for approval, skipped, gone) needs nothing from the phone. */
const LISTED: ReadonlySet<ShiftOutcome> = new Set(['review', 'failed', 'blocked', 'attempts', 'paused', 'waiting'])
const WANTS_DIFF: ReadonlySet<ShiftOutcome> = new Set(['review', 'failed', 'blocked'])

/** "3 files · +40 −12", or null when nothing changed or the list could not be read. */
function changesText(c: GitChanges | null): string | null {
  if (!c) return null
  const files = c.files.length + c.more
  if (files === 0) return null
  let added = 0
  let removed = 0
  for (const f of c.files) {
    added += f.added ?? 0
    removed += f.removed ?? 0
  }
  const counts = [added > 0 ? `+${added}` : '', removed > 0 ? `−${removed}` : ''].filter(Boolean).join(' ')
  return `${files} ${files === 1 ? 'file' : 'files'}${counts === '' ? '' : ` · ${counts}`}`
}

export async function shiftLines(e: ShiftReportEntry, d: ShiftLineDeps): Promise<ShiftLine[]> {
  const items = new Map((await d.items()).map((i) => [i.id, i] as const))
  const pending = d.pending()
  const out = await Promise.all(
    e.cards.map(async (c): Promise<ShiftLine | null> => {
      const item = items.get(c.todoId)
      if (!item) return null
      const running = c.chatIds.some((id) => d.isRunning(id))
      const hold = shiftHold(await Promise.all(shiftChatIds(item, c).map((id) => d.chat(id).catch(() => null))))
      const outcome = shiftOutcome(item, {
        running,
        approvals: c.chatIds.reduce((n, id) => n + (pending[id] ?? 0), 0),
        skipped: c.skipped !== undefined,
        attemptsOpen: c.attempts && !running && attemptsRunning(item),
        ...hold
      })
      if (!LISTED.has(outcome)) return null
      const chatId = item.task?.chatId ?? c.chatIds[c.chatIds.length - 1] ?? null
      const chat = chatId === null ? null : await d.chat(chatId).catch(() => null)
      const pr = chat?.pr ?? item.pr
      const changes =
        chatId !== null && WANTS_DIFF.has(outcome) ? changesText(await d.changes(chatId).catch(() => null)) : null
      return {
        todoId: c.todoId,
        title: d.scrub(item.text),
        ...(item.priority ? { priority: item.priority } : {}),
        agent: item.task?.agent ?? agentAssignee(item),
        changes,
        prUrl: pr?.url ?? null,
        ci: chat?.pr?.checks?.status ?? null,
        outcome
      }
    })
  )
  return out.filter((l): l is ShiftLine => l !== null)
}
