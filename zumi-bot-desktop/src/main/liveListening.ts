// When the wake word listens, and what happens on a wake: the one place that joins the setting, the server, the screen lock,
// the island and the wake listener. The decisions are pure (wakeState.ts); this keeps their inputs and acts on changes.
import type { WakeStatus } from '@zumibot/shared/island'
import type { IslandHost } from './island'
import type { startWakeListener, WakeListener, WakeListenerEvent } from './wakeListener'
import { CRASH_WINDOW_MS, crashAllowed, wakeListening, wakeRunning, wakeStatusOf, type WakeInputs } from './wakeState'

export interface LiveListening {
  setSetting(on: boolean): void
  /** Updates wake phrase or threshold and restarts the listener if currently running. */
  setWakeConfig?(phrase: string, threshold: number): void
  /** The app page's build handles wake clips and voice requests are usable there. */
  setUsable(on: boolean): void
  /** A server is connected. */
  setConnected(on: boolean): void
  capturing(): boolean
  /** Drops a wake capture in progress (the shortcut, a page that cannot take it); the island is told `cancel`. */
  cancelCapture(): void
  status(): WakeStatus
  dispose(): void
}

type PowerEvent = 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume'

/** What it uses of Electron's powerMonitor (whose overloaded `on` cannot be picked from directly). */
export interface PowerSource {
  on(event: PowerEvent, listener: () => void): unknown
  removeListener(event: PowerEvent, listener: () => void): unknown
  getSystemIdleState(idleThreshold: number): string
}

export interface LiveDeps {
  island: IslandHost
  listener: typeof startWakeListener
  /** Paths and debug; the events are this module's. */
  listenerOptions: Omit<Parameters<typeof startWakeListener>[0], 'on'>
  power: PowerSource
  platform: NodeJS.Platform
  now(): number
  onStatus(s: WakeStatus): void
}

const LOCK_POLL_MS = 5_000
const LOCK_IDLE_SECONDS = 60

