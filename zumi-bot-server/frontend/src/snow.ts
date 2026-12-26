// The app's side of the snow (snowEngine.ts): starts it where SnowLayer asks, follows the Falling snow switch.

import { startPiles, startSnow, type PileSpec } from './snowEngine'
import { loadUiPref, onUiPrefsChange } from './state/uiPrefs'

let stopSnow: (() => void) | null = null
let snowHost: HTMLElement | undefined
let snowPiles: PileSpec[] = []

function syncSnow(): void {
  const on = loadUiPref('snow')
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

/** Shows the snow when the user wants it: flakes in host (the whole page without one), piles on the panels piles
 *  names. Follows every later change of the switch. One at a time: the returned stop ends it. */
export function followSnowPref(host: HTMLElement | undefined, piles: PileSpec[]): () => void {
  stopSnow?.()
  stopSnow = null
  snowHost = host
  snowPiles = piles
  syncSnow()
  const off = onUiPrefsChange(syncSnow)
  return () => {
    off()
    if (snowHost !== host) return
    stopSnow?.()
    stopSnow = null
    snowHost = undefined
  }
}
