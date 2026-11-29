import { useEffect, useState } from 'react'
import { turnKey, type TurnCost } from '@zumibot/shared/missionControl'
import { api } from '../api'

const none: ReadonlyMap<string, TurnCost> = new Map()

/**
 * The cost of every chat and agent's current or last turn, by `turnKey`. Each connect loads the server's table and
 * replaces the map; the pushes after it update single turns. Off (not connected, or the page that reads it is closed)
 * it holds nothing and listens to nothing.
 */
export function useTurnCosts(connected: boolean): ReadonlyMap<string, TurnCost> {
  const [costs, setCosts] = useState<ReadonlyMap<string, TurnCost>>(none)
  useEffect(() => {
    if (!connected) {
      setCosts(none)
      return
    }
    let loaded = false
    // A push that lands before the load's answer is older than the table in it (one socket keeps the order), so it is dropped.
    const off = api.chats.onTurnCost((c) => {
      if (loaded) setCosts((prev) => new Map(prev).set(turnKey(c.chatId, c.agent), c))
    })
    api.chats.turnCosts().then(
      (list) => {
        loaded = true
        setCosts(new Map(list.map((c) => [turnKey(c.chatId, c.agent), c])))
      },
      () => {
        loaded = true // no table: the pushes still fill the map in
      }
    )
    return off
  }, [connected])
  return costs
}
