import { split } from './frontmatter'
import type { MemoryInput } from './memory'

export const COACH_TARGETS = ['agent', 'memory', 'project', 'everyone'] as const
export type CoachTarget = (typeof COACH_TARGETS)[number]

export const COACH_RULE_MAX = 200
export const COACH_HEADING = '## Learned from corrections'
export const COACH_UNDO_MS = 86_400_000
/** Server slack over the Inbox card's own 6 s dismiss-undo. */
export const COACH_DISMISS_UNDO_MS = 60_000
export const COACH_WEEK_MS = 7 * 86_400_000
export const COACH_DEDUPE_MS = 90 * 86_400_000
export const COACH_PENDING_MAX = 20
export const COACH_KEPT = 300

export interface CoachProposal {
  id: string
  chatId: string
  /** As it was then, for the card when the chat is gone. */
  chatTitle: string
  /** File name. */
  agent: string
  quote: string
  rule: string
  /** The model's pick, after validation. */
  target: CoachTarget
  /** Dedupe scope: agent name, resolved project CLAUDE.md path, or 'everyone'. */
  scope: string
  /** The resolved project CLAUDE.md path at creation, so a deleted chat's card still knows it. */
  projectPath?: string
  replace?: string
  /** Set when the proposal came from a rated reply (e.g. 'down' for 👎). */
  rated?: 'up' | 'down'
  createdAt: number
  status: 'pending' | 'applied' | 'dismissed'
  decidedAt?: number
  /** Bumped by every change: sync's per-proposal winner. */
  updatedAt: number
  /** For Undo. before/after are dropped once the Undo window has passed. */
  applied?: { target: CoachTarget; path: string; before?: string | null; after?: string; at: number }
}

export interface CoachApplyItem {
  id: string
  target: CoachTarget
  rule: string
  hash: string
}

export interface CoachBatchResult {
  applied: string[]
  failed: Array<{ id: string; error: string }>
}

export interface CoachReviewResult {
  /** Number of 👎 ratings from the last 7 days that were examined. */
  reviewed: number
  /** Number of new pending proposals added by this run. */
  proposed: number
  /** True when the Inbox was already at COACH_PENDING_MAX or hit the cap during review. */
  capped: boolean
}

export interface CoachFile {
  v: 1
  proposals: CoachProposal[]
  /** Per agent: its switch as last seen, and when it last turned on. */
  agents: Record<string, { on: boolean; since: number }>
  /** `(chatId\nitemId) -> ratedTime` examined by reviewDownThisWeek; pruned after COACH_WEEK_MS. */
  reviewed?: Record<string, number>
}

export interface CoachPreview {
  target: CoachTarget
  label: string
  path: string
  before: string | null
  hash: string
}

export interface CoachEntry {
  proposal: CoachProposal
  /** Empty for decided proposals. */
  previews: CoachPreview[]
}

/** Takes AgentFields and AgentSummary alike. */
export function coachOn(a: { coach?: boolean | null }): boolean {
  return a.coach !== false
}

const LENGTH_ERROR = `The rule must be 1 to ${COACH_RULE_MAX} characters.`
const ONE_LINE_ERROR = 'The rule must be one line.'
// It becomes a bullet: a heading or a frontmatter fence would change the file's shape.
const START_ERROR = "The rule can't start with #, --- or -."

export function ruleProblem(rule: string): string | null {
  const t = rule.trim()
  if (t.length < 1 || t.length > COACH_RULE_MAX) return LENGTH_ERROR
  if (/[\r\n]/.test(t)) return ONE_LINE_ERROR
  if (t.startsWith('#') || t.startsWith('-')) return START_ERROR
  return null
}

export function normalizeRule(rule: string): string {
  return rule
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?\s]+$/, '')
    .trim()
}

const HEADING_LINE = /^ {0,3}#{1,6}(\s|$)/
const BULLET_LINE = /^\s*(?:[-*+]|\d+\.)\s/
const LINE_PREFIX = /^\s*(?:(?:[-*+]|\d+\.)\s+)?/

/** Lines keep a trailing \r when the file is CRLF, so a join restores it. */
const linesOf = (text: string): string[] => text.split('\n')
const bare = (line: string): string => line.replace(/\r$/, '').trimEnd()

