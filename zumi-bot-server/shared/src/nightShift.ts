// Night Shift (docs/architecture/night-shift.md): pure rules for the window, the queue, outcomes and the report headline.
import { isTimeZone, nextRun } from './schedule'
import { capUsd, parseSpendCap } from './spendCaps'
import type { ChatMeta } from './types'
import { ATTEMPTS_MIN, agentAssignee, priorityRank, statusOf, type TodoItem, type TodoPriority } from './todos'

export interface NightShiftSettings {
  enabled: boolean
  start: string // HH:MM local
  end: string // HH:MM local; earlier than start = across midnight
  nights: number[] // the weekdays a window starts on, 0 = Sunday
  maxAtOnce: number
  budgetUsd: number
  openPrs: boolean
  sendFailingChecks: boolean
}

export const DEFAULT_NIGHT_SHIFT: NightShiftSettings = {
  enabled: false,
  start: '01:00',
  end: '07:00',
  nights: [0, 1, 2, 3, 4, 5, 6],
  maxAtOnce: 2,
  budgetUsd: 20,
  openPrs: true,
  sendFailingChecks: true
}

export const CI_FIX_MAX = 2
export const SHIFTS_KEPT = 30
export const MAX_AT_ONCE_MAX = 10
export const REPORT_GRACE_MS = 30 * 60_000
export const AWAKE_LEAD_MS = 6 * 3_600_000
export const START_NOW_MS = 6 * 3_600_000
export const PR_GRACE_MS = 10 * 60_000

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
export const SKIP_TEXT = 'Night Shift skips this: assign an agent'

/** Settings from untrusted JSON: absent fields take the defaults; a string is the sentence that refuses the input. */
export function parseNightShiftSettings(v: unknown): NightShiftSettings | string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Night Shift settings must be an object.'
  const x = v as Record<string, unknown>
  const d = DEFAULT_NIGHT_SHIFT
  const flag = (k: 'enabled' | 'openPrs' | 'sendFailingChecks'): boolean | string =>
    x[k] === undefined ? d[k] : typeof x[k] === 'boolean' ? (x[k] as boolean) : `${k} must be true or false.`
  const enabled = flag('enabled'),
    openPrs = flag('openPrs'),
    sendFailingChecks = flag('sendFailingChecks')
  for (const f of [enabled, openPrs, sendFailingChecks]) if (typeof f === 'string') return f
  const start = x.start === undefined ? d.start : x.start
  const end = x.end === undefined ? d.end : x.end
  if (typeof start !== 'string' || !TIME.test(start)) return 'The start must be a time like 01:00.'
  if (typeof end !== 'string' || !TIME.test(end)) return 'The end must be a time like 07:00.'
  if (start === end) return 'The window needs a start and an end that differ.'
  const nights = x.nights === undefined ? d.nights : x.nights
  if (!Array.isArray(nights) || nights.length === 0 || !nights.every((n) => Number.isInteger(n) && n >= 0 && n <= 6)) {
    return 'Pick at least one night, Sunday (0) to Saturday (6).'
  }
  const maxAtOnce = x.maxAtOnce === undefined ? d.maxAtOnce : x.maxAtOnce
  if (typeof maxAtOnce !== 'number' || !Number.isInteger(maxAtOnce) || maxAtOnce < 1 || maxAtOnce > MAX_AT_ONCE_MAX) {
    return `At once must be a whole number from 1 to ${MAX_AT_ONCE_MAX}.`
  }
  const budgetUsd = x.budgetUsd === undefined ? d.budgetUsd : parseSpendCap(x.budgetUsd)
  if (budgetUsd === null) return 'The budget must be an amount above 0.'
  return {
    enabled: enabled as boolean,
    start,
    end,
    nights: [...new Set(nights as number[])].sort((a, b) => a - b),
    maxAtOnce,
    budgetUsd,
    openPrs: openPrs as boolean,
    sendFailingChecks: sendFailingChecks as boolean
  }
}

/** One card in a shift. `messageIds` (newest 20) let the caps' automated check find its messages after a restart. */
export interface ShiftCard {
  todoId: string
  startedAt: number
  chatIds: string[]
  attempts: boolean
  ciSends: number
  nudged: boolean
  messageIds: string[]
  skipped?: string // the sentence, when the start threw
  pr?: { state: 'opened' | 'pushed' | 'refused'; line?: string }
}

