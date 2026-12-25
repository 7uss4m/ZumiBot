import type { TurnEta } from '@zumibot/shared/turnEta'
import { turnKey } from '@zumibot/shared/missionControl'
export function applyTurnEta(prev: ReadonlyMap<string, TurnEta>, e: TurnEta): ReadonlyMap<string, TurnEta> {
  const next = new Map(prev)
  const key = turnKey(e.chatId, e.agent)
  if (e.endedAt !== undefined) next.delete(key)
  else next.set(key, e)
  return next
}
