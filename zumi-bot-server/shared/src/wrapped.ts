// ZumiBot Wrapped (docs/architecture/wrapped.md): a week, month or year recap built from usage, ratings and Night Shift.
// Pure: the server gathers WrappedFacts, buildWrapped turns them into the report the story and share card show.

export type WrappedPeriod = 'week' | 'month' | 'year'
export const WRAPPED_PERIODS: readonly WrappedPeriod[] = ['week', 'month', 'year']

/** One finished agent run with a known window (an exact cost record). */
export interface WrappedTurn {
  agent: string
  chatId: string
  start: number
  end: number
  usd: number
}
/** Spend with no run window (log estimates, room moderator calls): counted in money, not in hours or turns. */
export interface WrappedSpend {
  agent: string
  at: number
  usd: number
}
export interface WrappedRating {
  agent: string
  rating: 'up' | 'down'
  reply: string
  note?: string
  at: number
}
export interface WrappedShift {
  startedAt: number
  endedAt: number | null
  endsAt: number
  cards: number
  prs: number
  costUsd: number | null
}
export interface WrappedFacts {
  period: WrappedPeriod
  from: number
  to: number
  timeZone: string
  turns: WrappedTurn[]
  spend: WrappedSpend[]
  messages: number[] // when each user message was sent
  ratings: WrappedRating[]
  shifts: WrappedShift[]
  labels: Record<string, string> // agent name -> display name
}

export interface WrappedPersonality {
  key: string
  title: string
  line: string
}
export interface WrappedAgent {
  agent: string
  label: string
  usd: number
  hours: number
  turns: number
  ups: number
  downs: number
  personality: WrappedPersonality
}
export interface WrappedReport {
  period: WrappedPeriod
  from: number
  to: number
  title: string // "2026", "December 2026", "Dec 14 – Dec 18"
  empty: boolean
  totals: { usd: number; hours: number; turns: number; messages: number; chats: number; agents: number }
  topAgents: WrappedAgent[] // most turns first, at most WRAPPED_TOP
  busiestNight: { day: string; turns: number; usd: number } | null // day = YYYY-MM-DD of the evening it started
  peakHour: { hour: number; turns: number } | null
  nightOwlShare: number // 0..1 of turns started 22:00–05:59
  longestShift: { startedAt: number; hours: number; cards: number; prs: number } | null
  shifts: number
  ratings: { up: number; down: number }
  bestReplies: Array<{ agent: string; label: string; excerpt: string; note: string | null; at: number }>
}

export const WRAPPED_TOP = 5
export const WRAPPED_BEST = 3
export const WRAPPED_EXCERPT = 220
const HOUR_MS = 3_600_000

/** An unknown zone would make Intl throw: UTC instead. */
export function wrappedZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return timeZone
  } catch {
    return 'UTC'
  }
}

interface Wall {
  year: number
  month: number // 1..12
  day: number
  hour: number
  weekday: number // 0 = Sunday
}
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** Reads wall-clock parts of instants in one zone; one Intl formatter for many calls. */
export function wallReader(timeZone: string): (ms: number) => Wall {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: wrappedZone(timeZone),
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    weekday: 'short'
  })
  return (ms) => {
    const p: Record<string, string> = {}
    for (const x of f.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = x.value
    return {
      year: Number(p.year),
      month: Number(p.month),
      day: Number(p.day),
      hour: Number(p.hour),
      weekday: WEEKDAYS[p.weekday] ?? 0
    }
  }
}

