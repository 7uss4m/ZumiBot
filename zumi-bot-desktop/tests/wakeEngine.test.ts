import { describe, expect, it } from 'vitest'
import {
  GATE_HOLD_MS,
  GATE_LEAD_MS,
  PREROLL_MS,
  SAMPLE_RATE,
  createWakeEngine,
  type Spotter,
  type WakeOut
} from '../src/wake/wakeEngine'

const ms = (n: number): number => Math.round((n * SAMPLE_RATE) / 1000)
const BLOCK = ms(100)

// A constant block has RMS equal to its value, which keeps the expected levels obvious.
const block = (rms: number, n = BLOCK): Float32Array => new Float32Array(n).fill(rms)
const QUIET = 0.001
const LOUD = 0.05

// Hits on the nth accept() call (1-based); records every fed length.
function fakeSpotter(hitOn = Infinity) {
  const fed: number[] = []
  let resets = 0
  const spotter: Spotter = {
    accept: (s) => {
      fed.push(s.length)
      return fed.length === hitOn
    },
    reset: () => void resets++
  }
  return { spotter, fed, resets: () => resets }
}

function rig(hitOn = Infinity) {
  const f = fakeSpotter(hitOn)
  const engine = createWakeEngine(f.spotter)
  const out: WakeOut[] = []
  const feed = (rms: number, count = 1, n = BLOCK): void => {
    for (let i = 0; i < count; i++) out.push(...engine.block(block(rms, n)))
  }
  const of = <T extends WakeOut['type']>(type: T): Extract<WakeOut, { type: T }>[] =>
    out.filter((o): o is Extract<WakeOut, { type: T }> => o.type === type)
  return { ...f, engine, out, feed, of }
}

describe('wake engine gate', () => {
  it('quiet desk never reaches the spotter', () => {
    const r = rig()
    r.feed(QUIET, 300)
    expect(r.fed).toEqual([])
    expect(r.of('gate')).toEqual([])
  })

  it('loud block feeds the lead first', () => {
    const r = rig()
    r.feed(QUIET, 10)
    r.feed(LOUD)
    expect(r.fed).toEqual([ms(GATE_LEAD_MS), BLOCK])
    expect(r.of('gate')).toHaveLength(1)
    expect(r.of('gate')[0].level).toBeCloseTo(LOUD, 6)
  })

  it('feeds less than the lead when the ring holds less', () => {
    const r = rig()
    r.feed(QUIET, 2)
    r.feed(LOUD)
    expect(r.fed).toEqual([2 * BLOCK, BLOCK])
  })

  it('keeps decoding quiet blocks during the hold, then closes once', () => {
    const r = rig()
    r.feed(LOUD)
    const afterLoud = r.fed.length
    r.feed(QUIET, GATE_HOLD_MS / 100 - 1)
    expect(r.fed.length).toBeGreaterThan(afterLoud)
    expect(r.resets()).toBe(0)
    r.feed(QUIET)
    expect(r.resets()).toBe(1)
    const frozen = r.fed.length
    r.feed(QUIET, 50)
    expect(r.fed.length).toBe(frozen)
    expect(r.resets()).toBe(1)
    r.feed(LOUD)
    expect(r.fed.length).toBe(frozen + 2)
  })

  it('a loud block restarts the hold', () => {
    const r = rig()
    r.feed(LOUD)
    r.feed(QUIET, 15)
    r.feed(LOUD)
    r.feed(QUIET, 15)
    expect(r.resets()).toBe(0)
  })
})

