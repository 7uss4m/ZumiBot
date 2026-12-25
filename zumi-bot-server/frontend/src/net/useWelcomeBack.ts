import { useEffect, useRef, useState } from 'react'
import type { WelcomeDigest } from '@zumibot/shared/welcomeBack'
import { pingDue } from '../state/welcomeBack'
import { api } from '../api'

const INPUT_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

/**
 * The Welcome back card that is up, if any. While this tab shows and is used it tells the server so; the server makes
 * the card when that comes after hours with no tab in use, and tells every tab (welcome:changed).
 */
export function useWelcomeBack(connected: boolean): WelcomeDigest | null {
  const [digest, setDigest] = useState<WelcomeDigest | null>(null)
  const connectedBefore = useRef(false)

  useEffect(() => api.welcome.onChanged(setDigest), [])

  useEffect(() => {
    if (!connected) return
    let live = true
    api.welcome.get().then(
      (d) => live && setDigest(d),
      () => {}
    )
    let last = 0
    const ping = (): void => {
      const now = Date.now()
      if (!pingDue(now, last, document.visibilityState === 'visible')) return
      last = now
      // A failed ping is tried again at the next input.
      api.welcome.active().catch(() => (last = 0))
    }
    // Opening the page is a return too, so the card shows before the first click. A reconnect is not: a socket blip in a
    // visible tab nobody uses must not count as the user being here.
    if (!connectedBefore.current) ping()
    connectedBefore.current = true
    for (const e of INPUT_EVENTS) window.addEventListener(e, ping, { capture: true, passive: true })
    document.addEventListener('visibilitychange', ping)
    return () => {
      live = false
      for (const e of INPUT_EVENTS) window.removeEventListener(e, ping, { capture: true })
      document.removeEventListener('visibilitychange', ping)
    }
  }, [connected])

  return digest
}
