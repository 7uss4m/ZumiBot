// Autoskill (docs/architecture/autoskill.md): multi-step requests the user keeps typing, offered as a skill or a /command.

export const AUTOSKILL_KINDS = ['skill', 'command'] as const
export type AutoskillKind = (typeof AUTOSKILL_KINDS)[number]

/** Chats the same request must appear in before it is offered. */
export const AUTOSKILL_MIN_CHATS = 3
/** How far back a sweep reads. */
export const AUTOSKILL_WINDOW_MS = 30 * 86_400_000
/** No new offers while this many wait. */
export const AUTOSKILL_PENDING_MAX = 5
/** A name offered (any status) in this window is never offered again. */
export const AUTOSKILL_DEDUPE_MS = 90 * 86_400_000
/** Decided entries kept for dedupe; pending ones are always kept. */
export const AUTOSKILL_KEPT = 100
export const AUTOSKILL_NAME_MAX = 64
export const AUTOSKILL_SUMMARY_MAX = 200
export const AUTOSKILL_STEP_MAX = 160
export const AUTOSKILL_STEPS_MAX = 8
/** One example request as the card shows it. */
export const AUTOSKILL_EXAMPLE_MAX = 200

export interface AutoskillSuggestion {
  id: string
  /** The skill or command name, lowercase-hyphenated like an agent name. */
  name: string
  /** What the repeated request does, one sentence. */
  summary: string
  steps: string[]
  /** The model's pick; a command needs `agent`. */
  kind: AutoskillKind
  /** The one agent every example chat used, or null (rooms, several agents): then only a skill fits. */
  agent: string | null
  /** The chats the request was typed in, newest first: what Zumi Bot drafts from. */
  chatIds: string[]
  /** The user's own words from up to three of those chats. */
  examples: string[]
  createdAt: number
  status: 'pending' | 'accepted' | 'dismissed'
  decidedAt?: number
}

export interface AutoskillFile {
  v: 1
  suggestions: AutoskillSuggestion[]
  /** When the last sweep read the chats; a sweep with no chat changed since does nothing. */
  scannedAt: number | null
}

export const emptyAutoskillFile = (): AutoskillFile => ({ v: 1, suggestions: [], scannedAt: null })

/** The dedupe key: lowercase, hyphens and spaces alike. */
export const autoskillKey = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-|-$/g, '')

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/

/** A usable skill or command name, or null. */
export function autoskillName(raw: string): string | null {
  const name = autoskillKey(raw)
  return name.length >= 2 && name.length <= AUTOSKILL_NAME_MAX && NAME_RE.test(name) ? name : null
}

/** Decided entries past the dedupe window go, then the oldest decided ones past AUTOSKILL_KEPT; pending ones stay. */
export function pruneAutoskill(f: AutoskillFile, now: number): AutoskillFile {
  const fresh = f.suggestions.filter((s) => s.status === 'pending' || now - (s.decidedAt ?? s.createdAt) < AUTOSKILL_DEDUPE_MS)
  const pending = fresh.filter((s) => s.status === 'pending')
  const decided = fresh
    .filter((s) => s.status !== 'pending')
    .sort((a, b) => (b.decidedAt ?? b.createdAt) - (a.decidedAt ?? a.createdAt))
    .slice(0, Math.max(0, AUTOSKILL_KEPT - pending.length))
  return { ...f, suggestions: [...pending, ...decided].sort((a, b) => a.createdAt - b.createdAt) }
}
