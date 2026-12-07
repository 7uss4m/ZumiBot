import { TEACH_MAX_STEPS, TEACH_SAY_MAX, type TeachKind } from '@zumibot/shared/teach'

// ---- key frames: when the screen has moved on to a new step ----

/** A sample is a small grey picture of the screen (SAMPLE_W × SAMPLE_H bytes, 0-255). */
export const SAMPLE_W = 32
export const SAMPLE_H = 18
export const SAMPLE_MS = 500
/** Mean change (of 255) from the last key frame that counts as a new screen. */
export const CHANGE_MIN = 12
/** Mean change between two samples in a row under which the screen has settled (no animation, no scrolling). */
export const SETTLED_MAX = 3
/** Least time between two automatic key frames, so a flurry of clicks is one step. */
export const KEY_GAP_MS = 2000

/** Mean absolute difference of two samples, 0-255; samples of different sizes count as fully changed. */
export function changeScore(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 255
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
  return sum / a.length
}

/** Luma of RGBA pixels, one byte each. */
export function toGrey(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length >> 2)
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2])
  return out
}

export interface KeyState {
  /** The sample at the last key frame; null before the first. */
  key: Uint8Array | null
  keyAt: number
  /** The sample before this one, to tell a settled screen from a moving one. */
  prev: Uint8Array | null
}
export const NO_KEY: KeyState = { key: null, keyAt: -Infinity, prev: null }

/**
 * Feeds one sample. `take` is true when this sample should become a key frame: the first sample, or a screen that differs
 * from the last key frame, has stopped moving, and comes at least KEY_GAP_MS after it. The caller records `take` with
 * `keyTaken` once the frame is really kept, so a failed grab is tried again on the next sample.
 */
export function feedSample(s: KeyState, sample: Uint8Array, now: number): { state: KeyState; take: boolean } {
  const settled = s.prev !== null && changeScore(s.prev, sample) < SETTLED_MAX
  const state = { ...s, prev: sample }
  if (s.key === null) return { state, take: true }
  const take = settled && now - s.keyAt >= KEY_GAP_MS && changeScore(s.key, sample) >= CHANGE_MIN
  return { state, take }
}

export const keyTaken = (s: KeyState, sample: Uint8Array, now: number): KeyState => ({ ...s, key: sample, keyAt: now })

// ---- the session ----

export interface TeachStep {
  id: string
  frame: Blob
  /** An object URL for the thumbnail; revoked when the step goes. */
  thumb: string
  /** Narration recorded while this step's screen showed; null with no mic or a clip too short to send. */
  audio: Blob | null
  audioType: string
  say: string
  /** transcribing: waiting for the transcript; failed: it did not come, the user may type instead. */
  status: 'transcribing' | 'done' | 'failed'
}

export type TeachPhase =
  { kind: 'setup' } | { kind: 'starting' } | { kind: 'recording'; startedAt: number } | { kind: 'review' } | { kind: 'sending' }

/** Clips shorter than this are silence or a click; the voice route refuses nothing, but they waste a call. */
export const MIN_CLIP_MS = 600

/** What the step counter says while recording. */
export const stepsLabel = (n: number): string =>
  n >= TEACH_MAX_STEPS ? `${n}/${TEACH_MAX_STEPS} steps · limit reached` : `${n}/${TEACH_MAX_STEPS} steps`

export const editSay = (steps: readonly TeachStep[], id: string, say: string): TeachStep[] =>
  steps.map((s) => (s.id === id ? { ...s, say: say.slice(0, TEACH_SAY_MAX), status: s.status === 'transcribing' ? s.status : 'done' } : s))

export const removeStep = (steps: readonly TeachStep[], id: string): TeachStep[] => steps.filter((s) => s.id !== id)

/** The transcript lands on its step; a transcript after the user already typed there is added after the typing, never over it. */
export function transcribed(steps: readonly TeachStep[], id: string, text: string | null): TeachStep[] {
  return steps.map((s) => {
    if (s.id !== id) return s
    if (text === null) return { ...s, status: 'failed' }
    const say = s.say.trim() === '' ? text : `${s.say.trim()} ${text}`
    return { ...s, say: say.slice(0, TEACH_SAY_MAX), status: 'done' }
  })
}

/** Why Send waits, or null. */
export function sendBlocker(steps: readonly TeachStep[]): string | null {
  if (steps.length === 0) return 'No steps were kept'
  if (steps.some((s) => s.status === 'transcribing')) return 'Writing down what you said…'
  return null
}

export const KIND_LABELS: Record<TeachKind, string> = { skill: 'Skill', workflow: 'Workflow', any: 'Let Zumi Bot choose' }
