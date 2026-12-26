import { useSyncExternalStore } from 'react'
import { UI_PREFS, type UiPrefs } from '@zumibot/shared/uiPrefs'
import { SNOW_KEY } from '../snowEngine'

// The look-and-feel switches. The server holds the choice, so every device and Chrome's side panel (whose framed page has a
// storage of its own) follow it; localStorage keeps the last known one, for the first paint and the sign-in pages' snow.

const KEYS: Record<keyof UiPrefs, string> = { snow: SNOW_KEY, undoSend: 'zumibot.undoSend', timeLeft: 'zumibot.timeLeft' }
const listeners = new Set<() => void>()
// What storage would not take (blocked in a framed page): this page still follows.
const unsaved: Partial<UiPrefs> = {}

/** On unless turned off. */
export function loadUiPref(name: keyof UiPrefs): boolean {
  const kept = unsaved[name]
  if (kept !== undefined) return kept
  try {
    return localStorage.getItem(KEYS[name]) !== 'off'
  } catch {
    return true
  }
}

/** Takes these values on this page and keeps them for its next load; the server is not told. */
export function applyUiPrefs(prefs: Partial<UiPrefs>): void {
  for (const name of UI_PREFS) {
    const on = prefs[name]
    if (on === undefined) continue
    try {
      localStorage.setItem(KEYS[name], on ? 'on' : 'off')
      delete unsaved[name]
    } catch {
      unsaved[name] = on
    }
  }
  for (const l of [...listeners]) l()
}

/** Calls back on a change made here or in another tab. */
export function onUiPrefsChange(cb: () => void): () => void {
  const onStorage = (e: StorageEvent): void => {
    if (e.key === null || Object.values(KEYS).includes(e.key)) cb()
  }
  listeners.add(cb)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('storage', onStorage)
  }
}

export const useUiPref = (name: keyof UiPrefs): boolean => useSyncExternalStore(onUiPrefsChange, () => loadUiPref(name))

export interface UiPrefsServer {
  get(): Promise<Partial<UiPrefs>>
  set(patch: Partial<UiPrefs>): Promise<Partial<UiPrefs>>
  onChanged(cb: (prefs: Partial<UiPrefs>) => void): void
  onStatus(cb: (status: string) => void): void
}

let server: UiPrefsServer | null = null
// A change made or heard after a request was sent is newer than its answer.
let asked = 0

/** Follows the server from now on. Called once per page. */
export function followServerPrefs(s: UiPrefsServer): void {
  if (server) return
  server = s
  s.onChanged((prefs) => {
    asked++
    applyUiPrefs(prefs)
  })
  // Asked on every connect: a change made while the socket was down is missed.
  s.onStatus((status) => {
    if (status !== 'connected') return
    const mine = ++asked
    s.get()
      .then(async (held) => {
        if (mine !== asked) return
        // Turned off here before the server kept these: handed over once, never over a choice it holds.
        const mineOff = UI_PREFS.filter((name) => held[name] === undefined && !loadUiPref(name))
        applyUiPrefs(held)
        if (mineOff.length > 0) await s.set(Object.fromEntries(mineOff.map((name) => [name, false])))
      })
      .catch(() => {}) // the next connect asks again
  })
}

/** The user's change: shown at once, and undone when the server does not take it. */
export async function changeUiPref(name: keyof UiPrefs, on: boolean): Promise<void> {
  asked++
  applyUiPrefs({ [name]: on })
  try {
    await server?.set({ [name]: on })
  } catch {
    applyUiPrefs({ [name]: !on })
  }
}
