import type { ShiftReportCard, ShiftReportEntry } from '@zumibot/shared/inbox'
import { shiftChatIds, shiftHold, shiftOutcome, type ShiftOutcome } from '@zumibot/shared/nightShift'
import { agentAssignee, attemptsRunning, type TodoItem, type TodoPriority } from '@zumibot/shared/todos'
import type { ChatMeta, GitChanges, PrState } from '@zumibot/shared/types'
import { changesLabel } from './attempts'

export type ReportAction = 'approve' | 'retry' | 'reply' | 'answer' | 'compare' | 'open'

/** One card of a morning report, read from live state: the report is frozen only in its counts, never in its rows. */
export interface ReportRow {
  todoId: string
  title: string
  priority?: TodoPriority
  agent: string | null
  outcome: ShiftOutcome | 'unknown' // unknown: the board does not say (not loaded, or the card aged off its page)
  changes: string | null // "3 files · +40 −12"; null until diffs are given
  pr: { number: number; url: string; state: PrState } | null
  ci: 'passing' | 'failing' | 'pending' | null
  prLine: string | null // the sentence of a PR the fence refused
  actions: ReportAction[]
  chatId: string | null // the chat Open and the diff read
  attemptCount: number // the set's size, for an attempts card
  note: string | null // why a card could not start
}

export const GONE_TITLE = 'Card removed'
const UNKNOWN_TITLE = 'Card'

const ACTIONS: Partial<Record<ReportRow['outcome'], ReportAction[]>> = {
  review: ['approve', 'retry', 'reply'],
  blocked: ['answer'],
  failed: ['retry', 'open'],
  attempts: ['compare'],
  approval: ['open'],
  // Paused and waiting cards are not a result: Approve, Retry and Reply would act on work that is not finished.
  paused: ['open'],
  waiting: ['open']
}

/** A row read from the entry's own notes, for a card the board does not hold (or while it is not loaded). */
function fromEntry(c: ShiftReportCard): ReportRow {
  const base = {
    todoId: c.todoId,
    prLine: null,
    attemptCount: 0,
    note: null,
    agent: null,
    changes: null,
    pr: null,
    ci: null,
    actions: [],
    chatId: null
  }
  if (c.removed) return { ...base, title: GONE_TITLE, outcome: 'gone' }
  return { ...base, title: c.title ?? UNKNOWN_TITLE, outcome: c.done ? 'done' : 'unknown' }
}

/**
 * A row per card of the shift, in the shift's order. `items` is the board's cards, or null while it is not loaded: a card
 * the board lacks then reads from the entry's notes (the server says if it was removed or is Done), so only a removed
 * one is called "Card removed" and nothing live-dependent is offered. `diffs` (per chat id, from
 * `chats:gitChanges(id, 'base')`) fills `changes`; without it the label stays null.
 */
export function reportRows(
  e: ShiftReportEntry,
  items: ReadonlyMap<string, TodoItem> | null,
  chats: ReadonlyMap<string, ChatMeta>,
  approvals: Record<string, number>,
  diffs?: ReadonlyMap<string, GitChanges | null>
): ReportRow[] {
  return e.cards.map((c): ReportRow => {
    const item = items?.get(c.todoId)
    if (!item) return fromEntry(c)
    // The hub's report (docs/architecture/hub.md): its chats are the hub's, so the hub read the outcome; none opens here.
    const onHub = e.hub !== undefined
    const running = c.chatIds.some((id) => chats.get(id)?.inFlight === true)
    const outcome = onHub
      ? (c.outcome ?? 'unknown')
      : shiftOutcome(item, {
          running,
          approvals: c.chatIds.reduce((n, id) => n + (approvals[id] ?? 0), 0),
          skipped: c.skipped !== undefined,
          attemptsOpen: c.attempts && !running && attemptsRunning(item),
          ...shiftHold(shiftChatIds(item, c).map((id) => chats.get(id)))
        })
    if (outcome === 'gone') return fromEntry({ ...c, removed: true })
    const chatId = onHub ? null : (item.task?.chatId ?? c.chatIds[c.chatIds.length - 1] ?? null)
    const chatPr = chatId === null ? undefined : chats.get(chatId)?.pr
    const pr = chatPr ?? item.pr
    return {
      todoId: c.todoId,
      outcome,
      title: item.text,
      priority: item.priority,
      agent: item.task?.agent ?? agentAssignee(item),
      changes: diffs && chatId !== null && wantsDiff(outcome) ? changesLabel(diffs.get(chatId)) : null,
      pr: pr ? { number: pr.number, url: pr.url, state: pr.state } : null,
      ci: chatPr?.checks?.status ?? null,
      prLine: c.pr?.state === 'refused' ? (c.pr.line ?? null) : null,
      actions: (ACTIONS[outcome] ?? []).filter((a) => (a !== 'open' || chatId !== null) && (a !== 'compare' || !onHub)),
      chatId,
      attemptCount: item.attempts?.attempts.length ?? 0,
      note: c.skipped ?? null
    }
  })
}

/** Whether a row's diff is worth reading: a done, removed, skipped, paused, waiting or unknown card, and an attempts set, show none. */
export const wantsDiff = (o: ReportRow['outcome']): boolean =>
  o !== 'done' && o !== 'gone' && o !== 'skipped' && o !== 'unknown' && o !== 'attempts' && o !== 'paused' && o !== 'waiting'
