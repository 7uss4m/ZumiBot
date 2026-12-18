import { UNDO_MS } from '@zumibot/shared/inbox'
import {
  COACH_PENDING_MAX,
  COACH_UNDO_MS,
  COACH_WEEK_MS,
  coachEdit,
  coachMemoryInput,
  ruleProblem,
  type CoachApplyItem,
  type CoachEntry,
  type CoachPreview,
  type CoachProposal,
  type CoachReviewResult,
  type CoachTarget
} from '@zumibot/shared/coach'
import { diffLines } from '@zumibot/shared/lineDiff'
import { indexLine, newMemoryFile, serializeNewMemory } from '@zumibot/shared/memory'
import { mentionLabel } from './agentNames'
import { rowsFromHunks, rowsFromTexts, type Row } from './filesPanel'

const CONTEXT = 2

/**
 * The file as it will be after Apply with this rule, built with the server's own functions so the card cannot show
 * what the write will not do. A memory is a new file, so the "file" is the memory plus its index line.
 */
export function coachAfter(preview: CoachPreview, proposal: CoachProposal, rule: string): string {
  const r = rule.trim()
  if (preview.target === 'memory') {
    const input = coachMemoryInput(r, proposal.quote)
    const { file, name } = newMemoryFile(input.type, input.title, new Set())
    return `${serializeNewMemory(name, input)}\n${indexLine(input.title, file, input.description)}\n`
  }
  return coachEdit(preview.before, r, proposal.replace ?? null, preview.target === 'agent' ? 'agent' : 'file')
}

/** Changed lines with two lines of context; a gap between two hunks is one `…` row. */
export function diffRows(before: string, after: string): Row[] {
  const hunks = diffLines(before, after, CONTEXT)
  if (hunks.length === 0) return rowsFromTexts(before, after)
  const rows: Row[] = []
  hunks.forEach((h, i) => {
    const part = rowsFromHunks([h]).filter((r) => r.kind !== 'hunk')
    if (i > 0) rows.push({ kind: 'hunk', text: '…' })
    rows.push(...part)
  })
  return rows
}

export function coachRows(preview: CoachPreview, proposal: CoachProposal, rule: string): Row[] {
  return diffRows(preview.before ?? '', coachAfter(preview, proposal, rule))
}

/** The proposal's own target when it is offered, else the first one that is. */
export function defaultTarget(entry: CoachEntry): CoachTarget {
  const own = entry.proposal.target
  return entry.previews.some((p) => p.target === own) ? own : (entry.previews[0]?.target ?? own)
}

/** What a decided proposal's target is called, as the preview's label was (decided entries carry no previews). */
export function targetLabel(target: CoachTarget, agent: string): string {
  switch (target) {
    case 'agent':
      return `${mentionLabel(agent)}'s instructions`
    case 'memory':
      return `${mentionLabel(agent)}'s memory`
    case 'project':
      return 'Project CLAUDE.md'
    case 'everyone':
      return 'Your CLAUDE.md (all agents)'
  }
}

export interface DecidedRow {
  id: string
  text: string
  undo: boolean
}

/** How long a decided proposal stays on the page: an applied one for the server's Undo window, a dismissed one for the toast's. */
const staysFor = (p: CoachProposal): number | null =>
  p.status === 'applied' ? (p.applied === undefined ? null : COACH_UNDO_MS) : p.status === 'dismissed' ? UNDO_MS : null

const decidedAt = (p: CoachProposal): number => (p.status === 'applied' ? (p.applied?.at ?? p.decidedAt ?? 0) : (p.decidedAt ?? 0))

/** The recently decided ones: applied within 24 h (`✓ Added to <label>`), dismissed within 6 s (`Dismissed`), newest first. */
export function decidedRows(entries: readonly CoachEntry[], now: number): DecidedRow[] {
  return entries
    .map((e) => e.proposal)
    .filter((p) => {
      const stay = staysFor(p)
      return stay !== null && now - decidedAt(p) < stay
    })
    .sort((a, b) => decidedAt(b) - decidedAt(a))
    .map((p) =>
      p.status === 'applied' && p.applied
        ? // before/after are what the server's Undo compares: without them it can only say "Too late".
          {
            id: p.id,
            text: `✓ Added to ${targetLabel(p.applied.target, p.agent)}`,
            undo: p.applied.before !== undefined && p.applied.after !== undefined
          }
        : { id: p.id, text: 'Dismissed', undo: true }
    )
}

