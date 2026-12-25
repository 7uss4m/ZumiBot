// The send time shown under a chat message (docs/architecture/ui.md, message times).
const DAY_MS = 86_400_000

// Making a formatter costs far more than using one, and a long chat shows thousands of times: each is made once per zone.
const formatter = (locale: string, options: Intl.DateTimeFormatOptions): ((t: number, tz: string) => string) => {
  const byZone = new Map<string, Intl.DateTimeFormat>()
  return (t, timeZone) => {
    let f = byZone.get(timeZone)
    if (!f) byZone.set(timeZone, (f = new Intl.DateTimeFormat(locale, { ...options, timeZone })))
    return f.format(t)
  }
}

export const dayKey = formatter('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })
export const clock = formatter('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const monthDay = formatter('en-US', { month: 'short', day: 'numeric' })
export const monthDayYear = formatter('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const clockSeconds = formatter('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const year = formatter('en-US', { year: 'numeric' })

/** `09:14` today, `Yesterday 18:02`, `Mar 4, 09:14`, or `Dec 31, 2025, 23:59` from another year, in the zone. */
export function messageTime(ts: number, now: number, timeZone: string): string {
  const day = dayKey(ts, timeZone)
  if (day === dayKey(now, timeZone)) return clock(ts, timeZone)
  // A day earlier by the calendar, not 24h: a DST change makes a day 23 or 25 hours long.
  if (day === dayKey(now - DAY_MS, timeZone)) return `Yesterday ${clock(ts, timeZone)}`
  const date = monthDay(ts, timeZone)
  const sameYear = year(ts, timeZone) === year(now, timeZone)
  return `${date}${sameYear ? '' : `, ${year(ts, timeZone)}`}, ${clock(ts, timeZone)}`
}

/** The hover title: the full date and time with seconds, e.g. `Mar 4, 2026, 09:14:07`. */
export function messageTimeTitle(ts: number, timeZone: string): string {
  return `${monthDayYear(ts, timeZone)}, ${clockSeconds(ts, timeZone)}`
}
