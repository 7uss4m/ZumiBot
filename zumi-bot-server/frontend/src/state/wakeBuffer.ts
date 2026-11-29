// What the shell said about one wake capture, kept so a voice view that mounts after it still gets the clip: the shell sends
// `start` and a short `clip` back to back when the page was not ready, and the view only exists a render later. Pure.
import type { IslandWakeEvent } from '@zumibot/shared/island'

/** The shell caps a capture at 60 s; a wake talk with no clip, no-speech or cancel by then has lost something. */
export const WAKE_TIMEOUT_MS = 75_000

export interface WakeBuffer {
  startedAt: number
  /** The last level; 0 until one arrives. */
  level: number
  /** The first clip, no-speech or cancel; the capture is over after it. */
  terminal: Exclude<IslandWakeEvent, { phase: 'start' | 'level' }> | null
  /** The voice view started the wake talk (the machine reached wake listening). It waits for talk settings, which may never load. */
  talkStarted: boolean
}

export const wakeBufferStart = (now: number): WakeBuffer => ({ startedAt: now, level: 0, terminal: null, talkStarted: false })

export const wakeBufferTalkStarted = (b: WakeBuffer): WakeBuffer => ({ ...b, talkStarted: true })

/** Takes one event of the capture in; a second terminal event or any event after the first is ignored. */
export function wakeBufferPush(b: WakeBuffer, e: IslandWakeEvent): WakeBuffer {
  if (b.terminal !== null || e.phase === 'start') return b
  if (e.phase === 'level') return { ...b, level: e.level }
  return { ...b, terminal: e }
}

/** What a late subscriber is told, in order: the last level, then how the capture ended (if it has). */
export function wakeReplay(b: WakeBuffer): IslandWakeEvent[] {
  const out: IslandWakeEvent[] = []
  if (b.level > 0 && b.terminal === null) out.push({ phase: 'level', level: b.level })
  if (b.terminal !== null) out.push(b.terminal)
  return out
}

/**
 * Whether a wake talk should end itself at the cap: nothing ended the capture, or the clip came but the talk never started
 * to take it (its settings never loaded), so no machine will ever end it. A started talk with its clip ends on its own.
 */
export const wakeTimedOut = (startedAt: number, now: number, terminalSeen: boolean, talkStarted: boolean): boolean =>
  now - startedAt >= WAKE_TIMEOUT_MS && (!terminalSeen || !talkStarted)
