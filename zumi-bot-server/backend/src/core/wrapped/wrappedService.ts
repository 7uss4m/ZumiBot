import type { RatingsFile } from '@zumibot/shared/ratings'
import type { ShiftRecord } from '@zumibot/shared/nightShift'
import { buildWrapped, wrappedRange, wrappedZone, type WrappedPeriod, type WrappedReport, type WrappedShift } from '@zumibot/shared/wrapped'
import type { UsageService } from '../usage/usageService'

export interface WrappedServiceDeps {
  usage: Pick<UsageService, 'wrappedUsage'>
  ratings: { read(): Promise<RatingsFile> }
  shifts(): readonly ShiftRecord[]
  agentLabel(agent: string): string
  now(): number
}

/** A shift as Wrapped counts it: cards it started (not skipped) and pull requests it opened or pushed. */
export function wrappedShift(s: ShiftRecord): WrappedShift {
  const started = s.cards.filter((c) => !c.skipped)
  return {
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    endsAt: s.endsAt,
    cards: started.length,
    prs: started.filter((c) => c.pr && c.pr.state !== 'refused').length,
    costUsd: s.costUsd
  }
}

/** ZumiBot Wrapped (docs/architecture/wrapped.md): reads what usage, ratings and Night Shift already keep. Stores nothing. */
export class WrappedService {
  constructor(private readonly d: WrappedServiceDeps) {}

  async get(period: WrappedPeriod, timeZone: string): Promise<WrappedReport> {
    const zone = wrappedZone(timeZone)
    const { from, to, title } = wrappedRange(period, this.d.now(), zone)
    const usage = this.d.usage.wrappedUsage(from, to)
    let ratings: RatingsFile['ratings'] = []
    try {
      ratings = (await this.d.ratings.read()).ratings
    } catch (err) {
      // A recap without ratings beats no recap; code only, never the path.
      console.error('wrapped ratings not read:', (err as NodeJS.ErrnoException).code ?? 'error')
    }
    const live = ratings.flatMap((r) =>
      r.rating === null ? [] : [{ agent: r.agent, rating: r.rating, reply: r.reply, note: r.note, at: r.ratedAt ?? r.updatedAt }]
    )
    const shifts = this.d
      .shifts()
      .filter((s) => s.deletedAt === undefined)
      .map(wrappedShift)
    const labels: Record<string, string> = {}
    for (const a of new Set([...usage.turns, ...usage.spend, ...live].map((x) => x.agent))) labels[a] = this.d.agentLabel(a)
    return buildWrapped({ period, from, to, timeZone: zone, ...usage, ratings: live, shifts, labels }, title)
  }
}