/**
 * The answered lines still worth showing: one whose proposal has a decided row (applied or dismissed, see decidedRows) is
 * left out, since that row says it with Undo. A proposal that is pending again (undone) has no decided row, so its line
 * would show here; the page releases it when the Undo settles, see releaseLine.
 */
export function linesBesideDecided<T extends { key: string }>(lines: readonly T[], entries: readonly CoachEntry[]): T[] {
  const decided = new Set(entries.filter((e) => e.proposal.status !== 'pending').map((e) => `coach:${e.proposal.id}`))
  return lines.filter((l) => !decided.has(l.key))
}

/** Milliseconds until the next decided row leaves, so the page redraws then; null when none will. */
export function decidedExpiry(entries: readonly CoachEntry[], now: number): number | null {
  const left = entries.flatMap((e) => {
    const stay = staysFor(e.proposal)
    if (stay === null) return []
    const ms = decidedAt(e.proposal) + stay - now
    return ms > 0 ? [ms] : []
  })
  return left.length === 0 ? null : Math.min(...left)
}

export type CoachBatchFilter = 'all' | 'down-week'

export interface CoachDraft {
  rule: string
  target: CoachTarget
}

/** True when a proposal came from a 👎 rating within the last 7 days. */
export function isDownThisWeek(p: CoachProposal, now: number): boolean {
  return p.rated === 'down' && now - p.createdAt <= COACH_WEEK_MS
}

/** Pending Coach entries filtered by batch mode (`all` or `down-week`) and optional agent name. */
export function filterCoachEntries(
  entries: readonly CoachEntry[],
  filter: CoachBatchFilter,
  agent: string | null,
  now: number
): CoachEntry[] {
  return entries.filter((e) => {
    if (e.proposal.status !== 'pending') return false
    if (filter === 'down-week' && !isDownThisWeek(e.proposal, now)) return false
    if (agent !== null && e.proposal.agent !== agent) return false
    return true
  })
}

/** Unique agents with pending Coach entries, ordered by count descending then name. */
export function coachAgents(entries: readonly CoachEntry[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const e of entries) {
    if (e.proposal.status !== 'pending') continue
    counts.set(e.proposal.agent, (counts.get(e.proposal.agent) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Builds the `coach:applyMany` payload from filtered pending entries and any card-level rule/target edits. */
export function buildBatchApplyItems(
  entries: readonly CoachEntry[],
  drafts: Readonly<Record<string, CoachDraft>>
): { ready: CoachApplyItem[]; invalid: number } {
  const ready: CoachApplyItem[] = []
  let invalid = 0
  for (const e of entries) {
    if (e.proposal.status !== 'pending') continue
    const draft = drafts[e.proposal.id]
    const rule = draft?.rule ?? e.proposal.rule
    // If the user explicitly picked a target whose preview vanished after a reload, skip rather than silently switching targets.
    const preview =
      draft !== undefined
        ? e.previews.find((p) => p.target === draft.target)
        : (e.previews.find((p) => p.target === defaultTarget(e)) ?? e.previews[0])
    if (!preview || ruleProblem(rule) !== null) {
      invalid++
      continue
    }
    ready.push({ id: e.proposal.id, target: preview.target, rule: rule.trim(), hash: preview.hash })
  }
  return { ready, invalid }
}

/** Short status line shown after clicking "Review all 👎 this week". */
export function reviewWeekSummary(r: CoachReviewResult): string {
  if (r.reviewed === 0) {
    return r.capped
      ? `Inbox is full (${COACH_PENDING_MAX} Coach suggestions). Apply or dismiss some first.`
      : 'No unreviewed 👎 ratings from this week.'
  }
  if (r.proposed === 0) return `Reviewed ${r.reviewed} 👎 from this week · no new rules needed.`
  const noun = r.proposed === 1 ? 'suggestion' : 'suggestions'
  return `Reviewed ${r.reviewed} 👎 from this week · ${r.proposed} new ${noun}${r.capped ? ' (Inbox cap reached)' : ''}.`
}