describe('wake engine capture', () => {
  it('a hit starts capture and stops decoding', () => {
    const r = rig(1)
    r.feed(LOUD)
    expect(r.of('wake')).toHaveLength(1)
    expect(r.engine.mode()).toBe('capturing')
    expect(r.resets()).toBe(1)
    const calls = r.fed.length
    const gates = r.of('gate').length
    r.feed(LOUD, 10)
    expect(r.fed.length).toBe(calls)
    expect(r.of('gate')).toHaveLength(gates)
  })

  it('a hit on the lead still starts capture without feeding the live block', () => {
    const r = rig(1)
    r.feed(QUIET, 10)
    r.feed(LOUD)
    expect(r.fed).toEqual([ms(GATE_LEAD_MS)])
    expect(r.engine.mode()).toBe('capturing')
  })

  it('one breath ends a clip', () => {
    const r = rig(1)
    r.feed(QUIET, 40) // 4 s of room tone fills the ring
    const before = r.out.length
    r.feed(LOUD) // the hit
    expect(r.of('wake')).toHaveLength(1)
    let fedBlocks = 0
    const speak = (rms: number, n: number): void => {
      for (let i = 0; i < n && r.of('clip').length === 0; i++) {
        r.feed(rms)
        fedBlocks++
      }
    }
    speak(LOUD, 20)
    expect(r.of('clip')).toHaveLength(0)
    speak(QUIET, 15)
    const clips = r.of('clip')
    expect(clips).toHaveLength(1)
    expect(clips[0].pcm.length).toBe(ms(PREROLL_MS) + fedBlocks * BLOCK)
    // Quiet needs 1 s past the first quiet window, so the clip lands on the 11th quiet block, not before.
    expect(fedBlocks).toBe(20 + 11)
    expect(r.engine.mode()).toBe('waiting')
    expect(r.out.length).toBeGreaterThan(before)
  })

  it('emits a level per 50 ms of audio while capturing', () => {
    const r = rig(1)
    r.feed(LOUD)
    expect(r.of('level')).toHaveLength(0)
    r.feed(0.04, 4)
    const levels = r.of('level')
    expect(levels).toHaveLength(8)
    for (const l of levels) expect(l.level).toBeCloseTo(0.04, 6)
  })

  it('carries a partial sub-window to the next block', () => {
    const r = rig(1)
    r.feed(LOUD)
    r.feed(0.04, 1, 500) // under one 800-sample window
    expect(r.of('level')).toHaveLength(0)
    r.feed(0.04, 1, 500)
    expect(r.of('level')).toHaveLength(1)
    r.feed(0.04, 1, 600) // 1000 + 600 = 1600 samples, two windows in all
    expect(r.of('level')).toHaveLength(2)
  })

  it('the wake word alone does not end the clip', () => {
    const r = rig(1)
    r.feed(LOUD) // the wake word itself: the hit is on this block
    r.feed(QUIET, 15)
    expect(r.of('clip')).toHaveLength(0)
    r.feed(QUIET, 64)
    expect(r.of('noSpeech')).toHaveLength(0)
    r.feed(QUIET) // 8 s of audio after the hit
    expect(r.of('noSpeech')).toHaveLength(1)
    expect(r.of('clip')).toHaveLength(0)
    expect(r.engine.mode()).toBe('waiting')
  })

  it('a pause after the wake word still waits for the request', () => {
    const r = rig(1)
    r.feed(LOUD)
    r.feed(QUIET, 30)
    expect(r.of('clip')).toHaveLength(0)
    r.feed(LOUD, 10)
    r.feed(QUIET, 12)
    expect(r.of('clip')).toHaveLength(1)
  })

  it('caps a clip that never stops at 60 s', () => {
    const r = rig(1)
    r.feed(LOUD)
    r.feed(LOUD, 590)
    expect(r.of('clip')).toHaveLength(0)
    r.feed(LOUD, 12)
    const clips = r.of('clip')
    expect(clips).toHaveLength(1)
    expect(r.engine.mode()).toBe('waiting')
    // 60 s of capture plus the pre-roll the ring held (one block here).
    expect(clips[0].pcm.length).toBeGreaterThanOrEqual(ms(60_000))
    expect(clips[0].pcm.length).toBeLessThanOrEqual(ms(60_000) + BLOCK * 2 + ms(PREROLL_MS))
  })

  it('short ring: the pre-roll is what the ring holds, no padding', () => {
    const r = rig(1)
    r.feed(LOUD, 1, ms(500)) // the hit comes 0.5 s in
    let after = 0
    for (const rms of [LOUD, LOUD, LOUD, LOUD, LOUD, ...Array(12).fill(QUIET)]) {
      if (r.of('clip').length) break
      r.feed(rms)
      after++
    }
    const [clip] = r.of('clip')
    expect(clip.pcm.length).toBe(ms(500) + after * BLOCK)
  })

  it('pre-roll holds the triggering block as its newest samples', () => {
    const r = rig(1)
    r.feed(0.004, 5)
    r.feed(LOUD)
    r.feed(LOUD, 5)
    r.feed(QUIET, 12)
    const [clip] = r.of('clip')
    const preroll = clip.pcm.subarray(0, 6 * BLOCK)
    expect(preroll[0]).toBeCloseTo(0.004, 6)
    expect(preroll[6 * BLOCK - 1]).toBeCloseTo(LOUD, 6)
  })
})

describe('wake engine after a clip', () => {
  function clipped() {
    const r = rig(1)
    r.feed(LOUD)
    r.feed(LOUD, 5)
    r.feed(QUIET, 12)
    expect(r.of('clip')).toHaveLength(1)
    return r
  }

  it('waits after a clip and ignores loud blocks until resume', () => {
    const r = clipped()
    const calls = r.fed.length
    const outs = r.out.length
    r.feed(LOUD, 20)
    expect(r.fed.length).toBe(calls)
    expect(r.out.length).toBe(outs)
    r.engine.resume()
    expect(r.engine.mode()).toBe('listening')
    r.feed(LOUD)
    expect(r.fed.length).toBe(calls + 1)
  })

  it('does not replay the old request as lead after resume', () => {
    const r = clipped()
    r.feed(LOUD, 5)
    r.engine.resume()
    r.feed(LOUD)
    expect(r.fed.slice(-1)).toEqual([BLOCK])
  })

  it('waits after no-speech too', () => {
    const r = rig(1)
    r.feed(LOUD)
    r.feed(QUIET, 90)
    expect(r.of('noSpeech')).toHaveLength(1)
    expect(r.engine.mode()).toBe('waiting')
  })

  it('cancel during capture waits and sends no clip', () => {
    const r = rig(1)
    r.feed(LOUD)
    r.feed(LOUD, 3)
    r.engine.cancel()
    expect(r.engine.mode()).toBe('waiting')
    r.feed(QUIET, 30)
    expect(r.of('clip')).toHaveLength(0)
    expect(r.of('noSpeech')).toHaveLength(0)
  })

  it('a second capture works after resume', () => {
    let call = 0
    const engine = createWakeEngine({ accept: () => ++call === 1 || call === 4, reset: () => {} })
    const outs: WakeOut[] = []
    const feed = (rms: number, n: number): void => {
      for (let i = 0; i < n; i++) outs.push(...engine.block(block(rms)))
    }
    feed(LOUD, 1)
    feed(LOUD, 5)
    feed(QUIET, 12)
    expect(outs.filter((o) => o.type === 'clip')).toHaveLength(1)
    engine.resume()
    feed(LOUD, 3) // accept #2 and #3 miss, #4 hits on the third block
    expect(engine.mode()).toBe('capturing')
    feed(LOUD, 5)
    feed(QUIET, 12)
    expect(outs.filter((o) => o.type === 'clip')).toHaveLength(2)
  })
})
