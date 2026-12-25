import { isArchived } from '@zumibot/shared/archive'
import { isGroup, type AgentSummary, type ChatItem, type ChatMeta } from '@zumibot/shared/types'
import { isUnread } from '@zumibot/shared/unread'

export const RECENT_MAX = 8

/** Shown instead of sending a typed `/btw` from the island, whose popup has no side panel. */
export const ISLAND_BTW_NOTICE = 'Side questions open in ZumiBot'
/** The same for a typed `/run-workflow`: the popup has no workflow list and no run to open. */
export const ISLAND_RUN_WORKFLOW_NOTICE = 'Workflows start in ZumiBot'

export interface IslandMarks {
  working: boolean
  waiting: number
  unread: boolean
  /** A chat's last turn failed and the user has not seen it since. Absent in rows that do not track it. */
  failed?: boolean
}

/** One status dot of the hidden island's bar; the first that applies wins, most urgent first. */
export type IslandDot = 'waiting' | 'failed' | 'unread' | 'working' | 'idle'

export function islandDot(m: IslandMarks): IslandDot {
  if (m.waiting > 0) return 'waiting'
  if (m.failed) return 'failed'
  if (m.unread) return 'unread'
  if (m.working) return 'working'
  return 'idle'
}

/**
 * The peek after new marks: `start` an agent whose waiting count rose (only while hidden), `end` the current one once its
 * agent waits no more, else leave it (its timer ends it).
 */
export function peekStep(
  prev: Readonly<Record<string, number>> | null,
  next: Readonly<Record<string, number>>,
  current: string | null,
  hidden: boolean
): { kind: 'start'; agent: string } | { kind: 'end' } | { kind: 'keep' } {
  const who = peekAgent(prev, next)
  if (who !== null && hidden) return { kind: 'start', agent: who }
  if (current !== null && (next[current] ?? 0) === 0) return { kind: 'end' }
  return { kind: 'keep' }
}

/** How long the hidden bar peeks when an agent starts waiting for the user. */
export const PEEK_MS = 4000

/**
 * The agent the bar should peek for: the first whose waiting count rose since the last marks. `prev` null (the page just
 * loaded) never peeks, so a reload does not replay old asks.
 */
export function peekAgent(prev: Readonly<Record<string, number>> | null, next: Readonly<Record<string, number>>): string | null {
  if (prev === null) return null
  for (const [name, n] of Object.entries(next)) if (n > (prev[name] ?? 0)) return name
  return null
}
export type IslandTarget = { kind: 'chat'; chatId: string } | { kind: 'new' }

