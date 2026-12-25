import { useEffect, useRef } from 'react'
import { islandBridge } from '../net/island'
import { followSnowPref } from '../snow'
import type { PileSpec } from '../snowEngine'

// Where snow piles up, and how high at most: the message box gets the big drift, Settings' cards a thin one.
const PILES: PileSpec[] = [
  { selector: '.composer-box', maxH: 90 },
  { selector: '.set-card', maxH: 34 }
]

/** Snow for the main pane or the guest page: flakes over the parent's background, under its content (styles/main.css,
 *  `.snow-host`; the parent needs a stacking context), and piles on the panels. Not in the island, a small see-through
 *  window over other apps. */
export function SnowLayer() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => (islandBridge === null && ref.current ? followSnowPref(ref.current, PILES) : undefined), [])
  return <div ref={ref} className="snow-host" aria-hidden="true" />
}
