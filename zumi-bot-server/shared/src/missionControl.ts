// Cost of a chat's current or last turn, per chat and agent (a room member, or a single chat's own agent).
export interface TurnCost {
  chatId: string
  agent: string
  usd: number
  startedAt: number
  endedAt?: number
}

// At most about two `chats:turnCost` events a second per turn; the turn's end is never held back.
export const TURN_COST_THROTTLE_MS = 500

// NUL cannot appear in a chat id or an agent name, so the pair never collides.
export const turnKey = (chatId: string, agent: string): string => `${chatId}\u0000${agent}`
