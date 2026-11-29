import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IslandWakeEvent } from '@zumibot/shared/island'
import type { IslandHost } from '../src/main/island'
import { createLiveListening, type LiveListening } from '../src/main/liveListening'
import type { WakeListenerEvent } from '../src/main/wakeListener'

interface FakeHandle {
  on(e: WakeListenerEvent): void
  resume: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}

function setup(platform: NodeJS.Platform = 'darwin') {
  const handles: FakeHandle[] = []
  let throwOnStart = false
  const listener = vi.fn((o: { on(e: WakeListenerEvent): void }) => {
    if (throwOnStart) throw new Error('no window')
    const h: FakeHandle = { on: o.on, resume: vi.fn(), cancel: vi.fn(), stop: vi.fn() }
    handles.push(h)
    return h
  })
  let voiceCb: (v: boolean) => void = () => {}
  let unsupportedCb: () => void = () => {}
  const wakeEvents: IslandWakeEvent[] = []
  const island = {
    wakeStart: vi.fn(() => voiceCb(true)), // the island sets its voice flag on a wake
    wakeEvent: vi.fn((e: IslandWakeEvent) => void wakeEvents.push(e)),
    onWakeUnsupported: (cb: () => void) => void (unsupportedCb = cb),
    onVoiceChange: (cb: (v: boolean) => void) => void (voiceCb = cb)
  }
  const power = Object.assign(new EventEmitter(), { getSystemIdleState: vi.fn(() => 'active' as string) })
  let now = 1_000_000
  const statuses: string[] = []
  const live = createLiveListening({
    island: island as unknown as IslandHost,
    listener: listener as never,
    listenerOptions: { pagePath: 'p', preload: 'x', processPath: 'q', sherpaDir: 's', modelDir: 'm', debug: false },
    power: power as never,
    platform,
    now: () => now,
    onStatus: (s) => void statuses.push(s)
  })
  const ready = (l: LiveListening = live): void => {
    l.setSetting(true)
    l.setConnected(true)
    l.setUsable(true)
  }
  return {
    live,
    handles,
    listener,
    island,
    power,
    wakeEvents,
    statuses,
    ready,
    voice: (v: boolean) => voiceCb(v),
    unsupported: () => unsupportedCb(),
    advance: (ms: number) => void (now += ms),
    failStart: (v: boolean) => void (throwOnStart = v)
  }
}

