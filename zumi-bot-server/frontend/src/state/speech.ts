import type { VoiceSpeech } from '@zumibot/shared/voice'

export type SpeechError = 'off' | 'busy' | 'too-large' | 'upstream' | 'timeout' | 'network' | 'failed' | 'aborted' | 'playback'

export const SPEECH_ERROR_COPY: Record<Exclude<SpeechError, 'aborted'>, string> = {
  off: 'Reading aloud is off. Turn it on in Settings › Voice.',
  busy: 'Too many plays at once. Try again in a moment.',
  'too-large': 'This reply is too long to read.',
  upstream: "OpenRouter couldn't read this reply.",
  timeout: 'OpenRouter took too long to answer.',
  network: "Couldn't reach the server.",
  failed: "Couldn't read this reply.",
  playback: "This browser couldn't play the audio."
}

/** One player for the whole page: at most one reply is read at a time. `id` is the item being read, or a preview's id. */
export type PlayerState =
  | { phase: 'idle' }
  | { phase: 'loading' | 'playing'; id: string; run: number }
  | { phase: 'error'; id: string; error: Exclude<SpeechError, 'aborted'> }

export type PlayerEvent =
  | { type: 'press'; id: string }
  | { type: 'stop' }
  | { type: 'loaded'; run: number }
  | { type: 'ended'; run: number }
  | { type: 'failed'; run: number; error: SpeechError }

export type PlayerEffect = { type: 'cancel' } | { type: 'start'; id: string; run: number }

/**
 * Pressing the reply being loaded or read stops it; pressing another stops the first and starts it. Events carry the
 * run they belong to, so a late answer for a stopped play is ignored (its effect already cancelled it).
 */
export function stepPlayer(s: PlayerState, e: PlayerEvent, nextRun: number): { state: PlayerState; effects: PlayerEffect[] } {
  const live = s.phase === 'loading' || s.phase === 'playing' ? s : null
  switch (e.type) {
    case 'press':
      if (live && live.id === e.id) return { state: { phase: 'idle' }, effects: [{ type: 'cancel' }] }
      return {
        state: { phase: 'loading', id: e.id, run: nextRun },
        effects: [...(live ? [{ type: 'cancel' } as const] : []), { type: 'start', id: e.id, run: nextRun }]
      }
    case 'stop':
      return { state: { phase: 'idle' }, effects: live ? [{ type: 'cancel' }] : [] }
    case 'loaded':
      if (!live || live.run !== e.run || live.phase !== 'loading') return { state: s, effects: [] }
      return { state: { ...live, phase: 'playing' }, effects: [] }
    case 'ended':
      if (!live || live.run !== e.run) return { state: s, effects: [] }
      return { state: { phase: 'idle' }, effects: [] }
    case 'failed':
      if (!live || live.run !== e.run) return { state: s, effects: [] }
      if (e.error === 'aborted') return { state: { phase: 'idle' }, effects: [] }
      return { state: { phase: 'error', id: live.id, error: e.error }, effects: [] }
  }
}

/** What the button for `id` shows. */
export function phaseFor(s: PlayerState, id: string): 'idle' | 'loading' | 'playing' | 'error' {
  return 'id' in s && s.id === id ? s.phase : 'idle'
}

/** Audio already fetched is kept per reply and setting, so playing a reply again is not billed again. */
export const speechCacheKey = (id: string, text: string, s: Pick<VoiceSpeech, 'voice' | 'model' | 'speed'>): string =>
  `${id}\u0000${s.model}\u0000${s.voice}\u0000${s.speed}\u0000${text.length}`

/**
 * A small LRU of blob URLs. `put` answers the URLs pushed out, for the caller to revoke (the page owns the URLs; this
 * stays pure).
 */
export class SpeechCache {
  private readonly map = new Map<string, string>()
  constructor(private readonly max = 12) {}
  get(key: string): string | undefined {
    const url = this.map.get(key)
    if (url !== undefined) {
      this.map.delete(key)
      this.map.set(key, url)
    }
    return url
  }
  put(key: string, url: string): string[] {
    const gone: string[] = []
    const old = this.map.get(key)
    if (old !== undefined && old !== url) gone.push(old)
    this.map.delete(key)
    this.map.set(key, url)
    while (this.map.size > this.max) {
      const [k, v] = this.map.entries().next().value as [string, string]
      this.map.delete(k)
      gone.push(v)
    }
    return gone
  }
  get size(): number {
    return this.map.size
  }
}
