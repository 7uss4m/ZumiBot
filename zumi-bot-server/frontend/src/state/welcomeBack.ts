// The Welcome back card's page-side rules (docs/architecture/welcome-back.md): pure, so they are tested alone.
import { awayFor, WELCOME_PING_MS, type WelcomeDigest, type WelcomeSection } from '@zumibot/shared/welcomeBack'

/** A tab tells the server it is in use only while it shows, and at most once a minute. */
export const pingDue = (now: number, lastPingAt: number, visible: boolean): boolean => visible && now - lastPingAt >= WELCOME_PING_MS

const sectionCount = (s: WelcomeSection): number => s.lines.length + s.more

/** What the minimized pill counts: every line, the cost aside. */
export const welcomeCount = (d: WelcomeDigest): number => sectionCount(d.shipped) + sectionCount(d.waiting) + sectionCount(d.failed)

/** "You were away 7 hours, since 2:10 AM." (a weekday when the gap crossed a day) */
export function awayLine(d: WelcomeDigest, locale?: string): string {
  const crossed = new Date(d.since).toDateString() !== new Date(d.until).toDateString()
  return `You were away ${awayFor(d.until - d.since)}, since ${lineTime(d.since, d.until, locale, crossed)}.`
}

/** A line's time: the clock, with the weekday once it is not the day the card was made. */
export function lineTime(at: number, until: number, locale?: string, forceDay = false): string {
  const day = forceDay || new Date(at).toDateString() !== new Date(until).toDateString()
  return new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', ...(day ? { weekday: 'short' } : {}) })
}

/** A card for a newer return opens again even if this tab had folded the last one. */
export const digestKey = (d: WelcomeDigest | null): string => (d ? `${d.since}:${d.until}` : '')
