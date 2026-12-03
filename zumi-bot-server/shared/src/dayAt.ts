const DAY_MS = 86_400_000
const dayKey = (t: number, tz: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)

/** `today at 22:21`, `tomorrow at 06:00` or `Nov 9 at 06:00`, in the zone. */
export function dayAt(at: number, now: number, timeZone: string): string {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
  const day = dayKey(at, timeZone)
  const when =
    day === dayKey(now, timeZone)
      ? 'today'
      : day === dayKey(now + DAY_MS, timeZone)
        ? 'tomorrow'
        : new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(at)
  return `${when} at ${time}`
}
