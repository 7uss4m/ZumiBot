// The send time shown under a chat message (docs/architecture/ui.md, message times).
const DAY_MS = 86_400_000

const dayKey = (t: number, tz: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)

const clock = (t: number, tz: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t)

const year = (t: number, tz: string): string => new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric' }).format(t)

/** `09:14` today, `Yesterday 18:02`, `Mar 4, 09:14`, or `Dec 31, 2025, 23:59` from another year, in the zone. */
export function messageTime(ts: number, now: number, timeZone: string): string {
  const day = dayKey(ts, timeZone)
  if (day === dayKey(now, timeZone)) return clock(ts, timeZone)
  // A day earlier by the calendar, not 24h: a DST change makes a day 23 or 25 hours long.
  if (day === dayKey(now - DAY_MS, timeZone)) return `Yesterday ${clock(ts, timeZone)}`
  const date = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(ts)
  const sameYear = year(ts, timeZone) === year(now, timeZone)
  return `${date}${sameYear ? '' : `, ${year(ts, timeZone)}`}, ${clock(ts, timeZone)}`
}

/** The hover title: the full date and time with seconds, e.g. `Mar 4, 2026, 09:14:07`. */
export function messageTimeTitle(ts: number, timeZone: string): string {
  const date = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(ts)
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).format(ts)
  return `${date}, ${time}`
}
