// The summary at quiet hours' end, built from what is still unhandled now (not from a queue): pure, so the rules are tested alone.
import type { NotifyToggles } from '@zumibot/shared/notify'
import type { RoutineRun } from '@zumibot/shared/routines'
import { unanswered, type TodoItem } from '@zumibot/shared/todos'
import type { UnreadMark } from '@zumibot/shared/types'
import { isUnread } from '@zumibot/shared/unread'

export interface QuietChat {
  id: string
  title: string
  replyAt?: number
  seenAt?: number
  mark?: UnreadMark
  muted?: true
  workflow?: unknown
  asked?: unknown
  routineErrored: boolean // its routine's last run failed: the live path reports that as routine-failed, not a reply
}

export interface QuietInput {
  window: { start: number; end: number }
  waiting: { chatId: string; since: number }[] // pending approvals + asking, live, plus card questions from to-do cards
  chats: QuietChat[]
  inShift: (chatId: string) => boolean
  // Chats of a shift whose report was filed from the window's start on: no longer inShift, but the report speaks for them.
  filedShiftChats: ReadonlySet<string>
  reports: { id: string; at: number }[] // filed reports still new in the Inbox (isNewReportEntry)
  toggles: Pick<NotifyToggles, 'waiting' | 'replied' | 'nightShift'>
}

export interface QuietSummary {
  waiting: number
  replies: number
  report: string | null
  target: { chatId: string } | { report: string } | null
}

const inside = (w: QuietInput['window'], at: number): boolean => at >= w.start && at < w.end

/** Null when every count is zero (after the toggles): nothing is sent. */
export function buildQuietSummary(i: QuietInput): QuietSummary | null {
  const shiftChat = (id: string): boolean => i.inShift(id) || i.filedShiftChats.has(id)
  const byId = new Map(i.chats.map((c) => [c.id, c] as const))
  // A chat removed, muted or in a shift since it rose is not news; a chat listed twice counts once, from its oldest.
  const waitingSince = new Map<string, number>()
  for (const w of i.waiting) {
    const c = byId.get(w.chatId)
    if (!c || c.muted || shiftChat(c.id)) continue
    waitingSince.set(c.id, Math.min(waitingSince.get(c.id) ?? Infinity, w.since))
  }
  // The live path's rules: a workflow step, an asked chat or a failed routine run never notify as a reply.
  const replies = i.chats.filter(
    (c) =>
      c.replyAt !== undefined &&
      inside(i.window, c.replyAt) &&
      isUnread(c) &&
      !c.muted &&
      !shiftChat(c.id) &&
      c.workflow === undefined &&
      c.asked === undefined &&
      !c.routineErrored &&
      !waitingSince.has(c.id)
  )
  // Filed after the end, a report was pushed live; before the start, it was told then.
  const report = i.reports.filter((r) => inside(i.window, r.at)).sort((a, b) => b.at - a.at)[0]

  const waiting = i.toggles.waiting ? [...waitingSince].sort((a, b) => a[1] - b[1]) : []
  const replied = i.toggles.replied ? [...replies].sort((a, b) => b.replyAt! - a.replyAt!) : []
  const reportId = i.toggles.nightShift && report ? report.id : null
  if (waiting.length === 0 && replied.length === 0 && reportId === null) return null
  const target: QuietSummary['target'] =
    waiting.length > 0 ? { chatId: waiting[0][0] } : reportId !== null ? { report: reportId } : { chatId: replied[0].id }
  return { waiting: waiting.length, replies: replied.length, report: reportId, target }
}

/** "2 waiting · 3 replies · Night Shift report ready", zero parts left out; joined like the shift's headline. */
export function quietBody(s: QuietSummary): string {
  const parts: string[] = []
  if (s.waiting > 0) parts.push(`${s.waiting} waiting`)
  if (s.replies > 0) parts.push(`${s.replies} ${s.replies === 1 ? 'reply' : 'replies'}`)
  if (s.report !== null) parts.push('Night Shift report ready')
  return parts.join(' · ')
}

/** Task chats whose live card has questions the user has not answered, from the oldest: what `asking` held before a restart. */
export function cardQuestionChats(items: readonly TodoItem[]): { chatId: string; since: number }[] {
  const out: { chatId: string; since: number }[] = []
  for (const i of items) {
    if (i.removed !== null || i.done !== null || !i.task) continue
    const open = unanswered(i)
    if (open.length > 0) out.push({ chatId: i.task.chatId, since: Math.min(...open.map((q) => q.at)) })
  }
  return out
}

/**
 * Whether a chat's last turn was a routine run that failed (the live path told that as routine-failed, not a reply): its
 * routine's newest run in the chat failed, and no reply landed after it ended. Runs carry no cause, so a run failed at its
 * start counts too; it left no reply to count anyway.
 */
export function routineErrored(runs: Record<string, readonly RoutineRun[]>): (c: { id: string; replyAt?: number }) => boolean {
  const latest = new Map<string, RoutineRun>()
  for (const list of Object.values(runs))
    for (const r of list) {
      if (r.chatId === null) continue
      const prev = latest.get(r.chatId)
      if (!prev || r.startedAt > prev.startedAt) latest.set(r.chatId, r)
    }
  return (c) => {
    const r = latest.get(c.id)
    if (!r || r.status !== 'failed') return false
    return c.replyAt === undefined || r.endedAt === undefined || c.replyAt <= r.endedAt
  }
}
