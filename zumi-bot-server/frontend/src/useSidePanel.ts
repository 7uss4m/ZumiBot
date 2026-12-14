import { useSyncExternalStore } from 'react'
import { createSidePanelStore, type SidePanelState } from './state/sidePanelStore'

// One store for the page: right side panel view, focus targets, terminal asks, and browser follow-ups.
export const sidePanelStore = createSidePanelStore()

export function useSidePanel(): SidePanelState {
  return useSyncExternalStore(sidePanelStore.subscribe, sidePanelStore.getState)
}
