import { EMBED_COPY, EMBED_DEFAULTS, type Embed } from '@zumibot/shared/embeds'
import { dayOf } from '@zumibot/shared/spendCaps'

/** A visitor-safe refusal; `until` is when the refused thing frees up. */
export type LimitRefusal = { status: 400 | 404 | 429; copy: string; until?: number }

export interface EmbedLimitsDeps {
  /** AppSettings.timeZone: the day the caps follow. Unset is UTC. */
  timeZone(): string | undefined
}

type Day = { day: string; messages: number; usd: number }

const SWEEP_EVERY_MS = 10_000
/** Most IPs tracked at once. */
export const IP_KEYS_MAX = 50_000
const HOUR = 3_600_000
export const TEXT_COPY = `Please write a message of 1 to ${EMBED_DEFAULTS.textMax} characters.`

/** The key an IP is limited under: IPv4 as is, IPv6 by its /64 (one subscriber holds a whole /64, so rotating inside it must not reset the window). */
export function ipKey(ip: string): string {
  const addr = ip.split('%')[0].toLowerCase()
  if (!addr.includes(':')) return addr
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr)
  if (mapped) return mapped[1]
  const [head, tail, extra] = addr.split('::')
  if (extra !== undefined) return addr
  const a = head === '' ? [] : head.split(':')
  const b = tail === undefined || tail === '' ? [] : tail.split(':')
  if (tail === undefined ? a.length !== 8 : a.length + b.length > 7) return addr
  const groups = [...a, ...Array<string>(tail === undefined ? 0 : 8 - a.length - b.length).fill('0'), ...b]
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return addr
  return `${groups
    .slice(0, 4)
    .map((g) => g.padStart(4, '0'))
    .join(':')}::/64`
}

/**
 * Per-IP, per-visitor and per-embed limits. All counters live in memory: a restart resets them
 * (and the embed trip), the same as the rate limiter, which is fine while caps only bound cost per day.
 * The per-IP window is a plain sliding window rather than `createLimiter`, which is a failed-login backoff.
 */
export class EmbedLimits {
  private readonly ips = new Map<string, number[]>()
  private readonly visitors = new Map<string, Day>()
  private readonly embeds = new Map<string, Day>()
  private readonly trips = new Map<string, number>()
  private lastSweep = 0

  constructor(private readonly d: EmbedLimitsDeps) {}

  /** Order: length, IP, visitor messages, visitor $, embed tripped. A pass counts against the IP window. */
  check(o: { embed: Embed; visitorId: string; ip: string | null; text: string; now: number }): LimitRefusal | null {
    const { embed, visitorId, ip, text, now } = o
    if (text.length < 1 || text.length > EMBED_DEFAULTS.textMax) return { status: 400, copy: TEXT_COPY }
    this.sweep(now)

    if (ip !== null) {
      const key = ipKey(ip)
      const hits = this.recent(key, now)
      if (hits.length >= EMBED_DEFAULTS.ipMax) return { status: 429, copy: EMBED_COPY.busy, until: hits[0] + EMBED_DEFAULTS.ipWindowMs }
      // Past the cap a new IP is refused, never an old one evicted: a flood of fresh IPs must not wipe a real attacker's window.
      if (hits.length === 0 && this.ips.size >= IP_KEYS_MAX)
        return { status: 429, copy: EMBED_COPY.busy, until: now + EMBED_DEFAULTS.ipWindowMs }
      hits.push(now)
      this.ips.set(key, hits)
    }

    // Read only: visitorId is the client's, so a check must not make an entry.
    const v = this.visitors.get(`${embed.id}:${visitorId}`)
    const today = this.today(now)
    const messages = v && v.day === today ? v.messages : 0
    const usd = v && v.day === today ? v.usd : 0
    if (messages >= embed.visitorDailyMessages || usd >= embed.visitorDailyCapUsd)
      return { status: 429, copy: EMBED_COPY.cap, until: this.nextDay(now) }

    if (this.tripped(embed.id, now)) return { status: 429, copy: EMBED_COPY.cap, until: this.trips.get(embed.id) }
    return null
  }

  /** A visitor message was accepted. */
  counted(embedId: string, visitorId: string, now: number): void {
    this.dayOfVisitor(embedId, visitorId, now).messages++
    this.sweep(now)
  }

  /** A turn cost `usd`; it counts toward the visitor and the embed for the day. */
  spent(embedId: string, visitorId: string, usd: number, now: number): void {
    this.dayOfVisitor(embedId, visitorId, now).usd += usd
    this.dayOfEmbed(embedId, now).usd += usd
    this.sweep(now)
  }