describe('createLiveListening', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('starts only once the setting, a server and a usable page all hold', () => {
    const t = setup()
    t.live.setSetting(true)
    t.live.setConnected(true)
    expect(t.listener).not.toHaveBeenCalled()
    expect(t.live.status()).toBe('not-usable')
    t.live.setUsable(true)
    expect(t.listener).toHaveBeenCalledTimes(1)
    expect(t.live.status()).toBe('listening')
    expect(t.statuses).toEqual(['not-usable', 'listening'])
  })

  it('stops when any of them goes away', () => {
    const t = setup()
    t.ready()
    t.live.setConnected(false)
    expect(t.handles[0]!.stop).toHaveBeenCalledTimes(1)
    t.live.setConnected(true)
    expect(t.handles).toHaveLength(2)
    t.live.setSetting(false)
    expect(t.handles[1]!.stop).toHaveBeenCalledTimes(1)
    expect(t.live.status()).toBe('off')
  })

  it('a wake starts the island capture, and levels, the clip and no-speech follow it', () => {
    const t = setup()
    t.ready()
    const { on } = t.handles[0]!
    on({ type: 'wake' })
    expect(t.island.wakeStart).toHaveBeenCalledTimes(1)
    expect(t.live.capturing()).toBe(true)
    on({ type: 'level', level: 0.3 })
    const wav = new ArrayBuffer(50)
    on({ type: 'clip', wav })
    expect(t.wakeEvents).toEqual([
      { phase: 'level', level: 0.3 },
      { phase: 'clip', wav }
    ])
    expect(t.live.capturing()).toBe(false)
    // the voice request now runs: no resume until it is over
    expect(t.handles[0]!.resume).not.toHaveBeenCalled()
    t.voice(false)
    expect(t.handles[0]!.resume).toHaveBeenCalledTimes(1)
  })

  it('no-speech passes on and listening resumes when the page ends its talk', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'wake' })
    t.handles[0]!.on({ type: 'noSpeech' })
    expect(t.wakeEvents).toEqual([{ phase: 'noSpeech' }])
    t.voice(false)
    expect(t.handles[0]!.resume).toHaveBeenCalledTimes(1)
  })

  it('ignores a wake while a voice request runs and sends the engine back to waiting', () => {
    const t = setup()
    t.ready()
    t.voice(true)
    t.handles[0]!.on({ type: 'wake' })
    expect(t.island.wakeStart).not.toHaveBeenCalled()
    expect(t.handles[0]!.cancel).toHaveBeenCalledTimes(1)
    t.voice(false)
    expect(t.handles[0]!.resume).toHaveBeenCalledTimes(1)
  })

  it('cancelCapture drops the capture and tells the island; a capture is also dropped by a page that cannot take it', () => {
    const t = setup()
    t.ready()
    t.live.cancelCapture() // nothing to cancel
    expect(t.island.wakeEvent).not.toHaveBeenCalled()
    t.handles[0]!.on({ type: 'wake' })
    t.live.cancelCapture()
    expect(t.handles[0]!.cancel).toHaveBeenCalledTimes(1)
    expect(t.wakeEvents).toEqual([{ phase: 'cancel' }])
    expect(t.live.capturing()).toBe(false)
    t.handles[0]!.on({ type: 'wake' })
    t.unsupported()
    expect(t.handles[0]!.cancel).toHaveBeenCalledTimes(2)
    expect(t.live.capturing()).toBe(false)
  })

  it('the page ending the request mid-capture drops the capture', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'wake' })
    t.voice(false)
    expect(t.handles[0]!.cancel).toHaveBeenCalledTimes(1)
    expect(t.live.capturing()).toBe(false)
    expect(t.handles[0]!.resume).toHaveBeenCalledTimes(1)
  })

  it('turning off during a capture cancels it on the island', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'wake' })
    t.live.setSetting(false)
    expect(t.wakeEvents).toEqual([{ phase: 'cancel' }])
    expect(t.handles[0]!.stop).toHaveBeenCalled()
  })

  it('lock and suspend tear it down; unlock and resume bring it back', () => {
    const t = setup()
    t.ready()
    t.power.emit('lock-screen')
    expect(t.handles[0]!.stop).toHaveBeenCalledTimes(1)
    t.power.emit('unlock-screen')
    expect(t.handles).toHaveLength(2)
    t.power.emit('suspend')
    expect(t.handles[1]!.stop).toHaveBeenCalledTimes(1)
    t.power.emit('resume')
    expect(t.handles).toHaveLength(3)
  })

  it('a resume from sleep does not clear a lock the screen still holds', () => {
    const t = setup()
    t.ready()
    t.power.emit('lock-screen')
    t.power.emit('suspend')
    t.power.emit('resume') // macOS and Windows do not send lock-screen again: the lock screen is still up
    expect(t.handles).toHaveLength(1)
    t.power.emit('unlock-screen')
    expect(t.handles).toHaveLength(2)
  })

  it('mic trouble is shown and pauses listening; the engine is not resumed until the mic is back', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'mic', state: 'denied' })
    expect(t.live.status()).toBe('mic-error')
    expect(t.handles).toHaveLength(1)
    t.handles[0]!.on({ type: 'mic', state: 'ok' })
    expect(t.live.status()).toBe('listening')
  })

  it('a mic error mid-capture drops the capture', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'wake' })
    t.handles[0]!.on({ type: 'mic', state: 'lost' })
    expect(t.wakeEvents).toEqual([{ phase: 'cancel' }])
  })

  it('off and on again retries after a mic error', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'mic', state: 'denied' })
    t.live.setSetting(false)
    t.live.setSetting(true)
    expect(t.handles).toHaveLength(2)
    expect(t.live.status()).toBe('listening')
  })

  it('restarts a crashed process 3 times in 10 minutes, then stays down', () => {
    const t = setup()
    t.ready()
    for (let n = 1; n <= 3; n++) {
      t.handles[n - 1]!.on({ type: 'exit', crashed: true })
      expect(t.handles).toHaveLength(n + 1)
      t.advance(60_000)
    }
    t.handles[3]!.on({ type: 'exit', crashed: true })
    expect(t.handles).toHaveLength(4)
    expect(t.live.status()).toBe('crashed')
    // the setting stays on; turning it off and on gives a fresh budget
    t.live.setSetting(false)
    t.live.setSetting(true)
    expect(t.handles).toHaveLength(5)
  })

  it('a crash outside the 10 minute window is forgiven', () => {
    const t = setup()
    t.ready()
    for (let n = 1; n <= 3; n++) {
      t.handles[n - 1]!.on({ type: 'exit', crashed: true })
      t.advance(60_000)
    }
    t.advance(11 * 60_000)
    t.handles[3]!.on({ type: 'exit', crashed: true })
    expect(t.handles).toHaveLength(5)
    expect(t.live.status()).toBe('listening')
  })

  it('a crash in a capture cancels it on the island', () => {
    const t = setup()
    t.ready()
    t.handles[0]!.on({ type: 'wake' })
    t.handles[0]!.on({ type: 'exit', crashed: true })
    expect(t.wakeEvents).toEqual([{ phase: 'cancel' }])
    expect(t.live.capturing()).toBe(false)
  })

  it('a listener that cannot be made counts as a crash and never loops past the budget', () => {
    const t = setup()
    t.failStart(true)
    t.ready()
    expect(t.listener).toHaveBeenCalledTimes(4)
    expect(t.live.status()).toBe('crashed')
  })

  it('ignores events from a listener that was replaced', () => {
    const t = setup()
    t.ready()
    const old = t.handles[0]!
    t.live.setConnected(false)
    t.live.setConnected(true)
    old.on({ type: 'wake' })
    expect(t.island.wakeStart).not.toHaveBeenCalled()
  })

  describe('Linux lock detection', () => {
    it('polls the idle state every 5 s while it would run, and pauses and resumes on its word', () => {
      const t = setup('linux')
      t.ready()
      t.power.getSystemIdleState.mockReturnValue('locked')
      vi.advanceTimersByTime(5_000)
      expect(t.power.getSystemIdleState).toHaveBeenCalledWith(60)
      expect(t.handles[0]!.stop).toHaveBeenCalledTimes(1)
      t.power.getSystemIdleState.mockReturnValue('active')
      vi.advanceTimersByTime(5_000) // still polling while locked, or it could never unlock
      expect(t.handles).toHaveLength(2)
    })

    it('does not poll elsewhere, or when it is not running, and clears the timer on dispose', () => {
      const mac = setup('darwin')
      mac.ready()
      vi.advanceTimersByTime(20_000)
      expect(mac.power.getSystemIdleState).not.toHaveBeenCalled()
      const lin = setup('linux')
      vi.advanceTimersByTime(20_000)
      expect(lin.power.getSystemIdleState).not.toHaveBeenCalled()
      lin.ready()
      lin.live.setSetting(false)
      vi.advanceTimersByTime(20_000)
      expect(lin.power.getSystemIdleState).not.toHaveBeenCalled()
      lin.live.setSetting(true)
      lin.live.dispose()
      vi.advanceTimersByTime(20_000)
      expect(lin.power.getSystemIdleState).not.toHaveBeenCalled()
    })
  })

  it('dispose stops the listener and removes the power listeners', () => {
    const t = setup()
    t.ready()
    t.live.dispose()
    expect(t.handles[0]!.stop).toHaveBeenCalledTimes(1)
    expect(t.power.listenerCount('lock-screen')).toBe(0)
    expect(t.power.listenerCount('resume')).toBe(0)
  })
})
