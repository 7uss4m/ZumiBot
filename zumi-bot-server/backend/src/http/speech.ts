import type { IncomingMessage, ServerResponse } from 'node:http'
import { SPEECH_MAX_CHARS, type SpeechRouteError, type VoiceSpeech } from '@zumibot/shared/voice'
import type { Speaker } from '../core/voice/speaker'
import { readBody } from './body'
import { sendJson } from './headers'
import type { VoiceLimiter } from './voice'

export interface SpeechRoute {
  /** The saved settings, or null when reading aloud is off; read per play, so a voice picked in one tab applies at once. */
  settings(): Promise<VoiceSpeech | null>
  speaker: Pick<Speaker, 'speak'>
  limiter: VoiceLimiter
}

// JSON-escaped text grows; six bytes per character covers \uXXXX for every one.
const BODY_MAX = SPEECH_MAX_CHARS * 6 + 1024

const STATUS: Record<SpeechRouteError, number> = {
  'bad-request': 400,
  'too-large': 413,
  busy: 429,
  off: 503,
  upstream: 502,
  timeout: 504
}

/** POST {text} as JSON, answers audio/mpeg. The page has already turned the reply into plain text (speechText) and cut it. */
export async function handleSpeak(req: IncomingMessage, res: ServerResponse, s: SpeechRoute): Promise<void> {
  const fail = (error: SpeechRouteError, extra: Record<string, string> = {}): void => sendJson(res, STATUS[error], { error }, extra)
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' })
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase()
  if (type !== 'application/json') return fail('bad-request')
  const settings = await s.settings()
  if (!settings) return fail('off')

  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > BODY_MAX) return fail('too-large', { Connection: 'close' })

  if (!s.limiter.take()) return fail('busy')
  // A tab closed or a Stop mid-request must cancel the upstream call: it is billed per character.
  const abort = new AbortController()
  res.on('close', () => {
    if (!res.writableFinished) abort.abort()
  })
  try {
    let body: Buffer | null
    try {
      body = await readBody(req, BODY_MAX)
    } catch {
      return // the client is gone
    }
    if (body === null) return fail('too-large')
    let text: unknown
    try {
      text = (JSON.parse(body.toString('utf8')) as { text?: unknown } | null)?.text
    } catch {
      return fail('bad-request')
    }
    if (typeof text !== 'string' || text.trim() === '') return fail('bad-request')
    if (text.length > SPEECH_MAX_CHARS) return fail('too-large')
    const out = await s.speaker.speak(text.trim(), settings, abort.signal)
    if (abort.signal.aborted) return
    if (!out.ok) return fail(out.error)
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': out.audio.length, 'Cache-Control': 'no-store' })
    res.end(out.audio)
  } finally {
    s.limiter.done()
  }
}
