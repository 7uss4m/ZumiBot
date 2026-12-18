import type { Routine, RoutineRun, WatchVerdict } from '@zumibot/shared/routines'
import { REMEMBER_FAIL_OFF, readSeen } from '@zumibot/shared/remembering'
import { WATCH_FAIL_STREAK, readVerdict } from '@zumibot/shared/watches'
import type { ProbeEnd } from '../btw/sideQuestions'
import type { RoutineStore } from './routineStore'

/** What the visible turn after a quiet run says; `none` = the run ends silently. */
export type QuietTurn = 'none' | 'changed' | 'done' | 'approval' | 'failing'

export interface QuietOutcome {
  status: 'done' | 'failed' | 'skipped'
  verdict: WatchVerdict
  summary?: string
  turn: QuietTurn
  switchOff: boolean
  error?: string
}

/**
 * What a finished probe means for its run. `failStreak`: the failed checks just before this one (`failStreakOf`). Pure; the runner acts on
 * it. A run that posts a turn stays open until that turn settles, so `status` is final only for turn `none`.
 */
export function quietOutcome(end: ProbeEnd, failStreak: number, remembered = false): QuietOutcome {
  // The probe was stopped at a request nothing covers: explicit watches ask in chat, remembered threads stay silent.
  if (end.toolsUnavailable) {
    return { status: 'failed', verdict: 'approval', turn: 'none', switchOff: false, error: 'This engine cannot use tools in a quiet check' }
  }
  if (end.needsApproval) {
    if (remembered) return failure(end.error ?? 'Needs approval', failStreak, true)
    return { status: 'done', verdict: 'approval', turn: 'approval', switchOff: false }
  }
  // By the flag, never by the text: an error that mentions a limit is still an error.
  if (end.limited === true) {
    return { status: 'skipped', verdict: 'unclear', turn: 'none', switchOff: false, ...(end.error ? { error: end.error } : {}) }
  }
  if (!end.ok) return failure(end.error ?? 'The check failed', failStreak, remembered)
  const read = readVerdict(remembered ? readSeen(end.answer, 0).answer : end.answer)
  if (read.verdict === 'unclear') return failure('The check ended without a verdict', failStreak, remembered)
  return {
    status: 'done',
    verdict: read.verdict,
    ...(read.summary ? { summary: read.summary } : {}),
    turn: remembered || read.verdict === 'same' ? 'none' : read.verdict,
    switchOff: read.verdict === 'done'
  }
}

function failure(error: string, failStreak: number, remembered: boolean): QuietOutcome {
  if (remembered) {
    return {
      status: 'failed',
      verdict: 'unclear',
      turn: 'none',
      switchOff: failStreak + 1 >= REMEMBER_FAIL_OFF,
      error
    }
  }
  return {
    status: 'failed',
    verdict: 'unclear',
    // Once per streak: the run after the turn's own sees a longer streak and stays silent until a check succeeds.
    turn: failStreak + 1 === WATCH_FAIL_STREAK ? 'failing' : 'none',
    switchOff: false,
    error
  }
}

/**
 * Failed checks in a row, newest first (the run being decided, still open, is `exceptId`): runs whose verdict is `unclear`,
 * which a pre-probe failure also gets. A run that posted the failing turn counts too, so the turn comes once per streak
 * (`failure`: exactly at the second). Only a successful verdict (same, changed, done, approval) ends the streak. Runs that
 * were no check (a skip, no verdict) are passed over.
 */
export function failStreakOf(runs: RoutineRun[], exceptId: string): number {
  let n = 0
  for (const r of runs) {
    if (r.id === exceptId || r.status === 'skipped') continue
    if (r.verdict === undefined) continue
    if (r.verdict !== 'unclear') break
    n++
  }
  return n
}

/** The newest finding the next check compares with: its summary, and the day it was made in the routine's time zone. */
export function lastFinding(runs: RoutineRun[], timeZone: string): { at: string; summary: string } | null {
  const r = runs.find((x) => x.summary)
  if (!r?.summary) return null
  return { at: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(r.startedAt), summary: r.summary }
}

/** A routine off, with no next run (as a watch's end leaves it). */
export const switchedOff = (r: Routine): Routine => ({ ...r, enabled: false, nextRunAt: null })

/** The chat is gone: every routine that posts into it is switched off. Returns how many pointed at it. */
export async function switchOffForChat(store: RoutineStore, chatId: string): Promise<number> {
  let count = 0
  for (const r of await store.list()) {
    if (r.target.kind !== 'chat' || r.target.chatId !== chatId) continue
    count++
    await store.update(r.id, (cur) => (cur.enabled || cur.nextRunAt !== null ? switchedOff(cur) : null))
  }
  return count
}
