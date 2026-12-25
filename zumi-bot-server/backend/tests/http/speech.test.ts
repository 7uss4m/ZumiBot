import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SPEECH, SPEECH_MAX_CHARS, SPEECH_ROUTE, type VoiceSpeech } from '@zumibot/shared/voice'
import type { SpeakResult } from '../../src/core/voice/speaker'
import type { SpeechRoute } from '../../src/http/speech'
import { createVoiceLimiter } from '../../src/http/voice'
import { allowGate, startRig, type Rig } from './helpers'

let rig: Rig | undefined
afterEach(async () => {
  await rig?.close()
  rig = undefined
})

function fake(result: SpeakResult = { ok: true, audio: Buffer.from([1, 2, 3]) }, gate?: Promise<void>) {
  const calls: { text: string; s: Pick<VoiceSpeech, 'voice' | 'model' | 'speed'>; signal?: AbortSignal }[] = []
  const speaker: SpeechRoute['speaker'] = {
    speak: async (text, s, signal) => {
      calls.push({ text, s, signal })
      if (gate) {
        await new Promise<void>((resolve) => {
          void gate.then(resolve)
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
      }
      return result
    }
  }
  return { calls, speaker }
}

const start = async (s: Partial<SpeechRoute> & Pick<SpeechRoute, 'speaker'>, gate = allowGate()): Promise<Rig> => {
  rig = await startRig({
    gate,
    speech: { chat: async () => ({}), settings: async () => DEFAULT_SPEECH, limiter: createVoiceLimiter(), ...s }
  })
  return rig
}
const post = (r: Rig, body: unknown, type = 'application/json'): Promise<Response> =>
  fetch(`${r.base}${SPEECH_ROUTE}`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: typeof body === 'string' ? body : JSON.stringify(typeof body === 'object' && body ? { chatId: 'ordinary', ...body } : body)
  })

describe('POST /api/voice/speak', () => {
  it('answers mp3 for the text with the saved settings', async () => {
    const f = fake()
    const r = await start({ speaker: f.speaker, settings: async () => ({ ...DEFAULT_SPEECH, voice: 'lily' }) })
    const res = await post(r, { text: '  Hello  ' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from([1, 2, 3]))
    expect(f.calls[0]!.text).toBe('Hello')
    expect(f.calls[0]!.s.voice).toBe('lily')
  })

  it('refuses a bad request before calling out', async () => {
    const f = fake()
    const r = await start({ speaker: f.speaker })
    expect((await post(r, { text: '' })).status).toBe(400)
    expect((await post(r, { text: 5 })).status).toBe(400)
    expect((await post(r, '{nope')).status).toBe(400)
    expect((await post(r, { text: 'hi' }, 'text/plain')).status).toBe(400)
    expect((await post(r, { text: 'x'.repeat(SPEECH_MAX_CHARS + 1) })).status).toBe(413)
    expect((await fetch(`${r.base}${SPEECH_ROUTE}`)).status).toBe(405)
    expect(f.calls).toHaveLength(0)
  })

  it('is 503 while off and maps speaker errors', async () => {
    const off = await start({ speaker: fake().speaker, settings: async () => null })
    expect((await post(off, { text: 'hi' })).status).toBe(503)
    await off.close()
    rig = undefined
    for (const [error, status] of [
      ['upstream', 502],
      ['timeout', 504],
      ['off', 503]
    ] as const) {
      const r = await start({ speaker: fake({ ok: false, error }).speaker })
      const res = await post(r, { text: 'hi' })
      expect(res.status).toBe(status)
      expect(await res.json()).toEqual({ error })
      await r.close()
      rig = undefined
    }
  })

  it('is behind the gate', async () => {
    const f = fake()
    const r = await start({ speaker: f.speaker }, allowGate(false))
    expect((await post(r, { text: 'hi' })).status).toBe(401)
    expect(f.calls).toHaveLength(0)
  })

  it('answers busy past the limiter', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const f = fake(undefined, gate)
    const r = await start({ speaker: f.speaker, limiter: createVoiceLimiter({ concurrent: 1 }) })
    const first = post(r, { text: 'one' })
    while (f.calls.length === 0) await new Promise((res) => setTimeout(res, 5))
    expect((await post(r, { text: 'two' })).status).toBe(429)
    open()
    expect((await first).status).toBe(200)
  })

  it('cancels the upstream call when the client goes away', async () => {
    const f = fake(undefined, new Promise<void>(() => {}))
    const r = await start({ speaker: f.speaker })
    const ac = new AbortController()
    const p = fetch(`${r.base}${SPEECH_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: 'ordinary', text: 'hi' }),
      signal: ac.signal
    }).catch(() => null)
    while (f.calls.length === 0) await new Promise((res) => setTimeout(res, 5))
    ac.abort()
    await p
    for (let i = 0; i < 100 && !f.calls[0]!.signal!.aborted; i++) await new Promise((res) => setTimeout(res, 5))
    expect(f.calls[0]!.signal!.aborted).toBe(true)
  })
})
