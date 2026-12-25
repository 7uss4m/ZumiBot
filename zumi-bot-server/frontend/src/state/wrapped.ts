// ZumiBot Wrapped's story (docs/architecture/wrapped.md): which slides a report gets, their words, and the share card's lines.
import type { WrappedPeriod, WrappedReport } from '@zumibot/shared/wrapped'

export type WrappedSlide = 'intro' | 'totals' | 'agents' | 'money' | 'night' | 'shift' | 'replies' | 'personality' | 'share'

/** The slides a report has: a slide with nothing to say is left out, and an empty period is the intro alone. */
export function wrappedSlides(r: WrappedReport): WrappedSlide[] {
  if (r.empty) return ['intro']
  const s: WrappedSlide[] = ['intro', 'totals']
  if (r.topAgents.length > 0) s.push('agents')
  if (r.totals.usd > 0) s.push('money')
  if (r.busiestNight || r.peakHour) s.push('night')
  if (r.longestShift) s.push('shift')
  if (r.bestReplies.length > 0) s.push('replies')
  if (r.topAgents.length > 0) s.push('personality')
  s.push('share')
  return s
}

export const PERIOD_LABEL: Record<WrappedPeriod, string> = { week: 'This week', month: 'This month', year: 'This year' }
const PERIOD_NOUN: Record<WrappedPeriod, string> = { week: 'week', month: 'month', year: 'year' }
export const periodNoun = (p: WrappedPeriod): string => PERIOD_NOUN[p]

/** "Your 2026", "Your December 2026", "Your week". */
export function wrappedHeadline(r: Pick<WrappedReport, 'period' | 'title'>): string {
  return r.period === 'week' ? 'Your week' : `Your ${r.title}`
}

export function formatCount(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Agent hours: minutes under one, one decimal under ten, whole hours above. */
export function formatHours(h: number): string {
  if (!Number.isFinite(h) || h <= 0) return '0 min'
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`
  if (h < 10) return `${(Math.round(h * 10) / 10).toLocaleString('en-US')} h`
  return `${formatCount(h)} h`
}

/** Spend: whole dollars from $100, cents below, never "$0.00" for a positive sum. */
export function formatMoney(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0'
  if (usd >= 100) return '$' + formatCount(usd)
  if (usd < 0.01) return '<$0.01'
  return '$' + usd.toFixed(2)
}

/** 0 -> "12 AM", 13 -> "1 PM". */
export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "2026-05-01" -> "Friday, May 1": a calendar date, so read in UTC, never shifted by the viewer's zone. */
export function nightLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return day
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
}

/** A playful line about when the user works with agents. */
export function rhythmLine(r: Pick<WrappedReport, 'nightOwlShare' | 'peakHour'>): string {
  if (r.nightOwlShare >= 0.3) return `${Math.round(r.nightOwlShare * 100)}% of your agents' work happened after 10 PM. Certified night owl.`
  if (r.peakHour && r.peakHour.hour < 10) return 'Early bird: your agents were busy before most people had coffee.'
  if (r.peakHour && r.peakHour.hour >= 17) return 'Evenings were your prime time.'
  return 'You kept your agents on a healthy day shift.'
}

export interface ShareCard {
  headline: string
  stats: Array<{ value: string; label: string }>
  topAgent: { label: string; title: string } | null
  footer: string
}

/** What the share card says. Never a reply excerpt or a note: those are private text. Spend only when asked. */
export function shareCard(r: WrappedReport, withSpend: boolean): ShareCard {
  const stats = [
    { value: formatHours(r.totals.hours), label: 'agent hours' },
    { value: formatCount(r.totals.turns), label: 'agent turns' },
    { value: formatCount(r.totals.agents), label: r.totals.agents === 1 ? 'agent' : 'agents' }
  ]
  if (withSpend && r.totals.usd > 0) stats.push({ value: formatMoney(r.totals.usd), label: 'spent' })
  else if (r.longestShift) stats.push({ value: formatHours(r.longestShift.hours), label: 'longest Night Shift' })
  else stats.push({ value: formatCount(r.ratings.up), label: 'thumbs up' })
  const top = r.topAgents[0]
  return {
    headline: `My ${r.period === 'week' ? 'week' : r.title} on ZumiBot`,
    stats,
    topAgent: top ? { label: top.label, title: top.personality.title } : null,
    footer: 'zumibot.run · #ZumiBotWrapped'
  }
}

export function shareFileName(r: Pick<WrappedReport, 'period' | 'title'>): string {
  return `zumibot-wrapped-${r.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}.png`
}

/** The slide index after a step, clamped to the story. */
export function stepSlide(i: number, delta: number, count: number): number {
  return Math.min(Math.max(0, i + delta), Math.max(0, count - 1))
}
