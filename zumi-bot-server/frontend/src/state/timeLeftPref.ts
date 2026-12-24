import { useSyncExternalStore } from 'react'

const KEY = 'zumibot.timeLeft'
const listeners = new Set<() => void>()
// Holds the choice when storage is blocked, so this page still follows the switch.
let unsaved: boolean | null = null

/** On unless this device turned it off: it only hides a hint here, so it lives in localStorage, not on the server. */
export function loadTimeLeft(): boolean {
  if (unsaved !== null) return unsaved
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

export function saveTimeLeft(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'off')
    unsaved = null
  } catch {
    unsaved = on
  }
  for (const l of listeners) l()
}

/** Calls back on a change made here or in another tab. */
export function onTimeLeftChange(cb: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) cb()
  }
  listeners.add(cb)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('storage', onStorage)
  }
}

export const useTimeLeftOn = (): boolean => useSyncExternalStore(onTimeLeftChange, loadTimeLeft)
