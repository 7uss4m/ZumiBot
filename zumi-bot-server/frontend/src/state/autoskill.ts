import type { AutoskillKind, AutoskillSuggestion } from '@zumibot/shared/autoskill'
import { engineOfAgent } from '@zumibot/shared/engine'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { MAKE_REPEATABLE } from './makeRepeatable'
import { pathFor } from './route'

// Autoskill's Inbox offer (docs/architecture/autoskill.md): the pick goes to Zumi Bot's /make-repeatable with every example chat.

/** What the card offers, the model's pick first: a command needs its agent to exist; a skill needs a Claude agent or none. */
export function autoskillKinds(s: AutoskillSuggestion, agents: readonly AgentSummary[]): AutoskillKind[] {
  const agent = s.agent === null ? null : (agents.find((a) => a.name === s.agent) ?? null)
  const out: AutoskillKind[] = []
  if (agent !== null) out.push('command')
  // Codex, ACP and the rest load no Claude Code skills; a gone agent's chats can still teach one.
  if (agent === null || engineOfAgent(agent) === 'claude') out.push('skill')
  return out.sort((a, b) => (a === s.kind ? -1 : b === s.kind ? 1 : 0))
}

/** The text sent to Zumi Bot, or null when none of the example chats is left. Starts with the command, or the pick is dropped. */
export function autoskillText(s: AutoskillSuggestion, kind: AutoskillKind, chats: readonly Pick<ChatMeta, 'id'>[]): string | null {
  const ids = s.chatIds.filter((id) => chats.some((c) => c.id === id))
  if (ids.length === 0) return null
  return `/${MAKE_REPEATABLE} ${kind} ${ids.map(pathFor).join(' ')}\nAutoskill found this request in each of them: ${s.name}: ${s.summary}`
}

export const AUTOSKILL_KIND_LABEL: Record<AutoskillKind, string> = { skill: 'Make skill', command: 'Make /command' }
