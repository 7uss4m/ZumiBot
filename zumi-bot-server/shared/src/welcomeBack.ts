// The Welcome back card (docs/architecture/welcome-back.md): what every agent did while the user was away, in one card.

/** Away at least this long (no tab in use) before a return makes a card. */
export const WELCOME_AWAY_MS = 3 * 60 * 60 * 1000
/** A tab in use tells the server at most this often. */
export const WELCOME_PING_MS = 60 * 1000
/** Lines kept per section; the rest are counted in `more`. */
export const WELCOME_LINES_MAX = 8
/** Agents named under the cost; the rest are in the total only. */
export const WELCOME_COST_AGENTS = 3

/** Where a line goes when clicked. */
export type WelcomeTarget =
  | { kind: 'chat'; chatId: string }
  | { kind: 'card'; todoId: string }
  | { kind: 'report'; shiftId: string }
  | { kind: 'run'; workflowId: string; runId: string }
  | { kind: 'routine'; routineId: string; chatId: string | null }

export interface WelcomeLine {
  text: string
  /** Who did it: an agent's display name, a routine's or workflow's name; absent when nobody in particular. */
  who?: string
  /** A small tag after the text, such as "PR #12 merged". */
  tag?: string
  at: number
  target: WelcomeTarget
}

export interface WelcomeSection {
  lines: WelcomeLine[]
  more: number
}

export interface WelcomeCost {
  totalUsd: number
  agents: { label: string; usd: number }[]
}

export interface WelcomeDigest {
  since: number
  until: number
  shipped: WelcomeSection
  waiting: WelcomeSection
  failed: WelcomeSection
  cost: WelcomeCost
}

export const emptySection = (): WelcomeSection => ({ lines: [], more: 0 })

/** Nothing worth a card: no line in any section and nothing spent. */
export function digestEmpty(d: Pick<WelcomeDigest, 'shipped' | 'waiting' | 'failed' | 'cost'>): boolean {
  const none = (s: WelcomeSection): boolean => s.lines.length === 0 && s.more === 0
  return none(d.shipped) && none(d.waiting) && none(d.failed) && d.cost.totalUsd < 0.005
}

/** "$0.42", "$12", "<$0.01". */
export function usd(v: number): string {
  if (v < 0.005) return '<$0.01'
  if (v >= 10) return `$${Math.round(v)}`
  return `$${v.toFixed(2)}`
}

/** "3 hours", "1 day 2 hours", "45 minutes": how long the user was away. */
export function awayFor(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'}`
  const d = Math.floor(h / 24)
  const rest = h % 24
  return `${d} day${d === 1 ? '' : 's'}${rest > 0 ? ` ${rest} hour${rest === 1 ? '' : 's'}` : ''}`
}

export const isWelcomeDigest = (v: unknown): v is WelcomeDigest =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as WelcomeDigest).since === 'number' &&
  typeof (v as WelcomeDigest).until === 'number' &&
  typeof (v as WelcomeDigest).shipped === 'object' &&
  typeof (v as WelcomeDigest).waiting === 'object' &&
  typeof (v as WelcomeDigest).failed === 'object' &&
  typeof (v as WelcomeDigest).cost === 'object'
