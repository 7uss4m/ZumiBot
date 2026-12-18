import { useCallback, useEffect, useState } from 'react'
import type { MiniAppShareLink } from '@zumibot/shared/miniAppShare'
import { api } from '../api'

/** The live share links of one Mini-App, re-read when the server says they changed. */
export function useMiniAppShares(appId: string): { links: MiniAppShareLink[]; reload: () => void } {
  const [links, setLinks] = useState<MiniAppShareLink[]>([])
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    let live = true
    api.miniapps.shares(appId).then(
      (l) => live && setLinks(l),
      () => undefined // a convenience list: the next change event or reload tries again
    )
    return () => {
      live = false
    }
  }, [appId, tick])

  useEffect(
    () =>
      api.miniapps.onSharesChanged((e) => {
        if (e.appId === appId) setTick((n) => n + 1)
      }),
    [appId]
  )
  useEffect(() => () => setLinks([]), [appId])

  return { links, reload }
}
