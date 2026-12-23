import { useEffect, useState } from 'react'
import type { TeleportProgress } from '@zumibot/shared/teleport'
import { api } from './api'
import { withProgress, type Progresses } from './state/teleport'
import { useConnected } from './useConnected'

const none: Progresses = {}

/** How far each chat on its way is. Dropped with the socket: an end missed while it was down would leave a bar forever. */
export function useTeleport(onEnd: (e: TeleportProgress) => void): Progresses {
  const connected = useConnected()
  const [all, setAll] = useState<Progresses>(none)
  useEffect(() => {
    if (!connected) return
    const off = api.teleport.onProgress((e) => {
      setAll((cur) => withProgress(cur, e))
      onEnd(e)
    })
    return () => {
      off()
      setAll(none)
    }
    // onEnd only writes to a store: the first one does.
  }, [connected])
  return all
}
