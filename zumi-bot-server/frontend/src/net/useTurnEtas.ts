import { useEffect, useState } from 'react'
import { turnKey } from '@zumibot/shared/missionControl'
import type { TurnEta } from '@zumibot/shared/turnEta'
import { applyTurnEta } from '../state/turnEtaMap'
import { api } from '../api'

const none: ReadonlyMap<string, TurnEta> = new Map()

// Reload on reconnect so ended turns cannot linger.
export function useTurnEtas(connected: boolean): ReadonlyMap<string, TurnEta> {
  const [etas, setEtas] = useState<ReadonlyMap<string, TurnEta>>(none)
  useEffect(() => {
    if (!connected) {
      setEtas(none)
      return
    }
    let active = true
    let loaded = false
    // A push that lands before the load's answer is older than the table in it (one socket keeps the order), so it is dropped.
    const off = api.chats.onTurnEta((c) => {
      if (active && loaded) setEtas((prev) => applyTurnEta(prev, c))
    })
    api.chats.turnEtas().then(
      (list) => {
        if (!active) return
        loaded = true
        setEtas(new Map(list.map((c) => [turnKey(c.chatId, c.agent), c])))
      },
      () => {
        loaded = true // no table: the pushes still fill the map in
      }
    )
    return () => {
      active = false
      off()
    }
  }, [connected])
  return etas
}
