import { ENGINE_LABEL, engineOfAgent, SWITCH_ENGINES, type SwitchEngine } from './engine'
import { limitHit, lastTurn } from './limitResume'
import type { AgentSummary, ChatItem, ChatMeta } from './types'
import { ZUMI_BOT_NAME } from './zumiBot'

/** Fixed refusals of Continue on… (docs/architecture/usage-limit-waits.md). */
export const CONTINUE_TEXT = {
  notSingle: 'Not a single chat',
  readOnly: 'This chat is read-only',
  zumiBot: 'Zumi Bot runs on Claude only.',
  notClaude: "This chat's agent does not run on Claude.",
  already: (engine: SwitchEngine) => `This chat already runs on ${ENGINE_LABEL[engine]}.`,
  workflow: 'This chat belongs to a workflow.',
  noAgent: (name: string) => `No agent named ${name}`
} as const

type ChatFields = Pick<ChatMeta, 'agentName' | 'group' | 'asked' | 'engine' | 'workflow'>

/** On another engine until a known reset time, including the button's turn. No `at` means the chat stays where it moved. */
export function engineReturnPending(chat: Pick<ChatMeta, 'engine' | 'engineReturn'>): boolean {
  return chat.engine !== undefined && chat.engineReturn?.at !== undefined
}

/**
 * The next turn of a moved chat reseeds on Claude: the return time has passed and the button's turn (`once`) is already
 * done. Until that turn starts, `engine` still names the engine it moved to.
 */
export function engineReturnDue(chat: Pick<ChatMeta, 'group' | 'engine' | 'engineReturn'>, now: number): boolean {
  const back = chat.engineReturn
  if (!back || chat.group || back.once || back.at === undefined) return false
  return chat.engine !== undefined && back.at <= now
}

/**
 * Why a chat can't continue on `target`, or null when it can: a single chat, not an A→B ask, whose loadable agent runs on
 * Claude (never Zumi Bot, whose deny rules and automations exist only on Claude runs) and that does not run on `target`
 * already. A chat moved to one engine may move on to another; it still returns to Claude at the same time.
 */
export function continueRefusal(chat: ChatFields, agents: readonly AgentSummary[], target: SwitchEngine): string | null {
  if (chat.group) return CONTINUE_TEXT.notSingle
  if (chat.asked) return CONTINUE_TEXT.readOnly
  if (chat.workflow) return CONTINUE_TEXT.workflow
  if (chat.agentName === ZUMI_BOT_NAME) return CONTINUE_TEXT.zumiBot
  const agent = agents.find((a) => a.name === chat.agentName)
  if (!agent || agent.error) return CONTINUE_TEXT.noAgent(chat.agentName)
  if (engineOfAgent(agent) !== 'claude') return CONTINUE_TEXT.notClaude
  if (chat.engine === target) return CONTINUE_TEXT.already(target)
  return null
}

/**
 * The engines the limit notice `itemId` offers Continue on now, in `SWITCH_ENGINES` order: each found on the server and one
 * the chat may go to (above), and only on the notice in the chat's last turn, which the limit stopped. An older notice is
 * history: its work went on since.
 */
export function continueTargets(
  chat: ChatFields,
  agents: readonly AgentSummary[],
  items: readonly ChatItem[],
  itemId: string,
  found: ReadonlySet<SwitchEngine>
): SwitchEngine[] {
  const turn = lastTurn(items)
  if (!turn || !limitHit(turn.items)) return []
  if (!turn.items.some((i) => i.id === itemId && i.type === 'error' && i.limit !== undefined && !i.limit.compact)) return []
  return SWITCH_ENGINES.filter((e) => found.has(e) && continueRefusal(chat, agents, e) === null)
}

/**
 * The switch targets found on the server, from each CLI's report (undefined: not asked yet). A Record, so a new native
 * engine in `SWITCH_ENGINES` must say where its report comes from before the limit notice can offer it.
 */
export function foundTargets(info: Record<SwitchEngine, { found: boolean } | undefined>): ReadonlySet<SwitchEngine> {
  return new Set(SWITCH_ENGINES.filter((e) => info[e]?.found === true))
}
