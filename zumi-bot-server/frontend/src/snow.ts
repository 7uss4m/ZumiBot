// The app's side of the snow (snowEngine.ts): starts it where SnowLayer asks, follows Settings and other tabs.

import { SNOW_KEY, snowEnabled, snowValue, startPiles, startSnow, type PileSpec } from './snowEngine'

export { snowEnabled }

let stopSnow: (() => void) | null = null
let snowHost: HTMLElement | undefined
let snowPiles: PileSpec[] = []

function syncSnow(on = snowEnabled()): void {
  if (on && !stopSnow) {
    const flakes = startSnow(snowHost)
    const piles = startPiles(snowPiles)
    stopSnow = () => {
      flakes()
      piles()
    }
  } else if (!on && stopSnow) {
    stopSnow()
    stopSnow = null
  }
}

/** Shows the snow when this browser wants it: flakes in host (the whole page without one), piles on the panels piles
 *  names. Follows a change made in another tab. One at a time: the returned stop ends it. */
export function followSnowPref(host: HTMLElement | undefined, piles: PileSpec[]): () => void {
  stopSnow?.()
  stopSnow = null
  snowHost = host
  snowPiles = piles
  syncSnow()
  const onStorage = (e: StorageEvent) => {
    if (e.key === SNOW_KEY || e.key === null) syncSnow()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener('storage', onStorage)
    if (snowHost !== host) return
    stopSnow?.()
    stopSnow = null
    snowHost = undefined
  }
}

export function setSnow(on: boolean): void {
  try {
    localStorage.setItem(SNOW_KEY, snowValue(on))
  } catch {
    // storage blocked: this page still follows; the next load starts with snow again
  }
  syncSnow(on)
}
