// The wake decisions with no I/O: ring buffer, energy gate, hand-off to the keyword spotter, then capture of the request.
// Time is the audio's own (samples / SAMPLE_RATE), never the wall clock, so a stalled process cannot skew the endpointer.
import { endpoint, endpointStart, type EndpointState } from '@zumibot/shared/endpointer'

export const SAMPLE_RATE = 16_000
export const RING_MS = 3000
export const PREROLL_MS = 2000
export const GATE_LEVEL = 0.01
export const GATE_LEAD_MS = 500
export const GATE_HOLD_MS = 2000
export const LEVEL_EVERY_MS = 50

export interface Spotter {
  /** true = keyword hit */
  accept(samples: Float32Array): boolean
  reset(): void
}
export type WakeOut =
  | { type: 'wake' }
  | { type: 'level'; level: number }
  | { type: 'clip'; pcm: Float32Array }
  | { type: 'noSpeech' }
  | { type: 'gate'; level: number } // debug readout only
export type WakeMode = 'listening' | 'capturing' | 'waiting'
export interface WakeEngine {
  block(samples: Float32Array): WakeOut[]
  /** After a clip, no-speech or cancel: listen for the keyword again. */
  resume(): void
  /** Drops a running capture without a clip. */
  cancel(): void
  mode(): WakeMode
}

const samplesOf = (ms: number): number => Math.round((ms * SAMPLE_RATE) / 1000)
const WINDOW = samplesOf(LEVEL_EVERY_MS)

function rms(s: Float32Array): number {
  if (s.length === 0) return 0
  let sum = 0
  for (let i = 0; i < s.length; i++) sum += s[i] * s[i]
  return Math.sqrt(sum / s.length)
}

function concat(parts: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function createRing(capacity: number) {
  const buf = new Float32Array(capacity)
  let end = 0 // next write index
  let filled = 0
  return {
    write(s: Float32Array): void {
      // Only the newest `capacity` samples of a long block can survive.
      const src = s.length > capacity ? s.subarray(s.length - capacity) : s
      const first = Math.min(src.length, capacity - end)
      buf.set(src.subarray(0, first), end)
      buf.set(src.subarray(first), 0)
      end = (end + src.length) % capacity
      filled = Math.min(capacity, filled + src.length)
    },
    /** The newest n samples (fewer if the ring holds fewer), oldest first. */
    tail(n: number): Float32Array {
      const len = Math.min(n, filled)
      const out = new Float32Array(len)
      const start = (end - len + capacity) % capacity
      const first = Math.min(len, capacity - start)
      out.set(buf.subarray(start, start + first), 0)
      out.set(buf.subarray(0, len - first), first)
      return out
    },
    clear(): void {
      end = 0
      filled = 0
    }
  }
}

export function createWakeEngine(spotter: Spotter): WakeEngine {
  const ring = createRing(samplesOf(RING_MS))
  let mode: WakeMode = 'listening'
  let total = 0 // samples consumed over the engine's life: the audio clock
  // listening
  let gateOpen = false
  let quietMs = 0
  // capturing
  let clip: Float32Array[] = []
  let clipLen = 0
  let carry = new Float32Array(0)
  let carryAt = 0 // audio-time sample index where `carry` starts
  let ep: EndpointState = endpointStart(0)

  const nowMs = (sample: number): number => (sample / SAMPLE_RATE) * 1000

  function startCapture(): void {
    // The ring already holds the triggering block, so the pre-roll ends with it.
    const pre = ring.tail(samplesOf(PREROLL_MS))
    clip = [pre]
    clipLen = pre.length
    carry = new Float32Array(0)
    carryAt = total
    ep = endpointStart(nowMs(total))
    mode = 'capturing'
  }

  function capture(samples: Float32Array, out: WakeOut[]): void {
    clip.push(samples)
    clipLen += samples.length
    const data = carry.length ? concat([carry, samples], carry.length + samples.length) : samples
    let at = 0
    while (data.length - at >= WINDOW) {
      const level = rms(data.subarray(at, at + WINDOW))
      at += WINDOW
      out.push({ type: 'level', level })
      const step = endpoint(ep, level, nowMs(carryAt + at))
      ep = step.state
      if (step.out === 'clip-done' || step.out === 'too-long') {
        out.push({ type: 'clip', pcm: concat(clip, clipLen) })
        stopCapture()
        return
      }
      if (step.out === 'no-speech') {
        out.push({ type: 'noSpeech' })
        stopCapture()
        return
      }
    }
    carry = data.slice(at)
    carryAt += at
  }

  function stopCapture(): void {
    clip = []
    clipLen = 0
    carry = new Float32Array(0)
    mode = 'waiting'
  }

  function listen(samples: Float32Array, out: WakeOut[]): void {
    const level = rms(samples)
    const lead = gateOpen ? null : ring.tail(samplesOf(GATE_LEAD_MS))
    ring.write(samples)
    if (level >= GATE_LEVEL) {
      quietMs = 0
      gateOpen = true
    } else if (gateOpen) {
      quietMs += (samples.length / SAMPLE_RATE) * 1000
      if (quietMs >= GATE_HOLD_MS) {
        // Decoding stops and the spotter forgets the stretch it heard.
        gateOpen = false
        quietMs = 0
        spotter.reset()
        return
      }
    }
    if (!gateOpen) return
    out.push({ type: 'gate', level })
    // The lead is the audio before the block that opened the gate: speech starts a little before it crosses the gate.
    const hit = (lead !== null && lead.length > 0 && spotter.accept(lead)) || spotter.accept(samples)
    if (!hit) return
    spotter.reset()
    gateOpen = false
    quietMs = 0
    out.push({ type: 'wake' })
    startCapture()
  }

  return {
    block(samples) {
      const out: WakeOut[] = []
      total += samples.length
      if (mode === 'listening') listen(samples, out)
      else if (mode === 'capturing') capture(samples, out)
      return out
    },
    resume() {
      if (mode !== 'waiting') return
      // The request's own audio must never be replayed as lead.
      ring.clear()
      gateOpen = false
      quietMs = 0
      mode = 'listening'
    },
    cancel() {
      if (mode === 'capturing') stopCapture()
    },
    mode: () => mode
  }
}
