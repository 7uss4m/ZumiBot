import type { WakeStatus } from '@zumibot/shared/island'

export interface WakeInputs {
  /** The "Live listening" setting. */
  setting: boolean
  /** A server is connected (the island host has an origin). */
  connected: boolean
  /** The app page said its build handles wake clips and voice requests work there. */
  usable: boolean
  /** Screen locked or asleep. */
  locked: boolean
  /** The wake process crashed too often this session. */
  crashedOut: boolean
  /** The wake page has no microphone. */
  micError: boolean
  /** A voice request runs on the island. */
  voice: boolean
  /** A wake capture is in progress. */
  capturing: boolean
}

/** The wake page and process exist. */
export const wakeRunning = (i: WakeInputs): boolean => i.setting && i.connected && i.usable && !i.locked && !i.crashedOut

/** The keyword is armed: never during a voice request (it would hear its own words) or a capture. */
export const wakeListening = (i: WakeInputs): boolean => wakeRunning(i) && !i.voice && !i.capturing && !i.micError

export function wakeStatusOf(i: WakeInputs): WakeStatus {
  if (!i.setting) return 'off'
  if (!i.usable) return 'not-usable'
  if (i.crashedOut) return 'crashed'
  if (i.micError) return 'mic-error'
  return 'listening'
}

export const CRASH_LIMIT = 3
export const CRASH_WINDOW_MS = 10 * 60_000

/** False once the process has been restarted 3 times within 10 minutes (`restarts` are the times of those restarts). */
export function crashAllowed(restarts: readonly number[], now: number): boolean {
  return restarts.filter((t) => now - t < CRASH_WINDOW_MS).length < CRASH_LIMIT
}
