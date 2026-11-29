import { describe, expect, it } from 'vitest'
import { DEFAULT_TONE_HZ, DEFAULT_WAIT_SOUND, TONE_HZ, parseWaitSound, risenChats, toneFor } from '../src/state/waitSound'

describe('risenChats', () => {
  it('names chats whose count went up or that are new', () => {
    expect(risenChats({ a: 1 }, { a: 2, b: 1 })).toEqual(['a', 'b'])
  })
  it('is silent for a fall, no change or a cleared chat', () => {
    expect(risenChats({ a: 2, b: 1 }, { a: 1, b: 1 })).toEqual([])
    expect(risenChats({ a: 1 }, {})).toEqual([])
  })
})

describe('toneFor', () => {
  it('uses the default pitch unless per-agent is on and there is an agent', () => {
    expect(toneFor('Coder', false)).toBe(DEFAULT_TONE_HZ)
    expect(toneFor(undefined, true)).toBe(DEFAULT_TONE_HZ)
  })
  it('gives an agent the same listed pitch every time', () => {
    const hz = toneFor('Coder', true)
    expect(TONE_HZ).toContain(hz)
    expect(toneFor('Coder', true)).toBe(hz)
  })
})

describe('parseWaitSound', () => {
  it('reads saved prefs and falls back to off on junk', () => {
    expect(parseWaitSound('{"enabled":true,"perAgent":true}')).toEqual({ enabled: true, perAgent: true })
    expect(parseWaitSound(null)).toEqual(DEFAULT_WAIT_SOUND)
    expect(parseWaitSound('nope')).toEqual(DEFAULT_WAIT_SOUND)
    expect(parseWaitSound('{"enabled":"yes"}')).toEqual(DEFAULT_WAIT_SOUND)
  })
})
