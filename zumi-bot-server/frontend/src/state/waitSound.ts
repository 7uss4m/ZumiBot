// The tone that plays when an approval card starts waiting. A view preference of this device, so it lives in
// localStorage like the rail mode, never on the server.

export interface WaitSoundPrefs {
  enabled: boolean
  /** Each agent gets its own pitch, taken from its name. */
  perAgent: boolean
}

const KEY = 'zumibot.waitSound'

export const DEFAULT_WAIT_SOUND: WaitSoundPrefs = { enabled: false, perAgent: false }

export function parseWaitSound(raw: string | null): WaitSoundPrefs {
  if (raw === null) return DEFAULT_WAIT_SOUND
  try {
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null) return DEFAULT_WAIT_SOUND
    const o = v as Record<string, unknown>
    return { enabled: o.enabled === true, perAgent: o.perAgent === true }
  } catch {
    return DEFAULT_WAIT_SOUND
  }
}

export function loadWaitSound(): WaitSoundPrefs {
  try {
    return parseWaitSound(localStorage.getItem(KEY))
  } catch {
    return DEFAULT_WAIT_SOUND
  }
}

export function saveWaitSound(p: WaitSoundPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    // storage unavailable: the choice just isn't remembered
  }
}

/** The chats whose pending count went up: a new card is waiting there. A fall or no change is silent. */
export function risenChats(prev: Record<string, number>, next: Record<string, number>): string[] {
  return Object.keys(next).filter((id) => (next[id] ?? 0) > (prev[id] ?? 0))
}

// A major pentatonic run: any two pitches sound pleasant and stay apart enough to tell by ear.
export const TONE_HZ = [523.25, 587.33, 659.25, 783.99, 880, 1046.5] as const
export const DEFAULT_TONE_HZ = 659.25

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0
  return h
}

/** The pitch for a chat's agent. Without the per-agent option, or for a room (no single agent), the one default. */
export function toneFor(agentName: string | undefined, perAgent: boolean): number {
  if (!perAgent || !agentName) return DEFAULT_TONE_HZ
  return TONE_HZ[hash(agentName) % TONE_HZ.length] ?? DEFAULT_TONE_HZ
}
