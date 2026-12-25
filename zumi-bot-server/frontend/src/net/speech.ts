import { SPEECH_ROUTE } from '@zumibot/shared/voice'
import type { SpeechError } from '../state/speech'
import { redirectToLogin } from './signedOut'

export type SpeechResult = { ok: true; audio: Blob } | { ok: false; error: SpeechError }

const BY_STATUS: Record<number, SpeechError> = { 413: 'too-large', 429: 'busy', 503: 'off', 502: 'upstream', 504: 'timeout' }

/** Asks the server to read `text` (already plain and cut, see speechText). An abort reads as 'aborted': its caller stopped it. */
export async function fetchSpeech(
  fetchImpl: typeof fetch,
  text: string,
  signal: AbortSignal,
  onSignedOut: () => void = redirectToLogin,
  chatId?: string
): Promise<SpeechResult> {
  let res: Response
  try {
    res = await fetchImpl(SPEECH_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatId ? { text, chatId } : { text, preview: true }),
      signal
    })
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'AbortError' ? 'aborted' : 'network' }
  }
  if (res.status === 401) {
    onSignedOut()
    return { ok: false, error: 'failed' }
  }
  if (!res.ok) return { ok: false, error: BY_STATUS[res.status] ?? 'failed' }
  // A proxy's HTML page is not audio.
  if (!(res.headers.get('content-type') ?? '').toLowerCase().startsWith('audio/')) return { ok: false, error: 'failed' }
  try {
    return { ok: true, audio: await res.blob() }
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'AbortError' ? 'aborted' : 'network' }
  }
}
