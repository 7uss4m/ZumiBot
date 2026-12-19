import { checkPrefix, ruleOfPrefix } from '@zumibot/shared/allowRules'
import { engineOfAgent, type Engine } from '@zumibot/shared/engine'
import { PREFIX_RULE_ENGINES, type RuleSuggestion } from '@zumibot/shared/ruleSuggest'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { ApprovalItem } from './approvals'

// The "Always allow?" hint on a Bash approval card. The server counts past approvals (approvals:suggest); this decides when to
// ask, what the rows hold and which hints the user turned down. See docs/architecture/agents.md.

/** Whose Bash cards may offer a prefix rule, and on which engine (it decides which parts need one: quickPrefixes). */
export interface SuggestTarget {
  agent: string
  engine: Engine
}

/** The agent whose Bash cards may suggest a prefix rule, or null: a Claude agent's turns take CLI rules and ZumiBot applies
 *  them to an Antigravity, ACP or Grok agent's asks (PREFIX_RULE_ENGINES); never Zumi Bot's or a workflow chat's (the Allow
 *  card holds back there too). */
export function suggestAgent(
  agent: Pick<AgentSummary, 'name' | 'error' | 'provider'>,
  chat?: Pick<ChatMeta, 'workflow' | 'workflowTest'>
): SuggestTarget | null {
  if (agent.error !== null || agent.name === '' || agent.name === ZUMI_BOT_NAME) return null
  const engine = engineOfAgent(agent)
  if (!PREFIX_RULE_ENGINES.includes(engine) || chat?.workflow !== undefined || chat?.workflowTest !== undefined) return null
  return { agent: agent.name, engine }
}

/** The quick button's label: "Allow git status:* for this agent", the prefixes joined for several. */
export function quickPrefixLabel(prefixes: readonly string[]): string {
  return `Allow ${prefixes.map((p) => `${p}:*`).join(', ')} for this agent`
}

/** The Bash command a card could suggest a rule for, or null: a pending Bash card with a command. */
export function suggestCommandOf(item: Pick<ApprovalItem, 'toolName' | 'input' | 'status'>): string | null {
  if (item.toolName !== 'Bash' || item.status !== 'pending') return null
  const c = typeof item.input === 'object' && item.input !== null ? (item.input as { command?: unknown }).command : undefined
  return typeof c === 'string' && c.trim() !== '' ? c : null
}

export interface SuggestRow extends RuleSuggestion {
  ticked: boolean
}

/** The card's head line: the example's own words for one suggestion, a shorter one for several. */
export function suggestHead(rows: readonly RuleSuggestion[], agentLabel: string): string {
  if (rows.length === 1) return `You approved ${rows[0].prefix} ${times(rows[0].count)} for ${agentLabel}. Always allow?`
  return `You approved these often for ${agentLabel}. Always allow?`
}

export const times = (n: number): string => (n === 1 ? 'once' : `${n} times`)

/** What a click would store: each ticked row's trimmed prefix once, and each row's problem (null when fine or unticked). The
 *  prefix must still cover the card's command, so the rule allows what the user is looking at. */
export function chosenSuggestions(
  rows: readonly SuggestRow[],
  command: string
): { prefixes: string[]; rules: string[]; errors: (string | null)[] } {
  const prefixes: string[] = []
  const errors = rows.map((r) => {
    if (!r.ticked) return null
    const p = r.prefix.trim()
    const bad = checkPrefix(p, command)
    if (bad === null && !prefixes.includes(p)) prefixes.push(p)
    return bad
  })
  return { prefixes, rules: prefixes.map(ruleOfPrefix), errors }
}

// "Not now" is kept per device: a hint the user turned down never comes back for that agent and prefix.
const KEY = 'zumibot.ruleSuggest.dismissed'
const KEEP = 200

interface Store {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
}

const store = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const keyOf = (agent: string, prefix: string): string => `${agent}\n${prefix}`

function readDismissed(s: Store | null): string[] {
  try {
    const v: unknown = JSON.parse(s?.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** The suggestions the user has not turned down for this agent. */
export function notDismissed<T extends RuleSuggestion>(agent: string, rows: readonly T[], s: Store | null = store()): T[] {
  const gone = new Set(readDismissed(s))
  return rows.filter((r) => !gone.has(keyOf(agent, r.prefix)))
}

/** Remembers "Not now" for these prefixes; the oldest drop once past KEEP. Storage that fails keeps nothing. */
export function dismissSuggestions(agent: string, prefixes: readonly string[], s: Store | null = store()): void {
  const list = readDismissed(s).filter((k) => !prefixes.some((p) => k === keyOf(agent, p)))
  list.push(...prefixes.map((p) => keyOf(agent, p)))
  try {
    s?.setItem(KEY, JSON.stringify(list.slice(-KEEP)))
  } catch {
    // storage unavailable: the hint may show again after a reload
  }
}