// The text a rule may touch: an agent file's frontmatter is never part of it.
function bodyOf(text: string, kind: 'agent' | 'file'): { head: string; body: string } {
  if (kind === 'file') return { head: '', body: text }
  const s = split(text)
  return s ? { head: s.head, body: s.body } : { head: '', body: text }
}

function matches(body: string, line: string): number[] {
  const want = line.trimEnd()
  return linesOf(body).flatMap((l, i) => (bare(l) === want ? [i] : []))
}

/** One whole line of the editable text, once, not blank and not a heading. */
export function replaceableLine(text: string, line: string, kind: 'agent' | 'file'): boolean {
  if (line.trim() === '' || HEADING_LINE.test(line)) return false
  return matches(bodyOf(text, kind).body, line).length === 1
}

function addBullet(body: string, rule: string, eol: string): string {
  const cr = eol === '\r\n' ? '\r' : ''
  const bullet = `- ${rule}${cr}`
  const blank = cr
  const lines = linesOf(body)
  const h = lines.findIndex((l) => bare(l) === COACH_HEADING)
  if (h < 0) {
    const kept = body.replace(/[\r\n]+$/, '')
    const section = `${COACH_HEADING}${eol}${eol}- ${rule}${eol}`
    return kept === '' ? section : `${kept}${eol}${eol}${section}`
  }
  let end = lines.length
  for (let i = h + 1; i < lines.length; i++) {
    if (HEADING_LINE.test(lines[i])) {
      end = i
      break
    }
  }
  let last = -1
  for (let i = h + 1; i < end; i++) if (BULLET_LINE.test(lines[i])) last = i
  if (last >= 0) {
    lines.splice(last + 1, 0, bullet)
    return lines.join('\n')
  }
  // No bullet yet: start one after the section's text, set off by a blank line.
  let at = h
  for (let i = h + 1; i < end; i++) if (bare(lines[i]) !== '') at = i
  lines.splice(at + 1, 0, blank, bullet)
  return lines.join('\n')
}

/**
 * The file after one coach rule: swaps `replace` when it is one whole line, else adds a bullet under
 * COACH_HEADING. One function for the server's write and the card's diff, so they cannot differ.
 */
export function coachEdit(before: string | null, rule: string, replace: string | null, kind: 'agent' | 'file'): string {
  const text = before ?? ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const { head, body } = bodyOf(text, kind)
  // A frontmatter block ending the file has no newline to put the section after.
  const lead = head !== '' && !head.endsWith('\n') ? head + eol : head
  if (replace !== null && replaceableLine(text, replace, kind)) {
    const lines = linesOf(body)
    const i = matches(body, replace)[0]
    const prefix = LINE_PREFIX.exec(lines[i])?.[0] ?? ''
    lines[i] = `${prefix}${rule}${lines[i].endsWith('\r') ? '\r' : ''}`
    return lead + lines.join('\n')
  }
  return lead + addBullet(body, rule, eol)
}

export function coachMemoryInput(rule: string, quote: string): MemoryInput {
  return { title: rule, description: rule, type: 'feedback', body: `${rule}\n\n**Why:** you said “${quote}”` }
}

export function emptyCoachFile(): CoachFile {
  return { v: 1, proposals: [], agents: {} }
}

/** Run on every write: bounds the file and drops what Undo and dedupe no longer need. */
export function pruneCoach(f: CoachFile, now: number): CoachFile {
  const alive = f.proposals
    .filter((p) => p.status === 'pending' || now - (p.decidedAt ?? p.createdAt) <= COACH_DEDUPE_MS)
    .map((p) => {
      if (!p.applied || now - p.applied.at <= COACH_UNDO_MS) return p
      const { target, path, at } = p.applied
      return { ...p, applied: { target, path, at } }
    })
  const pending = alive.filter((p) => p.status === 'pending').length
  const room = Math.max(0, COACH_KEPT - pending)
  const keep = new Set(
    alive
      .filter((p) => p.status !== 'pending')
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, room)
      .map((p) => p.id)
  )
  const reviewedEntries = Object.entries(f.reviewed ?? {}).filter(
    ([, t]) => typeof t === 'number' && Number.isFinite(t) && now - t <= COACH_WEEK_MS
  )
  const reviewed = reviewedEntries.length > 0 ? Object.fromEntries(reviewedEntries) : undefined
  return {
    v: 1,
    proposals: alive.filter((p) => p.status === 'pending' || keep.has(p.id)),
    agents: f.agents,
    ...(reviewed ? { reviewed } : {})
  }
}
