import { describe, expect, it } from 'vitest'
import { TEACH_SAY_MAX } from '@zumibot/shared/teach'
import {
  CHANGE_MIN,
  KEY_GAP_MS,
  NO_KEY,
  changeScore,
  editSay,
  feedSample,
  keyTaken,
  removeStep,
  sendBlocker,
  stepsLabel,
  toGrey,
  transcribed,
  type KeyState,
  type TeachStep
} from '../src/state/teach'

const flat = (v: number, n = 16): Uint8Array => new Uint8Array(n).fill(v)

const step = (id: string, over: Partial<TeachStep> = {}): TeachStep => ({
  id,
  frame: new Blob([]),
  thumb: '',
  audio: null,
  audioType: '',
  say: '',
  status: 'done',
  ...over
})

describe('changeScore and toGrey', () => {
  it('is the mean absolute difference', () => {
    expect(changeScore(flat(10), flat(10))).toBe(0)
    expect(changeScore(flat(10), flat(40))).toBe(30)
    expect(changeScore(flat(1, 4), flat(1, 8))).toBe(255)
  })
  it('turns RGBA into one luma byte per pixel', () => {
    expect([...toGrey(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]))]).toEqual([255, 0])
  })
})

describe('feedSample', () => {
  // Takes a key frame whenever feedSample says so, like the recorder.
  const run = (samples: Array<[number, Uint8Array]>): number[] => {
    let s: KeyState = NO_KEY
    const taken: number[] = []
    for (const [t, sample] of samples) {
      const r = feedSample(s, sample, t)
      s = r.state
      if (r.take) {
        s = keyTaken(s, sample, t)
        taken.push(t)
      }
    }
    return taken
  }

  it('takes the first sample', () => {
    expect(run([[0, flat(0)]])).toEqual([0])
  })

  it('takes a changed screen once it settles', () => {
    const changed = flat(CHANGE_MIN + 50)
    expect(
      run([
        [0, flat(0)],
        [2500, flat(30)], // moving
        [3000, changed], // still moving (differs from the sample before)
        [3500, changed] // settled
      ])
    ).toEqual([0, 3500])
  })

  it('ignores small changes', () => {
    expect(
      run([
        [0, flat(0)],
        [3000, flat(CHANGE_MIN - 2)],
        [3500, flat(CHANGE_MIN - 2)]
      ])
    ).toEqual([0])
  })

  it('waits the gap after a key frame', () => {
    const b = flat(100)
    expect(
      run([
        [0, flat(0)],
        [500, b],
        [1000, b],
        [KEY_GAP_MS, b]
      ])
    ).toEqual([0, KEY_GAP_MS])
  })

  it('tries again when a take is not recorded', () => {
    const b = flat(100)
    let s = keyTaken(NO_KEY, flat(0), 0)
    s = feedSample(s, b, 5000).state
    const first = feedSample(s, b, 5500)
    expect(first.take).toBe(true)
    expect(feedSample(first.state, b, 6000).take).toBe(true)
  })
})

describe('steps', () => {
  it('edits, cuts and removes', () => {
    const steps = [step('a'), step('b')]
    expect(editSay(steps, 'a', 'x'.repeat(TEACH_SAY_MAX + 5))[0].say).toHaveLength(TEACH_SAY_MAX)
    expect(removeStep(steps, 'a').map((s) => s.id)).toEqual(['b'])
  })

  it('adds a transcript after what the user typed meanwhile', () => {
    const steps = [step('a', { status: 'transcribing', say: 'typed' })]
    expect(transcribed(steps, 'a', 'heard')[0]).toMatchObject({ say: 'typed heard', status: 'done' })
    expect(transcribed([step('a', { status: 'transcribing' })], 'a', 'heard')[0].say).toBe('heard')
    expect(transcribed(steps, 'a', null)[0]).toMatchObject({ say: 'typed', status: 'failed' })
  })

  it('keeps a step transcribing while the user types in it', () => {
    expect(editSay([step('a', { status: 'transcribing' })], 'a', 'hi')[0].status).toBe('transcribing')
    expect(editSay([step('a', { status: 'failed' })], 'a', 'hi')[0].status).toBe('done')
  })

  it('blocks send while empty or transcribing', () => {
    expect(sendBlocker([])).toBe('No steps were kept')
    expect(sendBlocker([step('a', { status: 'transcribing' })])).not.toBeNull()
    expect(sendBlocker([step('a'), step('b', { status: 'failed' })])).toBeNull()
  })

  it('labels', () => {
    expect(stepsLabel(3)).toBe('3/10 steps')
    expect(stepsLabel(10)).toBe('10/10 steps · limit reached')
  })
})
