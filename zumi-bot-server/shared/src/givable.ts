import { ZUMI_BOT_NAME } from './zumiBot'
import { engineCaps, engineOfAgent, type Engine, type EngineCaps } from './engine'
import type { AgentSummary } from './types'

/**
 * The agents a card can go to: loadable, never Zumi Bot (it runs automations, not tasks), and only where the engine has
 * `bridges` (a task chat relies on the to-do bridge's `ask_user` and `ready_for_review`), by name. The board's assignee picker
 * and Night Shift's start both ask this, so a card the picker offers is one the shift can run.
 */
export function givableAgents(agents: readonly AgentSummary[], caps: (e: Engine) => EngineCaps = engineCaps): AgentSummary[] {
  return agents
    .filter((a) => a.error === null && a.name !== ZUMI_BOT_NAME && caps(engineOfAgent(a)).bridges)
    .sort((a, b) => a.name.localeCompare(b.name))
}
