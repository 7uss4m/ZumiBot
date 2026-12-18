import { useSyncExternalStore } from 'react'
import { api } from './api'
import { createRoutinesStore, type RoutinesState } from './state/routinesStore'

// One store for the page: App's resync loads it on every connect, and `routines:changed` pushes replace it.
export const routinesStore = createRoutinesStore({
  list: () => api.routines.list(),
  onChanged: (cb) => api.routines.onChanged(cb)
})

export function useRoutines(): RoutinesState {
  return useSyncExternalStore(routinesStore.subscribe, routinesStore.getState)
}
