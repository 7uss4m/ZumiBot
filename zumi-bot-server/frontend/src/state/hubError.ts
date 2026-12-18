import { isHubUnreachable } from '@zumibot/shared/hub'
import type { PeersView } from '@zumibot/shared/peers'

/** The app's error strip. `load`: a list that failed to load by itself, not something the user did. */
export interface AppError {
  text: string
  load: boolean
}

/** Whether the strip offers Retry: only a hub that does not answer can be asked again as a whole. */
export const canRetryHub = (e: AppError | null): boolean => isHubUnreachable(e?.text)

export const HUB_BACK_TEXT = 'The hub is back. Your last change may not be saved: check it, then try again.'

/**
 * The strip once the peers view says how the hub is: a failed load clears when it answers (it loads again by itself). A
 * failed change stays until the user has seen it, and after their own Retry (`asked`) says so.
 */
export function errorAfterHub(e: AppError | null, view: PeersView, asked = false): AppError | null {
  if (!e || !canRetryHub(e) || (view.hub && view.hub.state !== 'ok' && view.hub.state !== 'off')) return e
  if (e.load) return null
  return asked ? { text: HUB_BACK_TEXT, load: false } : e
}