export function createLiveListening(d: LiveDeps): LiveListening {
  let setting = false
  let connected = false
  let usable = false
  let screenLocked = false // lock-screen / unlock-screen
  let suspended = false // suspend / resume: a wake from sleep may land on the lock screen, so resume must not clear the lock
  let pollLocked = false // Linux: the idle state said locked (GNOME on X11 may not send lock-screen)
  let crashedOut = false
  let micError = false
  let voice = false
  let capturing = false
  let armed = false // the engine is listening for the keyword; it starts that way and only a capture or a clip ends it
  let restarts: number[] = []
  let current: { token: object; handle: WakeListener } | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let lastStatus: WakeStatus = 'off'
  let disposed = false
  let wakePhrase = d.listenerOptions.wakePhrase
  let wakeThreshold = d.listenerOptions.wakeThreshold

  const inputs = (): WakeInputs => ({
    setting,
    connected,
    usable,
    locked: screenLocked || suspended || pollLocked,
    crashedOut,
    micError,
    voice,
    capturing
  })

  function startListener(): void {
    micError = false
    armed = true
    const token = {}
    try {
      current = {
        token,
        handle: d.listener({ ...d.listenerOptions, wakePhrase, wakeThreshold, on: (e) => onEvent(token, e) })
      }
    } catch (err) {
      console.error('the wake listener could not start:', err instanceof Error ? err.message : String(err))
      current = null
      armed = false
      unexpectedExit()
    }
  }

  function stopListener(): void {
    const c = current
    current = null
    armed = false
    micError = false
    if (capturing) {
      capturing = false
      d.island.wakeEvent({ phase: 'cancel' })
    }
    c?.handle.stop()
  }

  // A listener that ended by itself: restart it unless it keeps dying (3 restarts in 10 minutes).
  function unexpectedExit(): void {
    current = null
    armed = false
    micError = false
    if (capturing) {
      capturing = false
      d.island.wakeEvent({ phase: 'cancel' }) // its clip will never come
    }
    const now = d.now()
    if (crashAllowed(restarts, now)) restarts = [...restarts.filter((t) => now - t < CRASH_WINDOW_MS), now]
    else crashedOut = true
    reconcile()
  }

  function onEvent(token: object, e: WakeListenerEvent): void {
    if (disposed || !current || current.token !== token) return
    switch (e.type) {
      case 'wake':
        armed = false
        // Armed by the engine only: a voice request or a capture runs, so this wake is not for anyone. The engine waits for resume.
        if (!wakeListening(inputs())) {
          current.handle.cancel()
          return
        }
        capturing = true
        d.island.wakeStart()
        break
      case 'level':
        if (capturing) d.island.wakeEvent({ phase: 'level', level: e.level })
        return
      case 'clip':
        if (!capturing) return
        capturing = false
        d.island.wakeEvent({ phase: 'clip', wav: e.wav })
        break
      case 'noSpeech':
        if (!capturing) return
        capturing = false
        d.island.wakeEvent({ phase: 'noSpeech' })
        break
      case 'mic':
        micError = e.state !== 'ok'
        if (micError) dropCapture()
        break
      case 'exit':
        unexpectedExit()
        return
    }
    reconcile()
  }

  function dropCapture(): void {
    if (!capturing) return
    capturing = false
    current?.handle.cancel()
    d.island.wakeEvent({ phase: 'cancel' })
  }

  function reconcile(): void {
    if (disposed) return
    const i = inputs()
    const run = wakeRunning(i)
    if (run && !current && !crashedOut) startListener()
    else if (!run && current) stopListener()
    if (current && !armed && wakeListening(inputs())) {
      armed = true
      current.handle.resume()
    }
    syncPoll()
    const s = wakeStatusOf(inputs())
    if (s !== lastStatus) {
      lastStatus = s
      d.onStatus(s)
    }
  }

  // Linux may not report a lock: the idle state is read while the wake word would otherwise run, locked or not.
  function syncPoll(): void {
    const want = d.platform === 'linux' && wakeRunning({ ...inputs(), locked: false })
    if (want && !pollTimer) {
      pollTimer = setInterval(pollLock, LOCK_POLL_MS)
      pollTimer.unref()
    } else if (!want && pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
      pollLocked = false
    }
  }

  function pollLock(): void {
    let locked = false
    try {
      locked = d.power.getSystemIdleState(LOCK_IDLE_SECONDS) === 'locked'
    } catch {
      // no lock information here: no pause on lock
    }
    if (locked === pollLocked) return
    pollLocked = locked
    reconcile()
  }

  const powerEvents: [PowerEvent, () => void][] = [
    ['lock-screen', () => ((screenLocked = true), reconcile())],
    ['unlock-screen', () => ((screenLocked = false), reconcile())],
    ['suspend', () => ((suspended = true), reconcile())],
    ['resume', () => ((suspended = false), reconcile())]
  ]
  for (const [ev, fn] of powerEvents) d.power.on(ev, fn)

  d.island.onWakeUnsupported(() => dropCapture())
  d.island.onVoiceChange((v) => {
    voice = v
    // The page ended the request (or went away) while the capture ran: its clip has nowhere to go.
    if (!v) dropCapture()
    reconcile()
  })

  return {
    setSetting(on) {
      if (on === setting) return
      setting = on
      if (on) {
        // Off and on again is the retry: a crash budget or a mic problem from before is forgotten.
        crashedOut = false
        restarts = []
        micError = false
      }
      reconcile()
    },
    setWakeConfig(phrase, threshold) {
      if (phrase === wakePhrase && threshold === wakeThreshold) return
      wakePhrase = phrase
      wakeThreshold = threshold
      if (current) {
        stopListener()
        reconcile()
      }
    },
    setUsable(on) {
      if (on === usable) return
      usable = on
      reconcile()
    },
    setConnected(on) {
      if (on === connected) return
      connected = on
      reconcile()
    },
    capturing: () => capturing,
    cancelCapture() {
      if (!capturing) return
      dropCapture()
      reconcile()
    },
    status: () => wakeStatusOf(inputs()),
    dispose() {
      if (disposed) return
      stopListener()
      disposed = true
      if (pollTimer) clearInterval(pollTimer)
      pollTimer = null
      for (const [ev, fn] of powerEvents) d.power.removeListener(ev, fn)
    }
  }
}
