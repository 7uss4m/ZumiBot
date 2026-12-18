import { describe, expect, it, vi } from 'vitest'
import type { IslandBridge, IslandLayout, IslandWakeEvent } from '@zumibot/shared/island'
import type { IslandTarget } from '../src/state/island'
import { WAKE_TIMEOUT_MS } from '../src/state/wakeBuffer'
import {
  applyClickIcon,
  applyCloseIsland,
  applyEndVoice,
  applyIslandAgent,
  applyIslandFolder,
  applyIslandLast,
  applyIslandLayout,
  applyIslandPicks,
  applyOpenVoiceChat,
  applyVoiceShortcut,
  applyWakeStart,
  createIslandStore,
  initialIslandState,
  type WakeBefore,
  type WakeRestore
} from '../src/state/islandStore'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(err: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

const makeLayout = (y = 100): IslandLayout => ({
  strip: { x: 0, y, width: 48, height: 120 },
  popup: { x: 56, y, width: 360, height: 480 }
})

interface FakeTimerEntry {
  id: number
  fn: () => void
  ms: number
  cleared: boolean
}

function fakeClock(start = 1000) {
  let current = start
  let nextId = 1
  const timers: FakeTimerEntry[] = []
  const setTimeout = vi.fn((fn: () => void, ms: number): number => {
    const id = nextId++
    timers.push({ id, fn, ms, cleared: false })
    return id
  })
  const clearTimeout = vi.fn((id: number): void => {
    const entry = timers.find((t) => t.id === id)
    if (entry) entry.cleared = true
  })
  const now = vi.fn(() => current)
  return {
    setTimeout,
    clearTimeout,
    now,
    timers,
    setNow(t: number) {
      current = t
    },
    advance(ms: number) {
      current += ms
    },
    fireLatest() {
      const entry = [...timers].reverse().find((t) => !t.cleared)
      if (!entry) throw new Error('No active timer to fire')
      entry.cleared = true
      entry.fn()
    }
  }
}

interface FakeBridgeOpts {
  legacy?: boolean
}

function fakeBridge(opts: FakeBridgeOpts = {}) {
  const callOrder: string[] = []
  const agentsPending: Deferred<string[]>[] = []
  let layoutCb: ((l: IslandLayout) => void) | null = null
  let agentsCb: ((a: string[]) => void) | null = null
  let voiceCb: ((on: boolean) => void) | null = null
  let wakeCb: ((e: IslandWakeEvent) => void) | null = null

  const offLayout = vi.fn(() => {
    layoutCb = null
  })
  const offAgents = vi.fn(() => {
    agentsCb = null
  })
  const offVoice = vi.fn(() => {
    voiceCb = null
  })
  const offWake = vi.fn(() => {
    wakeCb = null
  })

  const onLayout = vi.fn((cb: (l: IslandLayout) => void) => {
    callOrder.push('onLayout')
    layoutCb = cb
    return offLayout
  })
  const onAgents = vi.fn((cb: (a: string[]) => void) => {
    callOrder.push('onAgents')
    agentsCb = cb
    return offAgents
  })
  const onVoice = vi.fn((cb: (on: boolean) => void) => {
    callOrder.push('onVoice')
    voiceCb = cb
    return offVoice
  })
  const onWake = vi.fn((cb: (e: IslandWakeEvent) => void) => {
    callOrder.push('onWake')
    wakeCb = cb
    return offWake
  })
  const agents = vi.fn(() => {
    callOrder.push('agents')
    const d = deferred<string[]>()
    agentsPending.push(d)
    return d.promise
  })
  const voiceEnded = vi.fn()

  const bridge: IslandBridge = {
    ready: vi.fn(),
    agents,
    onAgents,
    setShape: vi.fn(),
    onLayout,
    drag: vi.fn(),
    openMain: vi.fn(),
    openAttachment: vi.fn(() => Promise.resolve(true)),
    ...(opts.legacy ? {} : { onVoice, voiceEnded, onWake })
  }

  return {
    bridge,
    callOrder,
    agentsPending,
    onLayout,
    onAgents,
    onVoice,
    onWake,
    agents,
    voiceEnded,
    offLayout,
    offAgents,
    offVoice,
    offWake,
    emitLayout(l: IslandLayout) {
      if (!layoutCb) throw new Error('onLayout not subscribed')
      layoutCb(l)
    },
    emitAgents(picks: string[]) {
      if (!agentsCb) throw new Error('onAgents not subscribed')
      agentsCb(picks)
    },
    emitVoice(on: boolean) {
      if (!voiceCb) throw new Error('onVoice not subscribed')
      voiceCb(on)
    },
    emitWake(e: IslandWakeEvent) {
      if (!wakeCb) throw new Error('onWake not subscribed')
      wakeCb(e)
    }
  }
}

describe('islandStore pure transitions', () => {
  it('replaces snapshots on change and preserves identity on no-ops', () => {
    const layout = makeLayout()
    const s1 = applyIslandLayout(initialIslandState, layout)
    expect(s1.layout).toBe(layout)
    expect(applyIslandLayout(s1, layout)).toBe(s1)

    const picks = ['Scout', 'Coder']
    const s2 = applyIslandPicks(s1, picks)
    expect(s2.picks).toBe(picks)
    expect(applyIslandPicks(s2, picks)).toBe(s2)

    const s3 = applyIslandAgent(s2, 'Scout')
    expect(s3.agent).toBe('Scout')
    expect(applyIslandAgent(s3, 'Scout')).toBe(s3)

    const s4 = applyIslandLast(s3, 'Scout', { kind: 'chat', chatId: 'c1' })
    expect(s4.last).toEqual({ Scout: { kind: 'chat', chatId: 'c1' } })
    expect(applyIslandLast(s4, 'Scout', { kind: 'chat', chatId: 'c1' })).toBe(s4)
    const s5 = applyIslandLast(s4, 'Scout', { kind: 'new' })
    expect(s5.last).toEqual({ Scout: { kind: 'new' } })
    expect(applyIslandLast(s5, 'Scout', { kind: 'new' })).toBe(s5)

    const s6 = applyIslandFolder(s5, { agent: 'Scout', cwd: '/proj' })
    expect(s6.folder).toEqual({ agent: 'Scout', cwd: '/proj' })
    expect(applyIslandFolder(s6, { agent: 'Scout', cwd: '/proj' })).toBe(s6)
    expect(applyIslandFolder(initialIslandState, null)).toBe(initialIslandState)

    const closed = applyCloseIsland(s6)
    expect(closed.agent).toBeNull()
    expect(closed.voiceAgent).toBeNull()
    expect(applyCloseIsland(closed)).toBe(closed)
  })

  it('voice, wake, openVoiceChat and clickIcon pure transitions match App writes', () => {
    const withVoiceAgent = applyOpenVoiceChat(initialIslandState, 'Extra')
    expect(withVoiceAgent).toMatchObject({ voice: false, wake: false, agent: 'Extra', voiceAgent: 'Extra' })
    expect(applyOpenVoiceChat(withVoiceAgent, 'Extra')).toBe(withVoiceAgent)

    // Shortcut on clears agent, voiceAgent and wake.
    const shortcutOn = applyVoiceShortcut({ ...withVoiceAgent, wake: true }, true)
    expect(shortcutOn).toMatchObject({ voice: true, wake: false, agent: null, voiceAgent: null })
    expect(applyVoiceShortcut(shortcutOn, true)).toBe(shortcutOn)

    // Shortcut off clears voice and wake, leaving agent and voiceAgent untouched.
    const shortcutOff = applyVoiceShortcut({ ...withVoiceAgent, voice: true, wake: true }, false)
    expect(shortcutOff).toMatchObject({ voice: false, wake: false, agent: 'Extra', voiceAgent: 'Extra' })
    expect(applyVoiceShortcut(shortcutOff, false)).toBe(shortcutOff)

    // Wake start opens wake + voice and clears agent + voiceAgent; ignored while voice is true.
    const wakeOn = applyWakeStart(withVoiceAgent)
    expect(wakeOn).toMatchObject({ voice: true, wake: true, agent: null, voiceAgent: null })
    expect(applyWakeStart(wakeOn)).toBe(wakeOn)
    expect(applyWakeStart(shortcutOn)).toBe(shortcutOn)

    // End voice clears voice + wake and restores agent if provided.
    const restored = applyEndVoice(wakeOn, 'Scout')
    expect(restored).toMatchObject({ voice: false, wake: false, agent: 'Scout', voiceAgent: null })
    expect(applyEndVoice(restored, null)).toBe(restored)

    // Click icon toggles and clears voice/wake/voiceAgent.
    const clickedOpen = applyClickIcon(wakeOn, 'Scout', null)
    expect(clickedOpen).toMatchObject({ voice: false, wake: false, agent: 'Scout', voiceAgent: null })
    const clickedClose = applyClickIcon(clickedOpen, 'Scout', 'Scout')
    expect(clickedClose).toMatchObject({ voice: false, wake: false, agent: null, voiceAgent: null })
    expect(applyClickIcon(clickedClose, 'Scout', 'Scout')).toBe(clickedClose)
  })
})

describe('createIslandStore', () => {
  it('is completely inert when bridge is null', () => {
    const clock = fakeClock()
    const getWakeBefore = vi.fn(() => ({ agent: 'Scout', target: { kind: 'new' as const } }))
    const onWakeRestore = vi.fn()
    const store = createIslandStore({
      bridge: null,
      getWakeBefore,
      onWakeRestore,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })

    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)
    const wakeCb = vi.fn()
    const unsubWake = store.subscribeWake(wakeCb)

    const initial = store.getState()
    expect(initial).toBe(initialIslandState)

    store.setAgent('Scout')
    store.recordLast('Scout', { kind: 'chat', chatId: 'c1' })
    store.setFolder({ agent: 'Scout', cwd: '/proj' })
    store.close()
    expect(store.endVoice()).toBeNull()
    expect(store.clickIcon('Scout')).toBe(false)
    store.openVoiceChat('Scout')
    store.markWakeStarted()

    expect(store.getState()).toBe(initial)
    expect(onChange).not.toHaveBeenCalled()
    expect(wakeCb).not.toHaveBeenCalled()
    expect(getWakeBefore).not.toHaveBeenCalled()
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(clock.setTimeout).not.toHaveBeenCalled()
    unsubWake()
    unsub()
  })

  it('subscribes onLayout, onAgents, onVoice and onWake before asking agents(), and tears down on last unsubscribe', async () => {
    const fb = fakeBridge()
    const clock = fakeClock()
    const store = createIslandStore({
      bridge: fb.bridge,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })

    expect(fb.callOrder).toEqual([])
    const first = store.getState()
    expect(first).toEqual(initialIslandState)
    expect(store.getState()).toBe(first)

    const offA = store.subscribe(vi.fn())
    const offB = store.subscribe(vi.fn())
    expect(fb.callOrder).toEqual(['onLayout', 'onAgents', 'onVoice', 'onWake', 'agents'])

    // Unsubscribing one listener keeps bridge listeners attached.
    offA()
    expect(fb.offLayout).not.toHaveBeenCalled()
    expect(fb.offAgents).not.toHaveBeenCalled()
    expect(fb.offVoice).not.toHaveBeenCalled()
    expect(fb.offWake).not.toHaveBeenCalled()

    // Start a wake timer, then tear down the last listener: listeners and wake timer are cleaned up.
    fb.emitWake({ phase: 'start' })
    expect(clock.timers).toHaveLength(1)
    expect(clock.timers[0].cleared).toBe(false)

    offB()
    expect(fb.offLayout).toHaveBeenCalledTimes(1)
    expect(fb.offAgents).toHaveBeenCalledTimes(1)
    expect(fb.offVoice).toHaveBeenCalledTimes(1)
    expect(fb.offWake).toHaveBeenCalledTimes(1)
    expect(clock.clearTimeout).toHaveBeenCalledWith(clock.timers[0].id)

    // A stale agents() answer from the torn-down cycle is ignored.
    const afterStop = store.getState()
    fb.agentsPending[0].resolve(['Stale'])
    await flush()
    expect(store.getState()).toBe(afterStop)
  })

  it('picks: push before agents() answer wins, agents() answer works when first, and failure falls back to []', async () => {
    // Case 1: push arrives before agents() resolves -> pushed wins.
    const fb1 = fakeBridge()
    const store1 = createIslandStore({ bridge: fb1.bridge })
    const onChange1 = vi.fn()
    const unsub1 = store1.subscribe(onChange1)

    fb1.emitAgents(['Pushed'])
    expect(store1.getState().picks).toEqual(['Pushed'])
    expect(onChange1).toHaveBeenCalledTimes(1)
    const afterPush = store1.getState()

    fb1.agentsPending[0].resolve(['Initial'])
    await flush()
    expect(store1.getState()).toBe(afterPush)
    expect(onChange1).toHaveBeenCalledTimes(1)
    unsub1()

    // Case 2: agents() resolves before push -> answer applies, later push replaces it.
    const fb2 = fakeBridge()
    const store2 = createIslandStore({ bridge: fb2.bridge })
    const onChange2 = vi.fn()
    const unsub2 = store2.subscribe(onChange2)

    fb2.agentsPending[0].resolve(['Initial'])
    await flush()
    expect(store2.getState().picks).toEqual(['Initial'])
    expect(onChange2).toHaveBeenCalledTimes(1)

    fb2.emitAgents(['Updated'])
    expect(store2.getState().picks).toEqual(['Updated'])
    expect(onChange2).toHaveBeenCalledTimes(2)
    unsub2()

    // Case 3: agents() rejects before push -> falls back to [].
    const fb3 = fakeBridge()
    const store3 = createIslandStore({ bridge: fb3.bridge })
    const onChange3 = vi.fn()
    const unsub3 = store3.subscribe(onChange3)

    fb3.agentsPending[0].reject(new Error('IPC failed'))
    await flush()
    expect(store3.getState().picks).toEqual([])
    expect(onChange3).toHaveBeenCalledTimes(1)
    unsub3()

    // Case 4: push arrives before agents() rejects -> pushed still wins.
    const fb4 = fakeBridge()
    const store4 = createIslandStore({ bridge: fb4.bridge })
    const unsub4 = store4.subscribe(vi.fn())

    fb4.emitAgents(['Pushed'])
    fb4.agentsPending[0].reject(new Error('IPC failed'))
    await flush()
    expect(store4.getState().picks).toEqual(['Pushed'])
    unsub4()
  })

  it('applies layout pushes and keeps snapshot identity when the same layout object repeats', () => {
    const fb = fakeBridge()
    const store = createIslandStore({ bridge: fb.bridge })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const l1 = makeLayout(100)
    fb.emitLayout(l1)
    const after1 = store.getState()
    expect(after1.layout).toBe(l1)
    expect(onChange).toHaveBeenCalledTimes(1)

    fb.emitLayout(l1)
    expect(store.getState()).toBe(after1)
    expect(onChange).toHaveBeenCalledTimes(1)

    const l2 = makeLayout(200)
    fb.emitLayout(l2)
    expect(store.getState().layout).toBe(l2)
    expect(onChange).toHaveBeenCalledTimes(2)
    unsub()
  })

  it('handles voice shortcut on/off writes and lets the shortcut win over a wake talk', () => {
    const fb = fakeBridge()
    const clock = fakeClock()
    const onWakeRestore = vi.fn((_t: IslandTarget, commit: () => void) => commit())
    const store = createIslandStore({
      bridge: fb.bridge,
      getWakeBefore: () => ({ agent: 'Scout', target: { kind: 'chat', chatId: 'c1' } }),
      onWakeRestore,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Open a voice-only agent popup first, then trigger shortcut on: clears agent & voiceAgent in one notification.
    store.openVoiceChat('Extra')
    fb.voiceEnded.mockClear()
    onChange.mockClear()

    fb.emitVoice(true)
    expect(store.getState()).toMatchObject({ voice: true, wake: false, agent: null, voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Shortcut off closes voice and notifies shell via voiceEnded.
    fb.emitVoice(false)
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: null, voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // Shortcut on wins over a running wake talk: cancels timer, clears wake & wakeRun (no restore later).
    fb.emitWake({ phase: 'start' })
    expect(store.getState()).toMatchObject({ voice: true, wake: true })
    expect(onChange).toHaveBeenCalledTimes(3)
    const wakeTimerId = clock.timers[0].id

    fb.emitVoice(true)
    expect(store.getState()).toMatchObject({ voice: true, wake: false, agent: null, voiceAgent: null })
    expect(clock.clearTimeout).toHaveBeenCalledWith(wakeTimerId)
    expect(onChange).toHaveBeenCalledTimes(4)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // Ending the shortcut talk does not restore the popup that stood before the overridden wake talk.
    expect(store.endVoice()).toBeNull()
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: null })
    expect(fb.voiceEnded).toHaveBeenCalledTimes(2)

    // Shortcut off during a wake talk also ends it without restoring `before` and calls voiceEnded.
    fb.emitWake({ phase: 'start' })
    onChange.mockClear()
    fb.emitVoice(false)
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: null })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(fb.voiceEnded).toHaveBeenCalledTimes(3)

    unsub()
  })

  it('wake start is ignored while a talk runs, buffers events for late subscribers, and forwards live events', () => {
    const fb = fakeBridge()
    const clock = fakeClock(5000)
    const store = createIslandStore({
      bridge: fb.bridge,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Events before start are ignored.
    fb.emitWake({ phase: 'level', level: 0.5 })
    fb.emitWake({ phase: 'cancel' })
    expect(onChange).not.toHaveBeenCalled()
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Start while a shortcut talk runs is ignored.
    fb.emitVoice(true)
    const duringShortcut = store.getState()
    expect(onChange).toHaveBeenCalledTimes(1)
    fb.emitWake({ phase: 'start' })
    expect(store.getState()).toBe(duringShortcut)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(clock.setTimeout).not.toHaveBeenCalled()

    fb.emitVoice(false)
    onChange.mockClear()

    // Wake start opens wake + voice in one notification and schedules the WAKE_TIMEOUT_MS cap.
    store.setAgent('Scout')
    onChange.mockClear()
    fb.emitWake({ phase: 'start' })
    expect(store.getState()).toMatchObject({ voice: true, wake: true, agent: null, voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(clock.setTimeout).toHaveBeenCalledTimes(1)
    expect(clock.timers[0].ms).toBe(WAKE_TIMEOUT_MS)

    // A second start while the wake talk runs is ignored.
    const duringWake = store.getState()
    fb.emitWake({ phase: 'start' })
    expect(store.getState()).toBe(duringWake)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(clock.setTimeout).toHaveBeenCalledTimes(1)

    // Shell sends levels and a clip before VoiceTalkView mounts: late subscriber gets the clip replayed.
    const wav = new ArrayBuffer(64)
    fb.emitWake({ phase: 'level', level: 0.2 })
    fb.emitWake({ phase: 'level', level: 0.7 })
    fb.emitWake({ phase: 'clip', wav })

    const late = vi.fn()
    const offLate = store.subscribeWake(late)
    expect(late.mock.calls).toEqual([[{ phase: 'clip', wav }]])

    // Live events reach subscribed listeners after mount too.
    offLate()
    store.endVoice()

    fb.emitWake({ phase: 'start' })
    fb.emitWake({ phase: 'level', level: 0.3 })
    const live = vi.fn()
    const offLive = store.subscribeWake(live)
    expect(live.mock.calls).toEqual([[{ phase: 'level', level: 0.3 }]])
    fb.emitWake({ phase: 'noSpeech' })
    expect(live.mock.calls).toEqual([[{ phase: 'level', level: 0.3 }], [{ phase: 'noSpeech' }]])

    offLive()
    unsub()
  })

  it('wake timeout ends stalled talks via wakeTimedOut and restores the previous popup, unless started + terminal arrived', () => {
    const fb = fakeBridge()
    const clock = fakeClock(10_000)
    const before: WakeBefore = { agent: 'Scout', target: { kind: 'chat', chatId: 'c1' } }
    const restoreCalls: { target: WakeBefore['target']; agentDuringCommit: string | null }[] = []
    const onWakeRestore: WakeRestore = (target, commit) => {
      commit()
      restoreCalls.push({ target, agentDuringCommit: store.getState().agent })
    }
    const store = createIslandStore({
      bridge: fb.bridge,
      getWakeBefore: () => before,
      onWakeRestore,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Case 1: no terminal event arrives by WAKE_TIMEOUT_MS -> times out and restores `before`.
    fb.emitWake({ phase: 'start' })
    store.markWakeStarted()
    onChange.mockClear()

    // Firing 1ms early does not time out (wakeTimedOut checks elapsed >= WAKE_TIMEOUT_MS).
    clock.setNow(10_000 + WAKE_TIMEOUT_MS - 1)
    clock.fireLatest()
    expect(store.getState().voice).toBe(true)
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Start fresh and advance full WAKE_TIMEOUT_MS.
    store.endVoice()
    fb.voiceEnded.mockClear()
    restoreCalls.length = 0
    clock.setNow(20_000)

    fb.emitWake({ phase: 'start' })
    onChange.mockClear()
    clock.advance(WAKE_TIMEOUT_MS)
    clock.fireLatest()

    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'Scout' })
    expect(restoreCalls).toEqual([{ target: { kind: 'chat', chatId: 'c1' }, agentDuringCommit: 'Scout' }])
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // Case 2: clip arrived, but markWakeStarted was NEVER called (talk settings never loaded) -> still times out.
    fb.voiceEnded.mockClear()
    restoreCalls.length = 0
    clock.setNow(30_000)

    fb.emitWake({ phase: 'start' })
    fb.emitWake({ phase: 'clip', wav: new ArrayBuffer(64) })
    clock.advance(WAKE_TIMEOUT_MS)
    clock.fireLatest()

    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'Scout' })
    expect(restoreCalls).toEqual([{ target: { kind: 'chat', chatId: 'c1' }, agentDuringCommit: 'Scout' }])
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // Case 3: markWakeStarted WAS called AND clip arrived -> started talk ends on its own, timeout does nothing.
    fb.voiceEnded.mockClear()
    restoreCalls.length = 0
    clock.setNow(40_000)

    fb.emitWake({ phase: 'start' })
    store.markWakeStarted()
    fb.emitWake({ phase: 'clip', wav: new ArrayBuffer(64) })
    clock.advance(WAKE_TIMEOUT_MS)
    clock.fireLatest()

    expect(store.getState()).toMatchObject({ voice: true, wake: true, agent: null })
    expect(restoreCalls).toEqual([])
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    unsub()
  })

  it('wake cancel ends the talk immediately when no listener is attached, and defers to a listener when one is', () => {
    const fb = fakeBridge()
    const clock = fakeClock()
    let before: WakeBefore | null = { agent: 'Scout', target: { kind: 'new' } }
    const onWakeRestore = vi.fn((_t: IslandTarget, commit: () => void) => commit())
    const store = createIslandStore({
      bridge: fb.bridge,
      getWakeBefore: () => before,
      onWakeRestore,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // No wake listener: cancel ends the talk and restores the new-chat popup.
    fb.emitWake({ phase: 'start' })
    onChange.mockClear()
    fb.emitWake({ phase: 'cancel' })

    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'Scout' })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onWakeRestore).toHaveBeenCalledTimes(1)
    expect(onWakeRestore.mock.calls[0][0]).toEqual({ kind: 'new' })
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // With a wake listener: cancel is delivered to the listener without store auto-ending.
    fb.voiceEnded.mockClear()
    onWakeRestore.mockClear()
    before = { agent: 'Coder', target: { kind: 'chat', chatId: 'c2' } }
    fb.emitWake({ phase: 'start' })
    const listener = vi.fn()
    const offWake = store.subscribeWake(listener)

    fb.emitWake({ phase: 'cancel' })
    expect(listener).toHaveBeenCalledWith({ phase: 'cancel' })
    expect(store.getState().voice).toBe(true)
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Listener ends the talk explicitly (with a custom restore override, as VoiceTalkView's onEnded does).
    const customRestore = vi.fn((_t: IslandTarget, commit: () => void) => commit())
    const restored = store.endVoice(customRestore)
    expect(restored).toEqual({ kind: 'chat', chatId: 'c2' })
    expect(customRestore).toHaveBeenCalledTimes(1)
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'Coder' })
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    offWake()
    unsub()
  })

  it('endVoice restores the popup via popupAfterTalk, and openVoiceChat suppresses restore', () => {
    const fb = fakeBridge()
    const clock = fakeClock()
    const onWakeRestore = vi.fn()
    const store = createIslandStore({
      bridge: fb.bridge,
      getWakeBefore: () => ({ agent: 'Scout', target: { kind: 'chat', chatId: 'c9' } }),
      onWakeRestore,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Even if onWakeRestore omits calling commit(), endVoice still commits state once and returns the restored target.
    fb.emitWake({ phase: 'start' })
    onChange.mockClear()
    const back = store.endVoice()
    expect(back).toEqual({ kind: 'chat', chatId: 'c9' })
    expect(onWakeRestore).toHaveBeenCalledTimes(1)
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'Scout' })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // openVoiceChat with an agent opens that agent's popup, clears wakeRun (no restore), cancels timer, notifies once.
    fb.voiceEnded.mockClear()
    onWakeRestore.mockClear()
    fb.emitWake({ phase: 'start' })
    const timerId = clock.timers[clock.timers.length - 1].id
    onChange.mockClear()

    store.openVoiceChat('VoiceOnly')
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'VoiceOnly', voiceAgent: 'VoiceOnly' })
    expect(clock.clearTimeout).toHaveBeenCalledWith(timerId)
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    // openVoiceChat with null ends the wake talk without restoring the previous popup.
    fb.voiceEnded.mockClear()
    fb.emitWake({ phase: 'start' })
    onChange.mockClear()

    store.openVoiceChat(null)
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: null, voiceAgent: null })
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    unsub()
  })

  it('clickIcon toggles popups, clears voiceAgent, and ends a running voice talk without restoring wake before', () => {
    const fb = fakeBridge()
    const clock = fakeClock()
    const onWakeRestore = vi.fn()
    const store = createIslandStore({
      bridge: fb.bridge,
      getWakeBefore: () => ({ agent: 'Scout', target: { kind: 'chat', chatId: 'c1' } }),
      onWakeRestore,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now
    })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Closed -> open Scout (no voice running, so voiceEnded is not called).
    expect(store.clickIcon('Scout')).toBe(true)
    expect(store.getState()).toMatchObject({ agent: 'Scout', voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Open Scout -> click Scout closes it.
    expect(store.clickIcon('Scout')).toBe(false)
    expect(store.getState()).toMatchObject({ agent: null, voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Stale agent with explicit openAgent=null opens instead of closing.
    store.setAgent('Scout')
    onChange.mockClear()
    expect(store.clickIcon('Scout', null)).toBe(true)
    expect(store.getState().agent).toBe('Scout')
    expect(onChange).not.toHaveBeenCalled()

    // Switching away from a voice-only agent clears voiceAgent in one notification.
    store.openVoiceChat('VoiceOnly')
    fb.voiceEnded.mockClear()
    onChange.mockClear()
    expect(store.clickIcon('Coder', 'VoiceOnly')).toBe(true)
    expect(store.getState()).toMatchObject({ agent: 'Coder', voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).not.toHaveBeenCalled()

    // Clicking an icon during a wake talk cancels wake restore, ends voice, opens clicked agent in one notification.
    fb.emitWake({ phase: 'start' })
    const timerId = clock.timers[clock.timers.length - 1].id
    onChange.mockClear()

    expect(store.clickIcon('Coder', null)).toBe(true)
    expect(store.getState()).toMatchObject({ voice: false, wake: false, agent: 'Coder', voiceAgent: null })
    expect(clock.clearTimeout).toHaveBeenCalledWith(timerId)
    expect(onWakeRestore).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fb.voiceEnded).toHaveBeenCalledTimes(1)

    unsub()
  })

  it('tracks close, setAgent, recordLast, setFolder with stable identity, single notifications, and legacy bridges', () => {
    const fb = fakeBridge({ legacy: true })
    const store = createIslandStore({ bridge: fb.bridge })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.openVoiceChat('Extra')
    expect(store.getState()).toMatchObject({ agent: 'Extra', voiceAgent: 'Extra' })
    expect(onChange).toHaveBeenCalledTimes(1)

    store.close()
    expect(store.getState()).toMatchObject({ agent: null, voiceAgent: null })
    expect(onChange).toHaveBeenCalledTimes(2)
    const afterClose = store.getState()
    store.close()
    expect(store.getState()).toBe(afterClose)
    expect(onChange).toHaveBeenCalledTimes(2)

    store.recordLast('Scout', { kind: 'chat', chatId: 'c1' })
    const afterLast = store.getState()
    expect(afterLast.last).toEqual({ Scout: { kind: 'chat', chatId: 'c1' } })
    expect(onChange).toHaveBeenCalledTimes(3)
    store.recordLast('Scout', { kind: 'chat', chatId: 'c1' })
    expect(store.getState()).toBe(afterLast)
    expect(onChange).toHaveBeenCalledTimes(3)

    store.setFolder({ agent: 'Scout', cwd: '/proj' })
    const afterFolder = store.getState()
    expect(afterFolder.folder).toEqual({ agent: 'Scout', cwd: '/proj' })
    expect(onChange).toHaveBeenCalledTimes(4)
    store.setFolder({ agent: 'Scout', cwd: '/proj' })
    expect(store.getState()).toBe(afterFolder)
    expect(onChange).toHaveBeenCalledTimes(4)

    // Unsubscribing during notification does not skip remaining subscribers.
    let offSelf: (() => void) | null = null
    const self = vi.fn(() => offSelf?.())
    const peer = vi.fn()
    offSelf = store.subscribe(self)
    const offPeer = store.subscribe(peer)
    store.setAgent('Scout')
    expect(self).toHaveBeenCalledTimes(1)
    expect(peer).toHaveBeenCalledTimes(1)
    store.setAgent(null)
    expect(self).toHaveBeenCalledTimes(1)
    expect(peer).toHaveBeenCalledTimes(2)

    offPeer()
    unsub()
  })
})
