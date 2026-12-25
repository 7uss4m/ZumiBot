import { createHash, randomBytes } from 'node:crypto'
import { isPanelSecret } from '@zumibot/shared/webPanel'

export const PANEL_ONCE_MS = 30_000
export const PANEL_SESSION_MS = 12 * 60 * 60_000
/** Per browser: a panel window needs one, and a stuck client must not grow the map. The oldest goes first. */
const PER_BROWSER = 20

const hash = (s: string): string => createHash('sha256').update(s).digest('hex')

class Secrets {
  private readonly held = new Map<string, { browserId: string; until: number }>()
  constructor(
    private readonly ms: number,
    private readonly now: () => number
  ) {}
  make(browserId: string): string {
    const t = this.now()
    for (const [k, v] of this.held) if (v.until <= t) this.held.delete(k)
    const own = [...this.held].filter(([, v]) => v.browserId === browserId)
    for (const [k] of own.slice(0, Math.max(0, own.length - PER_BROWSER + 1))) this.held.delete(k)
    const secret = randomBytes(32).toString('base64url')
    this.held.set(hash(secret), { browserId, until: t + this.ms })
    return secret
  }
  read(secret: unknown): string | null {
    if (!isPanelSecret(secret)) return null
    const hit = this.held.get(hash(secret))
    return hit && hit.until > this.now() ? hit.browserId : null
  }
  take(secret: unknown): string | null {
    const browserId = this.read(secret)
    if (browserId !== null) this.held.delete(hash(secret as string))
    return browserId
  }
  keep(browserIds: ReadonlySet<string>): void {
    for (const [k, v] of this.held) if (!browserIds.has(v.browserId)) this.held.delete(k)
  }
}

/**
 * How a paired browser gets into the side panel's page: its token buys a code, the framed page trades the code for a session
 * cookie, and the session buys a ticket for each socket (a framed page's socket carries no cookie). All in memory, as hashes:
 * a restart ends them and the extension asks for another code by itself.
 */
export class PanelAccess {
  private readonly codes: Secrets
  private readonly sessions: Secrets
  private readonly tickets: Secrets

  constructor(now: () => number = Date.now) {
    this.codes = new Secrets(PANEL_ONCE_MS, now)
    this.sessions = new Secrets(PANEL_SESSION_MS, now)
    this.tickets = new Secrets(PANEL_ONCE_MS, now)
  }

  code(browserId: string): string {
    return this.codes.make(browserId)
  }
  /** Burns the code; the new session's secret, or null. */
  redeem(code: unknown): string | null {
    const browserId = this.codes.take(code)
    return browserId === null ? null : this.sessions.make(browserId)
  }
  browserOf(session: unknown): string | null {
    return this.sessions.read(session)
  }
  ticket(session: unknown): string | null {
    const browserId = this.sessions.read(session)
    return browserId === null ? null : this.tickets.make(browserId)
  }
  /** Burns the ticket; the browser it was made for, or null. */
  takeTicket(ticket: unknown): string | null {
    return this.tickets.take(ticket)
  }
  /** Ends everything of the browsers not named: they were removed. */
  keep(browserIds: ReadonlySet<string>): void {
    for (const s of [this.codes, this.sessions, this.tickets]) s.keep(browserIds)
  }
}
