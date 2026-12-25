/**
 * The twin's report (docs/architecture/twin.md): what it answered since the last one, sent as a notification on the schedule the
 * user picked. Pure rules shared by server and UI.
 */
import { displayName } from './agentName'
import { TWIN_REPORT_BODY_MAX } from './notify'
import type { Schedule } from './routines'
import type { TwinEntry } from './twin'

export const TWIN_REPORT_FREQS = ['daily', 'weekly', 'monthly', 'off'] as const
export type TwinReportFreq = (typeof TWIN_REPORT_FREQS)[number]

/** Every field is kept whatever the frequency, so switching back finds the old day and hour. */
export interface TwinReportSettings {
  freq: TwinReportFreq
  time: string // HH:MM in the user's time zone
  weekday: number // 0 = Sunday; weekly only
  monthDay: number | 'last' // 1 to 28, so every month has it; monthly only
}

export const TWIN_REPORT_MONTH_DAY_MAX = 28
export const TWIN_REPORT_DEFAULTS: TwinReportSettings = { freq: 'daily', time: '21:00', weekday: 0, monthDay: 1 }

/** Where the reports stand: answers from `from` on are not reported yet, and the next report is due at `next`. */
export interface TwinReportState {
  from: number
  next: number
}

export interface TwinReportText {
  title: string
  body: string // the count on the first line (all a channel gets), then a line per question
}

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max

export function parseTwinReport(v: unknown): TwinReportSettings | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const { freq, time, weekday, monthDay } = v as Record<string, unknown>
  if (!(TWIN_REPORT_FREQS as readonly unknown[]).includes(freq) || typeof time !== 'string' || !HHMM.test(time)) return null
  if (!intIn(weekday, 0, 6) || (monthDay !== 'last' && !intIn(monthDay, 1, TWIN_REPORT_MONTH_DAY_MAX))) return null
  return { freq: freq as TwinReportFreq, time, weekday, monthDay }
}

/** The schedule to run on; null when reports are off. */
export function twinReportSchedule(s: TwinReportSettings): Schedule | null {
  switch (s.freq) {
    case 'daily':
      return { freq: 'daily', time: s.time, days: [0, 1, 2, 3, 4, 5, 6] }
    case 'weekly':
      return { freq: 'weekly', day: s.weekday, time: s.time }
    case 'monthly':
      return { freq: 'monthly', day: s.monthDay, time: s.time }
    case 'off':
      return null
  }
}

const DAY = 86_400_000
/** How far back the first report after turning reports on looks. */
export const TWIN_REPORT_PERIOD_MS: Record<TwinReportFreq, number> = { daily: DAY, weekly: 7 * DAY, monthly: 31 * DAY, off: 0 }

const line = (s: string, max: number): string => {
  const chars = [...s.replace(/\s+/g, ' ').trim()]
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('')
}

/** The report of the answers given in [from, to), oldest first; null when there are none, so nothing is sent. */
export function twinReportText(freq: TwinReportFreq, entries: readonly TwinEntry[], from: number, to: number): TwinReportText | null {
  const lines = entries
    .filter((e) => e.outcome === 'answered' && e.at >= from && e.at < to)
    .flatMap((e) =>
      e.questions.map((q, n) => `${line(displayName(e.agent), 30)}: ${line(q.text, 80)} → ${line((e.answers?.[n] ?? []).join(', '), 60)}`)
    )
  if (lines.length === 0) return null
  let body = `Answered ${lines.length} question${lines.length === 1 ? '' : 's'} for you.`
  for (let n = 0; n < lines.length; n++) {
    const left = lines.length - n - 1
    const more = left > 0 ? `\nand ${left} more` : ''
    // Room is kept for "and N more", so a cut list always says so.
    if (body.length + 1 + lines[n].length + more.length > TWIN_REPORT_BODY_MAX) {
      body += `\nand ${left + 1} more`
      break
    }
    body += `\n${lines[n]}`
  }
  return { title: `Your twin's ${freq} report`, body }
}
