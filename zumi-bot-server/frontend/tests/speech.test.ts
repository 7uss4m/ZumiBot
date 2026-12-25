import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SPEECH } from '@zumibot/shared/voice'
import { fetchSpeech } from '../src/net/speech'
import { phaseFor, SpeechCache, speechCacheKey, stepPlayer, type PlayerState } from '../src/state/speech'

const idle: PlayerState = { phase: 'idle' }

describe('stepPlayer', () => {
  it('a press loads, loaded plays, ended goes idle', () => {
    const a = stepPlayer(idle, { type: 'press', id: 'm1' }, 1)
    expect(a.state).toEqual({ phase: 'loading', id: 'm1', run: 1 })
    expect(a.effects).toEqual([{ type: 'start', id: 'm1', run: 1 }])
    const b = stepPlayer(a.state, { type: 'loaded', run: 1 }, 2)
    expect(b.state).toEqual({ phase: 'playing', id: 'm1', run: 1 })
    expect(stepPlayer(b.state, { type: 'ended', run: 1 }, 2).state).toEqual(idle)
  })

  it('pressing the same reply stops it; another one switches', () => {
    const playing: PlayerState = { phase: 'playing', id: 'm1', run: 1 }
    expect(stepPlayer(playing, { type: 'press', id: 'm1' }, 2)).toEqual({ state: idle, effects: [{ type: 'cancel' }] })
    const loading: PlayerState = { phase: 'loading', id: 'm1', run: 1 }
    expect(stepPlayer(loading, { type: 'press', id: 'm1' }, 2).state).toEqual(idle)
    expect(stepPlayer(playing, { type: 'press', id: 'm2' }, 2)).toEqual({
      state: { phase: 'loading', id: 'm2', run: 2 },
      effects: [{ type: 'cancel' }, { type: 'start', id: 'm2', run: 2 }]
    })
  })

  it('ignores events of an older run', () => {
    const s: PlayerState = { phase: 'loading', id: 'm2', run: 2 }
    for (const e of [
      { type: 'loaded', run: 1 },
      { type: 'ended', run: 1 },
      { type: 'failed', run: 1, error: 'upstream' }
    ] as const)
      expect(stepPlayer(s, e, 3).state).toBe(s)
  })

  it('a failure shows on its button until the next press; an abort is silent', () => {
    const s: PlayerState = { phase: 'loading', id: 'm1', run: 1 }
    const failed = stepPlayer(s, { type: 'failed', run: 1, error: 'timeout' }, 2).state
    expect(failed).toEqual({ phase: 'error', id: 'm1', error: 'timeout' })
    expect(phaseFor(failed, 'm1')).toBe('error')
    expect(phaseFor(failed, 'm2')).toBe('idle')
    expect(stepPlayer(failed, { type: 'press', id: 'm1' }, 2).state).toEqual({ phase: 'loading', id: 'm1', run: 2 })
    expect(stepPlayer(s, { type: 'failed', run: 1, error: 'aborted' }, 2).state).toEqual(idle)
  })

  it('stop cancels only a live play', () => {
    expect(stepPlayer(idle, { type: 'stop' }, 1).effects).toEqual([])
    expect(stepPlayer({ phase: 'playing', id: 'x', run: 1 }, { type: 'stop' }, 2).effects).toEqual([{ type: 'cancel' }])
  })
})

describe('SpeechCache', () => {
  it('keys by reply and settings', () => {
    expect(speechCacheKey('m1', 'abc', DEFAULT_SPEECH)).not.toBe(speechCacheKey('m1', 'abc', { ...DEFAULT_SPEECH, voice: 'sarah' }))
    expect(speechCacheKey('m1', 'abc', DEFAULT_SPEECH)).toBe(speechCacheKey('m1', 'abc', DEFAULT_SPEECH))
  })

  it('pushes out the least recently used and hands back the urls to revoke', () => {
    const c = new SpeechCache(2)
    expect(c.put('a', 'u1')).toEqual([])
    expect(c.put('b', 'u2')).toEqual([])
    expect(c.get('a')).toBe('u1') // a is now the newest
    expect(c.put('c', 'u3')).toEqual(['u2'])
    expect(c.get('b')).toBeUndefined()
    expect(c.put('a', 'u4')).toEqual(['u1'])
    expect(c.size).toBe(2)
  })
})

describe('fetchSpeech', () => {
  const signal = new AbortController().signal
  it('posts the text as JSON and answers the audio', async () => {
    const f = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }))
    const r = await fetchSpeech(f, 'hello', signal)
    expect(r.ok).toBe(true)
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ text: 'hello', preview: true })
    if (r.ok) expect(r.audio.size).toBe(2)
  })

  it('maps statuses, a non-audio answer, a network error and an abort', async () => {
    const at = (status: number) => fetchSpeech(vi.fn().mockResolvedValue(new Response('x', { status })), 'hi', signal)
    expect(await at(503)).toEqual({ ok: false, error: 'off' })
    expect(await at(429)).toEqual({ ok: false, error: 'busy' })
    expect(await at(504)).toEqual({ ok: false, error: 'timeout' })
    expect(await at(500)).toEqual({ ok: false, error: 'failed' })
    const html = vi.fn().mockResolvedValue(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect(await fetchSpeech(html, 'hi', signal)).toEqual({ ok: false, error: 'failed' })
    expect(await fetchSpeech(vi.fn().mockRejectedValue(new TypeError('x')), 'hi', signal)).toEqual({ ok: false, error: 'network' })
    const abort = vi.fn().mockRejectedValue(new DOMException('a', 'AbortError'))
    expect(await fetchSpeech(abort, 'hi', signal)).toEqual({ ok: false, error: 'aborted' })
  })

  it('a 401 goes to sign-in', async () => {
    const out = vi.fn()
    expect(await fetchSpeech(vi.fn().mockResolvedValue(new Response('', { status: 401 })), 'hi', signal, out)).toEqual({
      ok: false,
      error: 'failed'
    })
    expect(out).toHaveBeenCalled()
  })
})
