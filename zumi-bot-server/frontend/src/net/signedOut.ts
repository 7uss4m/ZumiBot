import { loginPath } from '@zumibot/shared/appPaths'
import { clearDrafts, sessionDrafts } from '../state/draftStore'

// What runs when the session is gone: callers register a last-moment save, then the page goes to /login.
let beforeLeave: () => void = () => {}

export function onBeforeSignedOut(fn: () => void): void {
  beforeLeave = fn
}

// The user's own sign-out closes every socket of the session, before its request returns and again while the page is
// navigating to /login: a socket's expiry redirect (to /login?next=, keeping drafts) then would replace the sign-out's. So
// from the sign-out's start the page is leaving, and only a failed request turns this back off.
let signingOut = false

export function setSigningOut(on: boolean): void {
  signingOut = on
}

/**
 * persist = the session expired (drafts survive the redirect, and the sign-in comes back to `here`: a chat, a popout);
 * false = the user signed out, so nothing is kept for the next sign-in, which starts at the root.
 */
export function redirectToLogin(
  assign: (url: string) => void = (url) => location.assign(url),
  persist = true,
  storage: Storage | null = sessionDrafts(),
  here: string | null = typeof location === 'undefined' ? null : location.pathname + location.search
): void {
  if (persist && signingOut) return
  if (!persist) signingOut = true
  if (persist) {
    try {
      beforeLeave()
    } catch {
      // saving drafts is best effort; the redirect must still happen
    }
  } else {
    clearDrafts(storage)
  }
  assign(persist ? loginPath(here) : loginPath(null))
}
