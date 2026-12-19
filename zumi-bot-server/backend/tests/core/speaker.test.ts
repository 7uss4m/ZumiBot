import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SPEECH } from '@zumibot/shared/voice'
import { createSpeaker, SPEECH_MAX_AUDIO } from '../../src/core/voice/speaker'

const KEY = 'sk-or-SECRET'
const URL_S = 'https://openrouter.ai/api/v1/audio/speech'
const mp3 = (bytes = 3, type = 'audio/mpeg', headers: Record<string, string> = {}): Response =>
  new Response(new Uint8Array(bytes).fill(9), { status: 200, headers: { 'Content-Type': type, ...headers } })

function setup(o: { key?: string | null; fetch?: typeof fetch; timeoutMs?: number } = {}) {
  const log = vi.fn()
  const fetchFn = vi.fn(o.fetch ?? (async () => mp3()))
  const s = createSpeaker({
    key: async () => (o.key === undefined ? KEY : o.key),
    fetch: fetchFn as typeof fetch,
    timeoutMs: o.timeoutMs,
    log
  })
  return { s, fetchFn, log }
}
const allLogs = (log: ReturnType<typeof vi.fn>): string => JSON.stringify(log.mock.calls)

describe('speaker', () => {
  it('posts the text, voice, model and speed as mp3 with zdr, and answers the bytes', async () => {
    const { s, fetchFn } = setup()
    const r = await s.speak('Hello there', { voice: 'sarah', model: 'elevenlabs/eleven-flash-v2.5', speed: 1.1 })
    expect(r).toEqual({ ok: true, audio: Buffer.from([9, 9, 9]) })
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(URL_S)
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${KEY}`)
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'elevenlabs/eleven-flash-v2.5',
      input: 'Hello there',
      voice: 'sarah',
      response_format: 'mp3',
      speed: 1.1,
      provider: { zdr: true }
    })
  })

  it('is off with no key and never calls out', async () => {
    const { s, fetchFn } = setup({ key: null })
    expect(await s.speak('hi', DEFAULT_SPEECH)).toEqual({ ok: false, error: 'off' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('an HTTP error, a non-audio answer, an empty or oversized one are upstream errors, logged without the text or key', async () => {
    for (const res of [
      new Response('{"error":{"message":"Hello secret"}}', { status: 402 }),
      new Response('<html>proxy</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      mp3(0),
      mp3(3, 'audio/mpeg', { 'Content-Length': String(SPEECH_MAX_AUDIO + 1) })
    ]) {
      const { s, log } = setup({ fetch: async () => res })
      expect(await s.speak('Hello secret', DEFAULT_SPEECH)).toEqual({ ok: false, error: 'upstream' })
      expect(log).toHaveBeenCalled()
      expect(allLogs(log)).not.toContain('secret')
      expect(allLogs(log)).not.toContain(KEY)
    }
  })

  it('a thrown fetch is upstream; a timeout is timeout', async () => {
    const a = setup({ fetch: async () => Promise.reject(new TypeError('fetch failed for Hello')) })
    expect(await a.s.speak('Hello', DEFAULT_SPEECH)).toEqual({ ok: false, error: 'upstream' })
    expect(allLogs(a.log)).not.toContain('Hello')
    const b = setup({
      timeoutMs: 10,
      fetch: (_u, init) =>
        new Promise((_r, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    })
    expect(await b.s.speak('Hello', DEFAULT_SPEECH)).toEqual({ ok: false, error: 'timeout' })
  })

  it('a caller abort is quiet', async () => {
    const ac = new AbortController()
    // Like the real fetch: an already-aborted signal rejects at once.
    const { s, log } = setup({
      fetch: (_u, init) =>
        new Promise((_r, reject) => {
          if (init!.signal!.aborted) return reject(new DOMException('aborted', 'AbortError'))
          init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
    })
    const p = s.speak('Hello', DEFAULT_SPEECH, ac.signal)
    ac.abort()
    expect(await p).toEqual({ ok: false, error: 'upstream' })
    expect(log).not.toHaveBeenCalled()
  })
})
