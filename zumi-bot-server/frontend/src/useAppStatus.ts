import { useEffect, useSyncExternalStore } from 'react'
import type { Accent, ThemePref } from '@zumibot/shared/types'
import { api } from './api'
import { islandBridge } from './net/island'
import { createAppStatusStore, type AppStatusState } from './state/appStatusStore'
import { editorTarget } from './state/editorLink'
import { missionFromPath } from './state/route'
import { applyAccent, applyTheme, cacheAccent, cacheTheme } from './theme'

// Pages that draw none of the app's lists or views (the island, the Mission Control pop-out): they skip account reads.
const noApp = islandBridge !== null || missionFromPath(location.pathname)?.popout === true

// One store for the page: watches connection status, server mode, grace timer and usage updates.
export const appStatusStore = createAppStatusStore({
  onStatus: (cb) => api.connection.onStatus(cb),
  getMode: () => api.session.mode(),
  onMode: (m) => editorTarget.setMode(m, location.hostname),
  claudeStatus: () => api.app.claudeStatus(),
  getTheme: () => api.app.getTheme(),
  setTheme: (t) => api.app.setTheme(t),
  getAccent: () => api.app.getAccent(),
  setAccent: (a) => api.app.setAccent(a),
  account: () => api.app.account(),
  onUsageChanged: (cb) => api.usage.onChanged(() => cb()),
  noApp
})

export function useAppStatus(): AppStatusState {
  return useSyncExternalStore(appStatusStore.subscribe, appStatusStore.getState)
}

/** Applies theme and accent to the DOM and cache on change, and mirrors cross-window storage updates in pageMode. */
export function useAppStatusEffects(pageMode: boolean): void {
  const { theme, accent } = useAppStatus()
  // The chosen theme shows on the page, is kept for the next load's first paint, and reaches the desktop shell's window.
  useEffect(() => {
    if (theme === null) return
    applyTheme(theme)
    cacheTheme(theme)
    api.desktop?.setTheme(theme)
  }, [theme])
  useEffect(() => {
    if (accent === null) return
    applyAccent(accent)
    cacheAccent(accent)
  }, [accent])
  // The island and pop-out windows share the main window's origin: their page loads the theme once, so a change made in
  // the main window's Settings reaches them through the cached key's storage event. The color theme travels the same way.
  useEffect(() => {
    if (!pageMode) return // the island and the popouts follow the theme the main window picks
    const onStorage = (e: StorageEvent): void => {
      appStatusStore.mirrorStorage(e.key, e.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [pageMode])
}

// Stable module-level actions (matching App's former useCallback(..., []) identities).
export const report = (e: unknown): void => appStatusStore.report(e)
export const quiet = (e: unknown): void => appStatusStore.quiet(e)
export const loadAccount = (): void => appStatusStore.loadAccount()
export const changeTheme = (theme: ThemePref): void => appStatusStore.changeTheme(theme)
export const changeAccent = (accent: Accent): void => appStatusStore.changeAccent(accent)
export const setClaudePath = (path: string | null): void => appStatusStore.setClaudePath(path)
export const setError = (error: string | null, load?: boolean): void => appStatusStore.setError(error, load)