  /** The embed hit its day cap: closed until the next day starts. */
  trip(embedId: string, now: number): void {
    this.trips.set(embedId, this.nextDay(now))
  }

  tripped(embedId: string, now: number): boolean {
    const until = this.trips.get(embedId)
    if (until === undefined) return false
    if (now >= until) {
      this.trips.delete(embedId)
      return false
    }
    return true
  }

  visitorSpend(embedId: string, visitorId: string, now: number): number {
    const e = this.visitors.get(`${embedId}:${visitorId}`)
    return e && e.day === this.today(now) ? e.usd : 0
  }

  embedSpend(embedId: string, now: number): number {
    const e = this.embeds.get(embedId)
    return e && e.day === this.today(now) ? e.usd : 0
  }

  /** Tracked entries; for tests. */
  size(): { ips: number; visitors: number } {
    return { ips: this.ips.size, visitors: this.visitors.size }
  }

  private zone(): string {
    return this.d.timeZone() ?? 'UTC'
  }

  private today(now: number): string {
    return this.window(now).day
  }

  // dayOf builds an Intl formatter, too slow per request: reuse the current day's span until it ends or the zone changes.
  private cached: { zone: string; day: string; start: number; end: number } | null = null

  private window(now: number): { zone: string; day: string; start: number; end: number } {
    const zone = this.zone()
    const c = this.cached
    if (c && c.zone === zone && now >= c.start && now < c.end) return c
    const { day, start } = dayOf(now, zone)
    // A day is 23 to 25 hours long, so start + 25h always lands in the next one.
    const end = dayOf(start + 25 * HOUR, zone).start
    return (this.cached = { zone, day, start, end })
  }

  private nextDay(now: number): number {
    return this.window(now).end
  }

  private recent(ip: string, now: number): number[] {
    const hits = (this.ips.get(ip) ?? []).filter((t) => now - t < EMBED_DEFAULTS.ipWindowMs)
    if (hits.length === 0) this.ips.delete(ip)
    return hits
  }

  private dayOfVisitor(embedId: string, visitorId: string, now: number): Day {
    return this.slot(this.visitors, `${embedId}:${visitorId}`, now)
  }

  private dayOfEmbed(embedId: string, now: number): Day {
    return this.slot(this.embeds, embedId, now)
  }

  /** Today's counters for a key; a past day's are replaced. */
  private slot(map: Map<string, Day>, key: string, now: number): Day {
    const day = this.today(now)
    let e = map.get(key)
    if (!e || e.day !== day) {
      e = { day, messages: 0, usd: 0 }
      map.set(key, e)
    }
    return e
  }

  // Past days, idle IPs and lifted trips would otherwise stay in the maps forever. By time, so a flood cannot make it run often.
  private sweep(now: number): void {
    if (now - this.lastSweep < SWEEP_EVERY_MS) return
    this.lastSweep = now
    const day = this.today(now)
    for (const [k, e] of this.visitors) if (e.day !== day) this.visitors.delete(k)
    for (const [k, e] of this.embeds) if (e.day !== day) this.embeds.delete(k)
    for (const [ip, hits] of this.ips) if (!hits.some((t) => now - t < EMBED_DEFAULTS.ipWindowMs)) this.ips.delete(ip)
    for (const [k, until] of this.trips) if (now >= until) this.trips.delete(k)
  }
}

/** Server-wide cap on visitor turns running at once; the rest wait in a FIFO, and past that the caller says busy. */
export class EmbedGate {
  private running = 0
  private readonly waiting: Array<() => void> = []

  constructor(
    private readonly max: number = EMBED_DEFAULTS.running,
    private readonly maxWaiting: number = EMBED_DEFAULTS.waiting
  ) {}

  /** True when `run` would answer 'busy': every slot and every waiting place is taken. */
  full(): boolean {
    return this.running >= this.max && this.waiting.length >= this.maxWaiting
  }

  /** `'busy'` is decided right away, so the caller can answer the visitor without awaiting. */
  run<T>(fn: () => Promise<T>): Promise<T> | 'busy' {
    if (this.running < this.max) return this.start(fn)
    if (this.waiting.length >= this.maxWaiting) return 'busy'
    return new Promise<T>((resolve, reject) => {
      this.waiting.push(() => {
        this.start(fn).then(resolve, reject)
      })
    })
  }

  private start<T>(fn: () => Promise<T>): Promise<T> {
    this.running++
    let p: Promise<T>
    try {
      p = Promise.resolve(fn())
    } catch (e) {
      p = Promise.reject(e instanceof Error ? e : new Error(String(e)))
    }
    // The slot frees on success and failure alike, and the next waiter starts.
    return p.finally(() => {
      this.running--
      this.waiting.shift()?.()
    })
  }
}
