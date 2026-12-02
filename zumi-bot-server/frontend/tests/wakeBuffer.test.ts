import { describe, expect, it } from 'vitest'
import type { IslandWakeEvent } from '@zumibot/shared/island'
import { WAKE_TIMEOUT_MS, wakeBufferPush, wakeBufferStart, wakeBufferTalkStarted, wakeReplay, wakeTimedOut } from '../src/state/wakeBuffer'

const feed = (...events: IslandWakeEvent[]) => events.reduce(wakeBufferPush, wakeBufferStart(1000))
const wav = new ArrayBuffer(64)

describe('wakeReplay', () => {
  it('has nothing before anything arrived', () => {
    expect(wakeReplay(wakeBufferStart(0))).toEqual([])
  })
  it('replays the last level while the capture runs', () => {
    expect(wakeReplay(feed({ phase: 'level', level: 0.1 }, { phase: 'level', level: 0.4 }))).toEqual([{ phase: 'level', level: 0.4 }])
  })
  it('replays a clip that came right after the start', () => {
    expect(wakeReplay(feed({ phase: 'start' }, { phase: 'clip', wav }))).toEqual([{ phase: 'clip', wav }])
  })
  it('replays the clip, not the levels before it', () => {
    expect(wakeReplay(feed({ phase: 'level', level: 0.2 }, { phase: 'clip', wav }))).toEqual([{ phase: 'clip', wav }])
  })
  it.each<IslandWakeEvent>([{ phase: 'noSpeech' }, { phase: 'cancel' }])('replays %j', (e) => {
    expect(wakeReplay(feed(e))).toEqual([e])
  })
  it('keeps the first terminal event', () => {
    expect(wakeReplay(feed({ phase: 'noSpeech' }, { phase: 'clip', wav }, { phase: 'level', level: 0.3 }))).toEqual([{ phase: 'noSpeech' }])
  })
})

describe('wakeTimedOut', () => {
  const at = 1000 + WAKE_TIMEOUT_MS
  it('fires only at the cap', () => {
    expect(wakeTimedOut(1000, at - 1, false, true)).toBe(false)
    expect(wakeTimedOut(1000, at, false, true)).toBe(true)
  })
  it('a started talk that got its clip ends on its own', () => {
    expect(wakeTimedOut(1000, at, true, true)).toBe(false)
  })
  it('a clip that no started talk took still ends it (settings never loaded)', () => {
    expect(wakeTimedOut(1000, at, true, false)).toBe(true)
    expect(wakeTimedOut(1000, at, false, false)).toBe(true)
  })
  it('the buffer remembers the talk started, through later events', () => {
    const b = wakeBufferPush(wakeBufferPush(wakeBufferTalkStarted(wakeBufferStart(1000)), { phase: 'level', level: 0.2 }), {
      phase: 'clip',
      wav
    })
    expect(b.talkStarted).toBe(true)
    expect(wakeBufferStart(1000).talkStarted).toBe(false)
  })
})
