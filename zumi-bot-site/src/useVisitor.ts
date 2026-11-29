import { useEffect, useState } from 'react'
import { archFromHint, detectVisitor, type Arch, type Visitor } from './downloads.ts'

// Chromium's client hints; other browsers have none, and the user agent alone has to do.
interface UaData {
  platform?: string
  getHighEntropyValues?: (hints: string[]) => Promise<Record<string, unknown>>
}

/**
 * The visitor's system from the user agent, then their CPU when the browser will say (Chromium only). Both start
 * unknown, as in the prerendered page, so hydration matches; the effect fills them in right after.
 */
export function useVisitor(): { visitor: Visitor; arch: Arch | null } {
  const [visitor, setVisitor] = useState<Visitor>('unknown')
  const [arch, setArch] = useState<Arch | null>(null)

  useEffect(() => {
    const ua = (navigator as Navigator & { userAgentData?: UaData }).userAgentData
    setVisitor(detectVisitor({ userAgent: navigator.userAgent, platform: ua?.platform, maxTouchPoints: navigator.maxTouchPoints }))
    if (!ua?.getHighEntropyValues) return
    let live = true
    ua.getHighEntropyValues(['architecture', 'bitness'])
      .then((v) => {
        if (live) setArch(archFromHint(v.architecture, v.bitness))
      })
      .catch(() => {}) // no hint: the default build stays featured
    return () => {
      live = false
    }
  }, [])

  return { visitor, arch }
}