/** What the island lists for an agent: its plain single chats. Asked, unkept workflow and archived chats are not the user's to open. */
export function islandChats(chats: readonly ChatMeta[], agent: string): ChatMeta[] {
  return chats
    .filter(
      (c) => !isGroup(c) && c.agentName === agent && !isArchived(c) && !c.asked && (!c.workflow || c.workflow.keep) && !c.workflowTest
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function islandMarks(chats: readonly ChatMeta[], agent: string, approvals: Record<string, number>): IslandMarks {
  const mine = islandChats(chats, agent)
  return {
    working: mine.some((c) => c.inFlight),
    waiting: mine.reduce((n, c) => n + (approvals[c.id] ?? 0), 0),
    unread: mine.some(isUnread),
    failed: mine.some((c) => c.failedAt !== undefined && c.failedAt > (c.seenAt ?? 0))
  }
}

/** The icon's click: a waiting chat first (the oldest has waited longest), then where the user left off, then what is new. */
export function chatToOpen(
  chats: readonly ChatMeta[],
  agent: string,
  approvals: Record<string, number>,
  remembered: IslandTarget | undefined
): IslandTarget {
  const mine = islandChats(chats, agent)
  const waiting = mine.filter((c) => (approvals[c.id] ?? 0) > 0).sort((a, b) => a.updatedAt - b.updatedAt)[0]
  if (waiting) return { kind: 'chat', chatId: waiting.id }
  if (remembered && (remembered.kind === 'new' || mine.some((c) => c.id === remembered.chatId))) return remembered
  const next = mine.find(isUnread) ?? mine[0]
  return next ? { kind: 'chat', chatId: next.id } : { kind: 'new' }
}

export function recentChats(chats: readonly ChatMeta[], agent: string): ChatMeta[] {
  return islandChats(chats, agent).slice(0, RECENT_MAX)
}

/** The picked agents that can still run, in the user's order. */
export function islandAgents(picks: readonly string[], agents: readonly AgentSummary[]): AgentSummary[] {
  const out: AgentSummary[] = []
  for (const name of picks) {
    const a = agents.find((x) => x.name === name)
    if (a && a.error === null) out.push(a)
  }
  return out
}

/**
 * The agent whose popup the island shows: a picked agent, or the one a voice request just went to (its chat opens in the
 * popup though the agent isn't on the strip). Never one that is gone or broken.
 */
export function popupAgentOf(
  open: string | null,
  picks: readonly string[],
  voiceAgent: string | null,
  agents: readonly Pick<AgentSummary, 'name' | 'error'>[]
): string | null {
  if (open === null || (!picks.includes(open) && open !== voiceAgent)) return null
  return agents.some((a) => a.name === open && a.error === null) ? open : null
}

/** What the top dock's Dynamic Island shows, most important first: an ask, then every agent (hover, popup), voice, work, rest. */
export type IslandActivity =
  | { kind: 'all' }
  | { kind: 'ask'; agent: string }
  | { kind: 'listening' }
  | { kind: 'working'; agent: string }
  | { kind: 'rest' }

export function islandActivity(o: {
  agents: readonly { name: string; marks: IslandMarks }[]
  expanded: boolean
  listening: boolean
}): IslandActivity {
  // An ask stays while the pointer is on it, or its Allow button would turn into the agent row under the mouse.
  const asking = o.agents.find((a) => a.marks.waiting > 0)
  if (asking) return { kind: 'ask', agent: asking.name }
  if (o.expanded) return { kind: 'all' }
  if (o.listening) return { kind: 'listening' }
  const working = o.agents.find((a) => a.marks.working)
  if (working) return { kind: 'working', agent: working.name }
  return { kind: 'rest' }
}

export type PendingApproval = Extract<ChatItem, { type: 'approval' }>

/** The newest card still waiting in a chat's items, if any. */
export function pendingApproval(items: readonly ChatItem[]): PendingApproval | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.type === 'approval' && it.status === 'pending') return it
  }
  return null
}

/** Questions and plans need the chat; a plain tool call can be allowed or denied right in the island. */
export function answerableInIsland(a: Pick<PendingApproval, 'toolName' | 'onceOnly'>): boolean {
  return a.toolName !== 'AskUserQuestion' && a.toolName !== 'ExitPlanMode'
}

const field = (input: unknown, key: string): string | null => {
  if (!input || typeof input !== 'object') return null
  const v = (input as Record<string, unknown>)[key]
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/** The island's one-line ask: a verb for the first line and what it acts on for the second. */
export function askSummary(a: Pick<PendingApproval, 'toolName' | 'input' | 'description'>): { verb: string; what: string } {
  if (a.toolName === 'AskUserQuestion') return { verb: 'has a question', what: 'Open to answer' }
  if (a.toolName === 'ExitPlanMode') return { verb: 'has a plan', what: 'Open to review' }
  const cmd = field(a.input, 'command')
  if (cmd) return { verb: 'wants to run', what: cmd.split('\n')[0]! }
  const file = field(a.input, 'file_path') ?? field(a.input, 'path')
  if (file) return { verb: a.toolName === 'Read' ? 'wants to read' : 'wants to edit', what: file.split('/').pop()! }
  const url = field(a.input, 'url')
  if (url) return { verb: 'wants to open', what: url }
  return { verb: 'wants to use', what: a.description?.split('\n')[0] ?? a.toolName.replace(/^mcp__/, '') }
}
