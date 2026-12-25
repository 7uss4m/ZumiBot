import { ZUMI_BOT_NAME } from './zumiBot'
import { engineCaps, engineOfAgent, isLocalAgent, type Engine, type EngineCaps } from './engine'
import type { AgentSummary } from './types'

/** A Local agent set to Chat only: it has no tools to work on a card with. */
export const chatOnly = (a: AgentSummary): boolean => isLocalAgent(a) && a.localTools !== 'core'

/**
 * The agents a card can go to: loadable, never Zumi Bot (it runs automations, not tasks), and only where the engine has
 * `bridges` (a task chat relies on the to-do bridge's `ask_user` and `ready_for_review`), by name. The board's assignee picker
 * asks this; Night Shift starts only `openGivableAgents`.
 */
export function givableAgents(agents: readonly AgentSummary[], caps: (e: Engine) => EngineCaps = engineCaps): AgentSummary[] {
  return agents
    .filter((a) => a.error === null && a.name !== ZUMI_BOT_NAME && caps(engineOfAgent(a)).bridges && !chatOnly(a))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The givable agents whose chats are not private: the ones Night Shift may start and a card's comment may ask. A Local agent works
 * on a card only when the user hands it one: a shift opens a pull request from the chat, and an answer goes on the shared board.
 */
export const openGivableAgents = (agents: readonly AgentSummary[], caps: (e: Engine) => EngineCaps = engineCaps): AgentSummary[] =>
  givableAgents(agents, caps).filter((a) => !isLocalAgent(a))