export interface ShiftSummary {
  review: number
  done: number
  blocked: number
  approval: number
  failed: number
  running: number
  attempts: number
  skipped: number
  notStarted: number
  paused: number // a chat paused (the budget's pause or the user's): no PR, no Approve
  waiting: number // a chat waiting on a usage limit: it continues by itself
}

export interface ShiftRecord {
  id: string
  startedAt: number
  endsAt: number
  endedAt: number | null
  budgetUsd: number
  limitUsd: number
  cards: ShiftCard[]
  capHitAt: number | null
  reportAt: number | null
  summary: ShiftSummary | null
  costUsd: number | null
  startedBy?: 'window' | 'now' // absent on records from before this field: read as 'window'
  archivedAt?: number
  deletedAt?: number
}

/** What the Night Shift panel shows: the switches, the open shift, tonight's queue (card ids) and when the next window opens. */
export interface NightShiftView {
  settings: NightShiftSettings
  active: ShiftRecord | null
  queue: string[]
  spentUsd: number | null
  nextStart: number | null
}

const DAY_MS = 24 * 3_600_000

/** The window that holds `now`, else null. A window belongs to the weekday it starts on; DST is nextRun's. */
export function currentWindow(s: NightShiftSettings, tz: string, now: number): { start: number; end: number } | null {
  if (!isTimeZone(tz)) return null
  const starts = { freq: 'daily', time: s.start, days: s.nights } as const
  let start: number | null = null
  let cursor = now - 2 * DAY_MS
  // Bounded: a daily schedule yields at most a few starts in 48 h.
  for (let i = 0; i < 10; i++) {
    const next = nextRun(starts, tz, cursor)
    if (next === null || next > now) break
    start = next
    cursor = next
  }
  if (start === null) return null
  const end = nextRun({ freq: 'daily', time: s.end, days: ALL_DAYS }, tz, start)
  return end !== null && now < end ? { start, end } : null
}

export function nextWindowStart(s: NightShiftSettings, tz: string, now: number): number | null {
  return nextRun({ freq: 'daily', time: s.start, days: s.nights }, tz, now)
}

/** Whether the machine should be kept awake: a shift is open, or a window is, or one starts within AWAKE_LEAD_MS. */
export function stayAwake(s: NightShiftSettings, tz: string, now: number, shiftOpen: boolean): boolean {
  if (shiftOpen) return true
  if (!s.enabled) return false
  if (currentWindow(s, tz, now)) return true
  const next = nextWindowStart(s, tz, now)
  return next !== null && now >= next - AWAKE_LEAD_MS
}

/** null when Night Shift can run the card; else the sentence the card shows. */
export function skipReason(i: TodoItem, givable: ReadonlySet<string>): string | null {
  // Night attempts replace the assignee, so a givable assignee must not rescue a bad attempts list.
  if (i.nightAttempts) {
    const { agents, folder } = i.nightAttempts
    return agents.length >= ATTEMPTS_MIN && folder && agents.every((n) => givable.has(n)) ? null : SKIP_TEXT
  }
  const a = agentAssignee(i)
  return a !== null && i.folder && givable.has(a) ? null : SKIP_TEXT
}

/** The cards a shift would start, in order: priority, then the longest-waiting. */
export function queuedCards(
  items: readonly TodoItem[],
  ctx: { inShift: ReadonlySet<string>; tripped: ReadonlySet<string>; givable: ReadonlySet<string> }
): TodoItem[] {
  return items
    .filter((i) => {
      if (i.removed !== null || i.done !== null || statusOf(i) !== 'new' || i.priority === undefined) return false
      if (skipReason(i, ctx.givable) !== null || ctx.inShift.has(i.id)) return false
      const agents = i.nightAttempts ? i.nightAttempts.agents : [agentAssignee(i)!]
      return !agents.some((n) => ctx.tripped.has(n))
    })
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.updatedAt - b.updatedAt)
}

/** How many of the shift's slots a card takes: one per attempt. */
export const slotsNeeded = (i: TodoItem): number => (i.nightAttempts ? i.nightAttempts.agents.length : 1)

export type ShiftOutcome = Exclude<keyof ShiftSummary, 'notStarted'> | 'gone'

export function shiftOutcome(
  i: TodoItem | undefined,
  o: { running: boolean; approvals: number; skipped: boolean; attemptsOpen: boolean; paused: boolean; waiting: boolean }
): ShiftOutcome {
  if (!i || i.removed !== null) return 'gone'
  if (o.skipped) return 'skipped'
  if (o.approvals > 0) return 'approval'
  // Done by hand wins over a pause or wait the chat still carries.
  if (statusOf(i) === 'done') return 'done'
  // A cap or hand pause ends the run as a good one and a usage-limit wait as a failed one: neither is a result to review.
  if (o.waiting) return 'waiting'
  if (o.paused) return 'paused'
  if (o.attemptsOpen) return 'attempts'
  if (o.running) return 'running'
  const s = statusOf(i)
  if (s === 'done') return 'done'
  if (s === 'review') return 'review'
  if (s === 'blocked') return 'blocked'
  return 'failed'
}

