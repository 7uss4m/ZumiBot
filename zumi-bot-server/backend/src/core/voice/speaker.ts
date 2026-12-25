import type { VoiceSpeech } from '@zumibot/shared/voice'
import { OPENROUTER_ORIGIN } from './transcriber'

export const SPEECH_TIMEOUT_MS = 60_000
/** About 20 minutes of mp3, far past what SPEECH_MAX_CHARS yields; a bigger answer is not audio we asked for. */
export const SPEECH_MAX_AUDIO = 24 * 1024 * 1024

export type SpeakResult = { ok: true; audio: Buffer } | { ok: false; error: 'off' | 'upstream' | 'timeout' }

export interface Speaker {
  /** mp3 bytes for the text. Never throws; the text, the audio and the key stay out of logs (a failure logs the status and length). */
  speak(text: string, s: Pick<VoiceSpeech, 'voice' | 'model' | 'speed'>, signal?: AbortSignal): Promise<SpeakResult>
}

export interface SpeakerDeps {
  key(): Promise<string | null>
  /** Only the dev hook sets this (see testVoiceOrigin); the default is OpenRouter. */
  origin?: string
  fetch?: typeof fetch
  timeoutMs?: number
  log?(line: string): void
}

/** ElevenLabs text to speech through OpenRouter's /audio/speech (OpenAI-compatible; the answer is raw audio, not JSON). */
export function createSpeaker(d: SpeakerDeps): Speaker {
  const fetchFn = d.fetch ?? fetch
  const log = d.log ?? ((l: string) => console.error(l))
  const origin = d.origin ?? OPENROUTER_ORIGIN
  const timeoutMs = d.timeoutMs ?? SPEECH_TIMEOUT_MS

  return {
    speak: async (text, s, signal) => {
      const key = await d.key()
      if (!key) return { ok: false, error: 'off' }
      const timeout = AbortSignal.timeout(timeoutMs)
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout
      const failed = (what: string, err?: unknown): SpeakResult => {
        if (timeout.aborted) {
          log(`speech: timed out (${text.length} chars)`)
          return { ok: false, error: 'timeout' }
        }
        // The name only: a message could quote the request.
        if (!signal?.aborted) log(`speech: ${what} (${err instanceof Error ? err.name : 'error'}, ${text.length} chars)`)
        return { ok: false, error: 'upstream' }
      }
      let res: Response
      try {
        res = await fetchFn(`${origin}/api/v1/audio/speech`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: s.model,
            input: text,
            voice: s.voice,
            response_format: 'mp3',
            speed: s.speed,
            provider: { zdr: true }
          }),
          signal: both
        })
      } catch (err) {
        return failed('request failed', err)
      }
      if (!res.ok) {
        // The error body is never read; cancel it so the connection isn't held open.
        void res.body?.cancel().catch(() => {})
        log(`speech: HTTP ${res.status} (${text.length} chars)`)
        return { ok: false, error: 'upstream' }
      }
      // A proxy's HTML page or a JSON error with status 200 must not be played.
      const type = (res.headers.get('content-type') ?? '').toLowerCase()
      if (!type.startsWith('audio/')) {
        void res.body?.cancel().catch(() => {})
        log(`speech: the answer was not audio (${text.length} chars)`)
        return { ok: false, error: 'upstream' }
      }
      const declared = Number(res.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > SPEECH_MAX_AUDIO) {
        void res.body?.cancel().catch(() => {})
        log(`speech: the answer was too large (${text.length} chars)`)
        return { ok: false, error: 'upstream' }
      }
      let audio: Buffer
      try {
        audio = Buffer.from(await res.arrayBuffer())
      } catch (err) {
        return failed('reading the answer failed', err)
      }
      if (audio.length === 0 || audio.length > SPEECH_MAX_AUDIO) {
        log(`speech: the answer had ${audio.length === 0 ? 'no' : 'too much'} audio (${text.length} chars)`)
        return { ok: false, error: 'upstream' }
      }
      return { ok: true, audio }
    }
  }
}
