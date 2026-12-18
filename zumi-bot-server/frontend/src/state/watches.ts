import { quietOf, type Routine, type RoutineRun, type WatchVerdict } from '@zumibot/shared/routines'
import { wallClock, zonedToUtc } from '@zumibot/shared/schedule'
import type { WorkflowRunStatus, WorkflowsSnapshot } from '@zumibot/shared/workflows'

/** One quiet routine aimed at a chat: what its "Watching" menu lists (docs/architecture/routines.md). */
export interface WatchRow {
  /** A quiet routine, or a watch workflow (a watch with follow-up steps). */
  kind: 'routine' | 'workflow'
  id: string
  name: string
  timeZone: string
  nextRunAt: number | null
  endsAt: number | null
  /** What the newest check that reached a verdict decided; null before any did (and always for a workflow). */
  last: WatchVerdict | null
  /** A watch workflow's newest run status; null before any run (and always for a routine). */
  lastRun: WorkflowRunStatus | null
  /** Set on a thread the note-taker remembered on its own; since = when it was made. */
  remembered?: { subject: string; since: number }
}

const VERDICT_LABELS: Record<WatchVerdict, string> = {
  same: 'No change',
  changed: 'Changed',
  done: 'Goal met',
  approval: 'Needed approval',
  unclear: 'Unclear'
}
export const verdictLabel = (v: WatchVerdict): string => VERDICT_LABELS[v]

/** The routines that watch `chatId`: enabled, quiet, aimed at that chat. The soonest next check first, none last. */
export function chatWatches(routines: readonly Routine[], runs: Readonly<Record<string, RoutineRun[]>>, chatId: string): WatchRow[] {
  return routines
    .filter((r) => r.enabled && quietOf(r) && r.target.kind === 'chat' && r.target.chatId === chatId)
    .map((r) => {
      let newest: RoutineRun | undefined
      for (const run of runs[r.id] ?? []) if (run.verdict !== undefined && (!newest || run.startedAt > newest.startedAt)) newest = run
      return {
        kind: 'routine' as const,
        id: r.id,
        name: r.name,
        timeZone: r.timeZone,
        nextRunAt: r.nextRunAt,
        endsAt: r.endsAt ?? null,
        last: newest?.verdict ?? null,
        lastRun: null,
        ...(r.watch?.remembered ? { remembered: { subject: r.watch.remembered.subject, since: r.watch.createdAt } } : {})
      }
    })
    .sort(bySoonest)
}

const bySoonest = (a: WatchRow, b: WatchRow): number => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity)

/** The quiet routines and the watch workflows made in `chatId` that are on, the soonest next check first. */
export function allChatWatches(
  routines: readonly Routine[],
  runs: Readonly<Record<string, RoutineRun[]>>,
  workflows: WorkflowsSnapshot | null,
  chatId: string
): WatchRow[] {
  const flows: WatchRow[] = (workflows?.workflows ?? [])
    .filter((w) => w.enabled && w.watch?.chatId === chatId)
    .map((w) => {
      let newest: { startedAt: number; status: WorkflowRunStatus } | undefined
      for (const run of workflows?.runs[w.id] ?? []) if (!newest || run.startedAt > newest.startedAt) newest = run
      return {
        kind: 'workflow' as const,
        id: w.id,
        name: w.name,
        timeZone: w.timeZone,
        nextRunAt: w.nextRunAt,
        endsAt: w.endsAt ?? null,
        last: null,
        lastRun: newest?.status ?? null
      }
    })
  return [...chatWatches(routines, runs, chatId), ...flows].sort(bySoonest)
}

/** The Ends date input's `YYYY-MM-DD` for a stored end, in the routine's zone; '' = no end. */
export const endsAtToDay = (endsAt: number | null, timeZone: string): string => {
  if (endsAt === null) return ''
  const w = wallClock(endsAt, timeZone)
  return `${String(w.year).padStart(4, '0')}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`
}

/** A picked day ends at 23:59 that day in the routine's zone, so the last day still runs; empty or broken = no end. */
export function dayToEndsAt(day: string, timeZone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return null
  return zonedToUtc(+m[1], +m[2], +m[3], 23, 59, timeZone)
}

/** `ends Dec 19`, the day in the routine's zone. */
export const endsText = (endsAt: number, timeZone: string): string =>
  `ends ${new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(endsAt)}`

const MINUTE = 60_000

/** `9h`, `25m` or `2d`; a run under a minute away still reads 1m. */
export function untilLabel(ms: number): string {
  if (ms < 60 * MINUTE) return `${Math.max(1, Math.ceil(ms / MINUTE))}m`
  if (ms < 48 * 60 * MINUTE) return `${Math.floor(ms / (60 * MINUTE))}h`
  return `${Math.floor(ms / (24 * 60 * MINUTE))}d`
}

/** `next in 2h`; `no next check` when none is set. */
export const nextText = (nextRunAt: number | null, now: number): string =>
  nextRunAt === null ? 'no next check' : `next in ${untilLabel(Math.max(0, nextRunAt - now))}`

/** `since Mar 4 · next check Tue` for a remembered row, days in the routine's zone. */
export function rememberedFacts(w: WatchRow): string {
  const fmt = (o: Intl.DateTimeFormatOptions, ms: number): string =>
    new Intl.DateTimeFormat('en-US', { timeZone: w.timeZone, ...o }).format(ms)
  const parts = [`since ${fmt({ month: 'short', day: 'numeric' }, w.remembered?.since ?? 0)}`]
  if (w.nextRunAt !== null) parts.push(`next check ${fmt({ weekday: 'short' }, w.nextRunAt)}`)
  return parts.join(' · ')
}