function offsetAt(ms: number, timeZone: string): number {
  const p: Record<string, number> = {}
  for (const x of new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  }).formatToParts(new Date(ms)))
    if (x.type !== 'literal') p[x.type] = Number(x.value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** UTC ms of local midnight on a wall date (month 1..12; day may overflow, Date.UTC normalizes). */
function localMidnight(year: number, month: number, day: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day)
  let guess = wall - offsetAt(wall, timeZone)
  guess = wall - offsetAt(guess, timeZone) // DST: settle the offset at midnight itself
  return guess
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const SHORT = MONTHS.map((m) => m.slice(0, 3))

/** The period holding `now`: this calendar year, this month, or this week from Monday. Ends at `now`. */
export function wrappedRange(period: WrappedPeriod, now: number, timeZone: string): { from: number; to: number; title: string } {
  const zone = wrappedZone(timeZone)
  const w = wallReader(zone)(now)
  if (period === 'year') return { from: localMidnight(w.year, 1, 1, zone), to: now, title: String(w.year) }
  if (period === 'month') return { from: localMidnight(w.year, w.month, 1, zone), to: now, title: `${MONTHS[w.month - 1]} ${w.year}` }
  const back = (w.weekday + 6) % 7 // days since Monday
  const from = localMidnight(w.year, w.month, w.day - back, zone)
  const s = wallReader(zone)(from)
  return { from, to: now, title: `${SHORT[s.month - 1]} ${s.day} – ${SHORT[w.month - 1]} ${w.day}` }
}

const pad = (n: number): string => String(n).padStart(2, '0')
const isoDay = (y: number, m: number, d: number): string => `${y}-${pad(m)}-${pad(d)}`
const nightHour = (h: number): boolean => h >= 22 || h < 6
const eveningHour = (h: number): boolean => h >= 18 || h < 6

/** Reserved names (`#moderator`, `#coach`, ...) are ZumiBot's own calls: in the money, never in the top agents. */
export const isReservedAgent = (agent: string): boolean => agent.startsWith('#')

interface AgentStats {
  turns: number
  hours: number
  usd: number
  night: number
  weekend: number
  ups: number
  downs: number
}

/**
 * A fun label from an agent's own numbers. First rule that fits wins, so each reads as a real trait of that agent,
 * never random: the same facts always give the same personality.
 */
export function personalityOf(s: AgentStats): WrappedPersonality {
  const avgMin = s.turns > 0 ? (s.hours * 60) / s.turns : 0
  const perTurn = s.turns > 0 ? s.usd / s.turns : 0
  const rated = s.ups + s.downs
  if (rated >= 3 && s.ups / rated >= 0.8)
    return { key: 'crowd-pleaser', title: 'The Crowd Pleaser', line: `${s.ups} thumbs up. You keep coming back for more.` }
  if (s.turns >= 5 && s.night / s.turns >= 0.4)
    return { key: 'night-owl', title: 'The Night Owl', line: 'Does its best work while you sleep.' }
  if (s.turns >= 3 && avgMin >= 10)
    return { key: 'deep-diver', title: 'The Deep Diver', line: `About ${Math.round(avgMin)} minutes per task. Never rushes.` }
  if (s.turns >= 5 && s.weekend / s.turns >= 0.4)
    return { key: 'weekend-warrior', title: 'The Weekend Warrior', line: 'Saturdays are for shipping.' }
  if (s.turns >= 20 && avgMin < 1.5) return { key: 'sprinter', title: 'The Sprinter', line: 'Quick answers, lots of them.' }
  if (s.turns >= 3 && perTurn >= 1) return { key: 'big-thinker', title: 'The Big Thinker', line: 'Goes all in on every question.' }
  if (s.turns >= 3 && perTurn > 0 && perTurn < 0.05)
    return { key: 'penny-pincher', title: 'The Penny Pincher', line: 'Gets it done for pocket change.' }
  if (s.turns >= 50) return { key: 'workhorse', title: 'The Workhorse', line: `${s.turns} turns and counting.` }
  return { key: 'steady-hand', title: 'The Steady Hand', line: 'Always there when you need it.' }
}

const cut = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  const cps = [...flat]
  return cps.length <= max
    ? flat
    : cps
        .slice(0, max - 1)
        .join('')
        .trimEnd() + '…'
}

