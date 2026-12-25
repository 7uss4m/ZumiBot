import { useSyncExternalStore } from 'react'
import { panelPage } from './net/panel'
import { popoutChatId } from './net/popout'
import { createNavigationStore, parseLocation, type NavigationState } from './state/navigationStore'
import { loadRailMode, saveRailMode } from './state/railMode'

// The address the page was loaded at (a reload, or a saved link), parsed once at load.
export const initialLocation = parseLocation(location.pathname, location.search)

// A chat popped out into a window of its own (`/chat/<id>?popout=1`): it has no rail, so it never overwrites the main window's.
const popout = popoutChatId !== null || panelPage

// One store for the page: view, rail mode, overlays (Settings, Archived, To-dos, Inbox, Voice, Mission Control), and URL route slices.
export const navigationStore = createNavigationStore({
  initialLocation,
  savedRailMode: loadRailMode(),
  saveRailMode: (m) => {
    if (!popout) saveRailMode(m)
  }
})

export function useNavigation(): NavigationState {
  return useSyncExternalStore(navigationStore.subscribe, navigationStore.getState)
}
