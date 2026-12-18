import { useEffect, useSyncExternalStore } from 'react'
import { islandBridge } from './net/island'
import { createIslandStore, type IslandState, type WakeBefore, type WakeRestore } from './state/islandStore'

export interface IslandWakeHost {
  getBefore(): WakeBefore | null
  restore: WakeRestore
}

let wakeHost: IslandWakeHost | null = null

/** Connects App's current popup/view accessors for wake start capture and wake end restore. */
export function registerIslandWakeHost(host: IslandWakeHost): () => void {
  wakeHost = host
  return () => {
    if (wakeHost === host) wakeHost = null
  }
}

// One store for the page: inert when `islandBridge` is null (every page but the island).
export const islandStore = createIslandStore({
  bridge: islandBridge,
  getWakeBefore: () => wakeHost?.getBefore() ?? null,
  onWakeRestore: (target, commit) => {
    if (wakeHost) wakeHost.restore(target, commit)
    else commit()
  }
})

export function useIsland(): IslandState {
  return useSyncExternalStore(islandStore.subscribe, islandStore.getState)
}

/** Marks the document as the island page so its CSS applies. */
export function useIslandEffects(): void {
  useEffect(() => {
    if (islandBridge) document.documentElement.classList.add('island-page')
  }, [])
}
