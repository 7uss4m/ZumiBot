import {
  VOICE_CLEAN_HEADER,
  VOICE_LANG_HEADER,
  VOICE_CHAT_HEADER,
  VOICE_NO_CHAT,
  VOICE_ROUTE,
  VOICE_WAKE_HEADER,
  type VoiceCleanMode,
  type VoiceLang
} from '@zumibot/shared/voice'
import type { VoiceError } from '../state/dictation'
import { redirectToLogin } from './signedOut'

export type TranscribeResult = { ok: true; text: string; notWake?: boolean } | { ok: false; error: VoiceError }

const BY_STATUS: Record<number, VoiceError> = { 413: 'too-large', 429: 'busy', 503: 'off', 502: 'upstream', 504: 'timeout' }

/**
 * Posts the raw clip (like uploadFile, so a proxy's HTML error needs no parsing). An abort reads as 'failed': its caller's run is already stale.
 * clean 'light' refuses the rewrite for this clip; the Settings switches decide the rest on the server.
 * `wake` asks the server to check the raw transcript for "Hey Zumi"; `notWake` in the answer says it was not there.
 */
export async function transcribeClip(
  fetchImpl: typeof fetch,
  clip: Blob,
  contentType: string,
  lang: VoiceLang,
  clean: VoiceCleanMode,
  signal: AbortSignal,
  onSignedOut: () => void = redirectToLogin,
  wake = false,
  /** The chat the clip is for; null outside one. */
  chatId: string | null = null
): Promise<TranscribeResult> {
  let res: Response
  try {
    res = await fetchImpl(VOICE_ROUTE, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        [VOICE_LANG_HEADER]: lang,
        [VOICE_CLEAN_HEADER]: clean,
        [VOICE_CHAT_HEADER]: chatId ?? VOICE_NO_CHAT,
        ...(wake ? { [VOICE_WAKE_HEADER]: '1' } : {})
      },
      body: clip,
      signal
    })
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'AbortError' ? 'failed' : 'network' }
  }
  if (res.status === 401) {
    onSignedOut()
    return { ok: false, error: 'failed' }
  }
  if (!res.ok) return { ok: false, error: BY_STATUS[res.status] ?? 'failed' }
  try {
    const body = (await res.json()) as { text?: unknown; notWake?: unknown }
    if (typeof body.text !== 'string') return { ok: false, error: 'failed' }
    return body.notWake === true ? { ok: true, text: body.text, notWake: true } : { ok: true, text: body.text }
  } catch {
    return { ok: false, error: 'failed' }
  }
}