/** The report for one period. Facts outside [from, to] are ignored, so callers may pass more. */
export function buildWrapped(f: WrappedFacts, title: string): WrappedReport {
  const wall = wallReader(f.timeZone)
  const inRange = (t: number): boolean => t >= f.from && t <= f.to
  const label = (a: string): string => f.labels[a] ?? a
  const stats = new Map<string, AgentStats>()
  const statOf = (a: string): AgentStats => {
    let s = stats.get(a)
    if (!s) stats.set(a, (s = { turns: 0, hours: 0, usd: 0, night: 0, weekend: 0, ups: 0, downs: 0 }))
    return s
  }

  let usd = 0
  let hours = 0
  let turns = 0
  let nightTurns = 0
  const chats = new Set<string>()
  const byHour = new Array<number>(24).fill(0)
  const nights = new Map<string, { turns: number; usd: number }>()
  const first = wall(f.from)
  const firstDay = isoDay(first.year, first.month, first.day) // a night filed before the period (01:00 Jan 1) is left out

  for (const t of f.turns) {
    if (!inRange(t.end)) continue
    usd += t.usd
    if (isReservedAgent(t.agent)) continue
    const h = Math.max(0, t.end - t.start) / HOUR_MS
    const w = wall(t.start)
    const s = statOf(t.agent)
    s.turns++
    s.hours += h
    s.usd += t.usd
    if (nightHour(w.hour)) s.night++
    if (w.weekday === 0 || w.weekday === 6) s.weekend++
    if (nightHour(w.hour)) nightTurns++
    turns++
    hours += h
    chats.add(t.chatId)
    byHour[w.hour]++
    if (eveningHour(w.hour)) {
      // A night belongs to the evening it started on: 02:00 Saturday is Friday night.
      const e = w.hour < 6 ? wall(t.start - 6 * HOUR_MS) : w
      const key = isoDay(e.year, e.month, e.day)
      if (key < firstDay) continue
      const n = nights.get(key) ?? { turns: 0, usd: 0 }
      n.turns++
      n.usd += t.usd
      nights.set(key, n)
    }
  }
  for (const s of f.spend) {
    if (!inRange(s.at)) continue
    usd += s.usd
    if (!isReservedAgent(s.agent)) statOf(s.agent).usd += s.usd
  }

  let up = 0
  let down = 0
  const ups: WrappedRating[] = []
  for (const r of f.ratings) {
    if (!inRange(r.at)) continue
    if (r.rating === 'up') {
      up++
      ups.push(r)
    } else down++
    if (!isReservedAgent(r.agent)) {
      const s = statOf(r.agent)
      if (r.rating === 'up') s.ups++
      else s.downs++
    }
  }

  const topAgents: WrappedAgent[] = [...stats]
    .filter(([, s]) => s.turns > 0 || s.usd > 0)
    .sort(([a, x], [b, y]) => y.turns - x.turns || y.usd - x.usd || (a < b ? -1 : 1))
    .slice(0, WRAPPED_TOP)
    .map(([agent, s]) => ({
      agent,
      label: label(agent),
      usd: s.usd,
      hours: s.hours,
      turns: s.turns,
      ups: s.ups,
      downs: s.downs,
      personality: personalityOf(s)
    }))

  let busiestNight: WrappedReport['busiestNight'] = null
  for (const [day, n] of [...nights].sort(([a], [b]) => (a < b ? -1 : 1)))
    if (!busiestNight || n.turns > busiestNight.turns) busiestNight = { day, turns: n.turns, usd: n.usd }

  let peakHour: WrappedReport['peakHour'] = null
  byHour.forEach((n, hour) => {
    if (n > 0 && (!peakHour || n > peakHour.turns)) peakHour = { hour, turns: n }
  })

  let longestShift: WrappedReport['longestShift'] = null
  let shifts = 0
  for (const s of f.shifts) {
    if (!inRange(s.startedAt)) continue
    shifts++
    const end = s.endedAt ?? Math.min(s.endsAt, f.to)
    const h = Math.max(0, end - s.startedAt) / HOUR_MS
    if (!longestShift || h > longestShift.hours) longestShift = { startedAt: s.startedAt, hours: h, cards: s.cards, prs: s.prs }
  }

  // Noted ones first (the user said why), then newest.
  const bestReplies = ups
    .filter((r) => r.reply.trim() !== '')
    .sort((a, b) => Number(Boolean(b.note?.trim())) - Number(Boolean(a.note?.trim())) || b.at - a.at)
    .slice(0, WRAPPED_BEST)
    .map((r) => ({
      agent: r.agent,
      label: label(r.agent),
      excerpt: cut(r.reply, WRAPPED_EXCERPT),
      note: r.note?.trim() ? cut(r.note, 120) : null,
      at: r.at
    }))

  const messages = f.messages.filter(inRange).length
  return {
    period: f.period,
    from: f.from,
    to: f.to,
    title,
    empty: turns === 0 && messages === 0 && usd === 0 && up + down === 0 && shifts === 0,
    totals: { usd, hours, turns, messages, chats: chats.size, agents: [...stats.values()].filter((s) => s.turns > 0).length },
    topAgents,
    busiestNight,
    peakHour,
    nightOwlShare: turns > 0 ? nightTurns / turns : 0,
    longestShift,
    shifts,
    ratings: { up, down },
    bestReplies
  }
}
