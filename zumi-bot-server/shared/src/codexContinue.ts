import { engineOfAgent } from './engine'
import { limitHit, lastTurn } from './limitResume'
import { CLONE_TITLE_MAX, UNTITLED_CHAT } from './roomClone'
import type { AgentSummary, ChatItem, ChatMeta } from './types'
import { ZUMI_BOT_NAME } from './zumiBot'

/** Fixed refusals of Continue on Codex (docs/architecture/usage-limit-waits.md). */
export const CODEX_CONTINUE_TEXT = {
  notSingle: 'Not a single chat',
  readOnly: 'This chat is read-only',
  zumiBot: 'Zumi Bot runs on Claude only.',
  notClaude: "This chat's agent does not run on Claude.",
  already: 'This chat already runs on Codex.',
  noAgent: (name: string) => `No agent named ${name}`
} as const

type ChatFields = Pick<ChatMeta, 'agentName' | 'group' | 'asked' | 'engine'>

/**
 * Why a chat can't continue on Codex, or null when it can: a single chat, not an A→B ask, whose loadable agent runs on
 * Claude (never Zumi Bot, whose deny rules and automations exist only on Claude runs) and that does not run on Codex already.
 */
export function codexContinueRefusal(chat: ChatFields, agents: readonly AgentSummary[]): string | null {
  if (chat.group) return CODEX_CONTINUE_TEXT.notSingle
  if (chat.asked) return CODEX_CONTINUE_TEXT.readOnly
  if (chat.agentName === ZUMI_BOT_NAME) return CODEX_CONTINUE_TEXT.zumiBot
  const agent = agents.find((a) => a.name === chat.agentName)
  if (!agent || agent.error) return CODEX_CONTINUE_TEXT.noAgent(chat.agentName)
  if (engineOfAgent(agent) !== 'claude') return CODEX_CONTINUE_TEXT.notClaude
  if (chat.engine === 'codex') return CODEX_CONTINUE_TEXT.already
  return null
}

/**
 * Whether the limit notice `itemId` offers Continue on Codex now: the chat can go (above), Codex is found on the server, and
 * the notice is in the chat's last turn, which the limit stopped. An older notice is history: its work went on since.
 */
export function codexContinueOffered(
  chat: ChatFields,
  agents: readonly AgentSummary[],
  items: readonly ChatItem[],
  itemId: string,
  codexFound: boolean
): boolean {
  if (!codexFound || codexContinueRefusal(chat, agents) !== null) return false
  const turn = lastTurn(items)
  if (!turn || !limitHit(turn.items)) return false
  return turn.items.some((i) => i.id === itemId && i.type === 'error' && i.limit !== undefined && !i.limit.compact)
}

/** The new chat's default name: the source's, marked as the Codex one. */
export function codexChatTitle(title: string): string {
  const mark = ' (Codex)'
  return (title.trim() || UNTITLED_CHAT).slice(0, CLONE_TITLE_MAX - mark.length) + mark
}
