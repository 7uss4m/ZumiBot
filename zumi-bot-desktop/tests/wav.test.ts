import { describe, expect, it } from 'vitest'
import { VOICE_MAX_BYTES } from '@zumibot/shared/voice'
import { encodeWav } from '../src/wake/wav'

const ascii = (b: Uint8Array, at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n))

describe('encodeWav', () => {
  const pcm = new Float32Array([0, 0.5, -0.5, 1.5, -1.5])
  const wav = encodeWav(pcm, 16_000)
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)

  it('writes the RIFF/WAVE header chunks', () => {
    expect(ascii(wav, 0, 4)).toBe('RIFF')
    expect(ascii(wav, 8, 4)).toBe('WAVE')
    expect(ascii(wav, 12, 4)).toBe('fmt ')
    expect(ascii(wav, 36, 4)).toBe('data')
    expect(view.getUint32(4, true)).toBe(wav.length - 8)
  })
  it('is 16-bit mono PCM at the given rate', () => {
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint32(28, true)).toBe(32_000)
    expect(view.getUint16(32, true)).toBe(2)
    expect(view.getUint16(34, true)).toBe(16)
  })
  it('stores two bytes per sample', () => {
    expect(view.getUint32(40, true)).toBe(2 * pcm.length)
    expect(wav.length).toBe(44 + 2 * pcm.length)
  })
  it('scales samples and clamps out-of-range ones', () => {
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(46, true)).toBe(16384)
    expect(view.getInt16(48, true)).toBe(-16384)
    expect(view.getInt16(50, true)).toBe(32767)
    expect(view.getInt16(52, true)).toBe(-32768)
  })
  it('keeps a 60 s clip under the upload limit', () => {
    const big = encodeWav(new Float32Array(60 * 16_000), 16_000)
    expect(big.length).toBe(1_920_044)
    expect(big.length).toBeLessThan(VOICE_MAX_BYTES)
  })
})
