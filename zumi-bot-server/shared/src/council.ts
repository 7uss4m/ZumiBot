import { ENGINE_LABEL, engineCaps, engineOfAgent, roomRefusal, type Engine, type EngineCaps } from './engine'
import type { AgentSummary, ChatMeta } from './types'

export type CouncilPhase = 'answer' | 'critique' | 'final'

/** Stamps an item of a council round; `round` is the id of the user message that started it. */
export interface CouncilStamp {
  round: string
  phase: CouncilPhase
}

export const COUNCIL_MIN_MEMBERS = 2
export const COUNCIL_MAX_MEMBERS = 4
export const COUNCIL_FINAL_TIMEOUT_MS = 300_000

// Fixed text, never CLI output.
export const COUNCIL_TEXT = {
  autoRefused: 'A council room only answers questions you type, so this message was not run.',
  resumeRefused: "A council round can't be resumed. Ask again to start a new round.",
  resend: 'Edit, Resend and Fork are not available in a council room.',
  compact: 'Compact is not available in a council room: every round starts fresh.',
  noAnswers: 'No member could answer, so the council has no final answer.',
  finalFailed: "The council's final answer could not be written."
} as const

export const isCouncil = (chat: Pick<ChatMeta, 'group'>): boolean => chat.group?.mode === 'council'

/** Why these members cannot form a council room, or null: a count outside the range, or a member whose engine has no `rooms`. */
export function councilRefusal(
  members: readonly string[],
  agents: readonly AgentSummary[],
  caps: (e: Engine) => EngineCaps = engineCaps
): string | null {
  if (members.length < COUNCIL_MIN_MEMBERS || members.length > COUNCIL_MAX_MEMBERS) {
    return `A council room needs ${COUNCIL_MIN_MEMBERS} to ${COUNCIL_MAX_MEMBERS} members.`
  }
  for (const m of members) {
    const engine = engineOfAgent(agents.find((a) => a.name === m))
    if (!caps(engine).rooms) return roomRefusal(engine, m)
  }
  return null
}

/** A warning (not a refusal) when all members share one engine: the council then has little to disagree about. */
export function sameEngineWarning(members: readonly string[], agents: readonly AgentSummary[]): string | null {
  if (members.length < 2) return null
  const engines = new Set(members.map((m) => engineOfAgent(agents.find((a) => a.name === m))))
  if (engines.size !== 1) return null
  const [only] = engines
  return `All members run on ${ENGINE_LABEL[only]} — a council works best across engines.`
}
