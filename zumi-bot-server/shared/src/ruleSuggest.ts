import { checkPrefix, commandParts, coveredBy, isSafePart, programError, ruleOfPrefix, suggestPrefix } from './allowRules'
import type { AuditRecord } from './audit'

// Remembered-rule suggestions: an approval card for a Bash command offers "Always allow" once the user has approved commands
// starting the same way often enough for this agent. The counts come from the audit log. See docs/architecture/agents.md.

/** How many past approvals a prefix needs before the card suggests remembering it. */
export const SUGGEST_MIN_APPROVALS = 5
/** At most this many suggestions per card: one per part of the command. */
export const SUGGEST_MAX = 3
/** Distinct approved commands kept per agent, so one chatty agent cannot grow the index without end. */
export const SUGGEST_COMMANDS_MAX = 2_000

export interface RuleSuggestion {
  /** The part of the card's command the prefix is for. */
  part: string
  /** The suggested prefix (`suggestPrefix`); the rule is `Bash(<prefix>:*)`. */
  prefix: string
  /** Past approvals of this agent's commands that the prefix covers. */
  count: number
}

/** The Bash command a record approved by hand, or null: a click on a card (any scope but a workflow step's). A rule's or the
 *  mode's allow is not the user's choice, so it does not count. */
export function approvedCommandOf(r: Pick<AuditRecord, 'tool' | 'decision' | 'input' | 'runKind'>): string | null {
  if (r.tool !== 'Bash' || r.runKind === 'side' || r.decision.kind !== 'approvedByUser' || r.decision.scope === 'step') return null
  const c = typeof r.input === 'object' && r.input !== null ? (r.input as { command?: unknown }).command : undefined
  return typeof c === 'string' && c.trim() !== '' ? c : null
}

/**
 * What to suggest for `command`: for each part a rule could allow (not a read-only helper, a shell or wrapper, or one `held`
 * already covers), its suggested prefix and how many approved commands (`approved`: command → times) have a part it covers.
 * Only prefixes reaching `min`, most approved first.
 */
export function suggestRules(
  command: string,
  approved: ReadonlyMap<string, number>,
  held: readonly string[],
  min = SUGGEST_MIN_APPROVALS
): RuleSuggestion[] {
  const out: RuleSuggestion[] = []
  for (const part of commandParts(command)) {
    if (isSafePart(part) || programError(part) !== null || coveredBy(part, held) !== null) continue
    const prefix = suggestPrefix(part)
    if (prefix === '' || checkPrefix(prefix, command) !== null || out.some((s) => s.prefix === prefix)) continue
    const rule = [ruleOfPrefix(prefix)]
    let count = 0
    for (const [cmd, n] of approved) if (commandParts(cmd).some((p) => coveredBy(p, rule) !== null)) count += n
    if (count >= min) out.push({ part, prefix, count })
  }
  return out.sort((a, b) => b.count - a.count).slice(0, SUGGEST_MAX)
}
