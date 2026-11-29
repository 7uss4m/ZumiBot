import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { WAKE_MODEL_FILES } from '../src/wake/keywords'
import { createSherpaSpotter } from '../src/wake/spotter'
import { createWakeEngine, SAMPLE_RATE } from '../src/wake/wakeEngine'

const here = dirname(fileURLToPath(import.meta.url))
const modelDir = join(here, '../wake')
const modelThere = Object.values(WAKE_MODEL_FILES).every((f) => existsSync(join(modelDir, f)))
if (!modelThere) console.warn('wakeSpotter: wake/*.onnx missing (run `npm run fetch:wake`), skipping the sherpa tests')

// The fixtures are 16-bit mono WAVs with a plain 44-byte header (see tests/fixtures/wake).
function readWav(name: string): Float32Array {
  const b = readFileSync(join(here, 'fixtures/wake', name))
  expect(b.readUInt32LE(24)).toBe(SAMPLE_RATE)
  const n = (b.length - 44) / 2
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(44 + i * 2) / 32768
  return out
}

function wakesIn(wavName: string): number {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx') as { createKws(cfg: object): unknown }
  const engine = createWakeEngine(createSherpaSpotter(sherpa, modelDir))
  const pcm = readWav(wavName)
  const step = SAMPLE_RATE / 10
  let wakes = 0
  // A fresh copy per block: the engine keeps what it is given.
  for (let at = 0; at < pcm.length; at += step) {
    for (const o of engine.block(pcm.slice(at, at + step))) if (o.type === 'wake') wakes++
    // The engine stops listening after a hit; a real run waits for main to say resume.
  }
  return wakes
}

describe.skipIf(!modelThere)('createSherpaSpotter over the real model', () => {
  it('hears "Hey Zumi" in a sentence exactly once', () => {
    expect(wakesIn('hey-zumi.wav')).toBe(1)
  }, 30_000)

  it('stays quiet on a look-alike sentence', () => {
    expect(wakesIn('look-alike.wav')).toBe(0)
  }, 30_000)
})