export function summarize(outcomes: ShiftOutcome[], notStarted: number): ShiftSummary {
  const out: ShiftSummary = {
    review: 0,
    done: 0,
    blocked: 0,
    approval: 0,
    failed: 0,
    running: 0,
    attempts: 0,
    skipped: 0,
    notStarted,
    paused: 0,
    waiting: 0
  }
  for (const o of outcomes) if (o !== 'gone') out[o]++
  return out
}

const HEADLINE_PARTS: [keyof ShiftSummary, string][] = [
  ['review', 'ready'],
  ['done', 'done'],
  ['blocked', 'blocked on questions'],
  ['approval', 'waiting for approval'],
  ['paused', 'paused at the budget'],
  ['waiting', 'waiting on a usage limit'],
  ['failed', 'failed'],
  ['running', 'still running'],
  ['attempts', 'attempts to compare'],
  ['skipped', "couldn't start"],
  ['notStarted', 'not started']
]

export function shiftHeadline(s: ShiftSummary, costUsd: number): string {
  const parts = HEADLINE_PARTS.filter(([k]) => (s[k] ?? 0) > 0).map(([k, w]) => `${s[k]} ${w}`)
  return [...(parts.length ? parts : ['Nothing finished']), capUsd(costUsd)].join(' · ')
}

/**
 * One card of the morning report as a channel shows it, read from the live card and its chat when the report is sent: no
 * review summary, no agent text, no paths; the title is already vault-scrubbed.
 */
export interface ShiftLine {
  todoId: string
  title: string
  priority?: TodoPriority
  agent: string | null
  changes: string | null // "3 files · +40 −12"
  prUrl: string | null
  ci: 'passing' | 'failing' | 'pending' | null
  outcome: ShiftOutcome
}

/**
 * Whether a PR may be opened for the card: only by a shift this install started, with `openPrs` on and Night Shift on, or
 * the shift started by hand (`startedBy` of its record: Start now works with the switch off, so its PRs do too).
 */
export function prFenceOpen(
  i: TodoItem,
  ownShiftIds: ReadonlySet<string>,
  s: NightShiftSettings,
  startedBy?: ShiftRecord['startedBy']
): boolean {
  return !!i.shift && ownShiftIds.has(i.shift.id) && s.openPrs && (s.enabled || startedBy === 'now')
}

/** Whether the card's task chat hears "nobody is watching" and the PR promise: its shift is the open one, and it runs unless Night Shift is off and the shift was not started by hand. */
export function shiftNoteOpen(i: TodoItem, open: Pick<ShiftRecord, 'id' | 'startedBy'> | null, s: NightShiftSettings): boolean {
  return !!i.shift && open !== null && i.shift.id === open.id && (s.enabled || open.startedBy === 'now')
}

/** The chats a card works in now: its running attempts, else its task chat, else the card's last. */
export function shiftChatIds(i: TodoItem, c: Pick<ShiftCard, 'chatIds'>): string[] {
  if (i.attempts && i.attempts.winner === undefined) return i.attempts.attempts.map((a) => a.chatId)
  return i.task ? [i.task.chatId] : c.chatIds.slice(-1)
}

/** A card's chats paused or waiting on a usage limit. Only the card's current chats count, not an older try's. */
export function shiftHold(metas: readonly (Pick<ChatMeta, 'pause' | 'resume'> | null | undefined)[]): {
  paused: boolean
  waiting: boolean
} {
  return { paused: metas.some((m) => m?.pause !== undefined), waiting: metas.some((m) => m?.resume !== undefined) }
}

export function isNewReport(r: ShiftRecord, seenAt: number): boolean {
  return r.reportAt !== null && r.reportAt > seenAt && r.archivedAt === undefined && r.deletedAt === undefined
}

/** "Night Shift · Fri 28 Nov": the shift's start day where the user is (an unknown zone reads as UTC). */
export function shiftTitle(startedAt: number, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: isTimeZone(tz) ? tz : 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short'
  }).formatToParts(startedAt)
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? ''
  return `Night Shift · ${get('weekday')} ${get('day')} ${get('month')}`
}
