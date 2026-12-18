import { useEffect, useState } from 'react'
import type { ChatConflictMap } from '@zumibot/shared/conflicts'
import { api } from './api'

/**
 * Cross-worktree conflicts per chat: loaded via `chats:conflicts` on connect/reconnect and updated live from server
 * pushes. Returns an empty map while disconnected before the first load.
 */
export function useConflicts(connected: boolean): ChatConflictMap {
  const [conflicts, setConflicts] = useState<ChatConflictMap>({})
  useEffect(() => {
    if (!connected) return
    let live = true
    let pushed = false
    // Subscribe before fetching so no push between the two is missed; a push that arrives first supersedes the fetch.
    const off = api.chats.onConflicts((next) => {
      if (!live) return
      pushed = true
      setConflicts(next)
    })
    api.chats.conflicts().then(
      (next) => {
        if (live && !pushed) setConflicts(next)
      },
      () => {}
    )
    return () => {
      live = false
      off()
    }
  }, [connected])
  return conflicts
}
