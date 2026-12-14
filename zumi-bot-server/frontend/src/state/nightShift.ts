import type { ChannelPlatform, ChannelStatus } from '@zumibot/shared/channels'
import { MAX_AT_ONCE_MAX, SKIP_HUB_ONLY, SKIP_TEXT, skipReason, type NightShiftView, type ShiftRecord } from '@zumibot/shared/nightShift'
import { capUsd } from '@zumibot/shared/spendCaps'
import { statusOf, type TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta } from '@zumibot/shared/types'

/**
 * The line under a card's Priority pill when Night Shift would pass it over; only a prioritised card is in its queue.
 * `givable` is the agents Night Shift runs here; `board` the board's givable agents, which may hold another server's:
 * a card whose agents are all on the board but not Night Shift's says the shift runs the hub's own agents only.
 */
export function nightSkipHint(i: TodoItem, givable: ReadonlySet<string>, board?: ReadonlySet<string>): string | null {
  if (i.priority === undefined) return null
  const why = skipReason(i, givable)
  if (why !== SKIP_TEXT || !board) return why
  return skipReason(i, board) === null ? SKIP_HUB_ONLY : why
}

/** Night attempts without a priority: the card never enters the queue, so say what is missing. */
export const nightAttemptsHint = (i: TodoItem): string | null =>
  i.nightAttempts && i.priority === undefined ? 'Set a priority so Night Shift picks it up.' : null

/** HH:MM of a time in the zone; `hourCycle: 'h23'` so midnight is 00, not 24. */
export function clockOf(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(ms)
}

const open = (v: NightShiftView): ShiftRecord | null => (v.active && v.active.endedAt === null ? v.active : null)

/** Cards of the open shift whose chat is running now (an attempts card counts once). */
export function workingCount(active: ShiftRecord | null, chats: readonly Pick<ChatMeta, 'id' | 'inFlight'>[]): number {
  if (!active) return 0
  const running = new Set(chats.filter((c) => c.inFlight).map((c) => c.id))
  return active.cards.filter((c) => c.skipped === undefined && c.chatIds.some((id) => running.has(id))).length
}

/** The panel's one line. `working` is how many cards run now; without it, the cards the shift started. */
export function statusLine(v: NightShiftView, _now: number, tz: string, working?: number): string {
  const a = open(v)
  if (a) {
    if (a.capHitAt !== null) return `Paused at its ${capUsd(a.limitUsd)} budget`
    const w = working ?? a.cards.filter((c) => c.skipped === undefined).length
    return `Running · ${w} working, ${v.queue.length} queued · ${capUsd(v.spentUsd ?? 0)} of ${capUsd(a.limitUsd)} · ends ${clockOf(a.endsAt, tz)}`
  }
  if (!v.settings.enabled) return 'Night Shift is off'
  const n = v.queue.length
  return [
    `${n} ${n === 1 ? 'card' : 'cards'} queued`,
    ...(v.nextStart === null ? [] : [`starts ${clockOf(v.nextStart, tz)}`]),
    `budget ${capUsd(v.settings.budgetUsd)}`
  ].join(' · ')
}

export interface PanelSkip {
  id: string
  title: string
  reason: string
}

/** Cards the panel lists as passed over: prioritised open ones the rules refuse, and the ones the open shift could not start. */
export function panelSkips(
  items: readonly TodoItem[],
  active: ShiftRecord | null,
  givable: ReadonlySet<string>,
  board?: ReadonlySet<string>
): PanelSkip[] {
  const out: PanelSkip[] = []
  const seen = new Set<string>()
  for (const c of active?.cards ?? []) {
    const i = items.find((x) => x.id === c.todoId)
    if (c.skipped !== undefined && i) {
      out.push({ id: i.id, title: i.text, reason: c.skipped })
      seen.add(i.id)
    }
  }
  for (const i of items) {
    if (seen.has(i.id) || i.removed !== null || i.done !== null || statusOf(i) !== 'new') continue
    const reason = nightSkipHint(i, givable, board)
    if (reason !== null) out.push({ id: i.id, title: i.text, reason })
  }
  return out
}

/** What the At once field's text means: a whole number from 1 to the max, else the sentence the field shows (and saves nothing). */
export function maxAtOnceField(text: string): { value: number | null; error: string | null } {
  const t = text.trim()
  const n = Number(t)
  if (t !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_AT_ONCE_MAX) return { value: n, error: null }
  return { value: null, error: `Enter a whole number from 1 to ${MAX_AT_ONCE_MAX}` }
}

/** The panel's "Send the morning report" switch: the paired channels it covers and whether all have it on; null when none is paired (the switch is hidden). */
export function reportChannels(list: readonly ChannelStatus[]): { platforms: ChannelPlatform[]; on: boolean } | null {
  const paired = list.filter((s) => s.paired !== null)
  return paired.length === 0 ? null : { platforms: paired.map((s) => s.platform), on: paired.every((s) => s.notify.nightShift) }
}
