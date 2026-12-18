import type { IslandBridge, IslandLayout, IslandWakeEvent } from '@zumibot/shared/island'
import type { IslandTarget } from './island'
import { popupAfterTalk, sameTarget } from './islandView'
import {
  WAKE_TIMEOUT_MS,
  wakeBufferPush,
  wakeBufferStart,
  wakeBufferTalkStarted,
  wakeReplay,
  wakeTimedOut,
  type WakeBuffer
} from './wakeBuffer'

export interface IslandFolder {
  agent: string
  cwd: string
}

/** Where the popup stood when a wake talk began, so ending the talk without opening a chat can put it back. */
export interface WakeBefore {
  agent: string
  target: IslandTarget
}

export interface IslandState {
  // The island page (islandBridge set; the shell's island window): the agents the user picked, the agent whose popup is open
  // (null = closed), where each popup last stood, the shell's rects for the strip and popup, and where a new chat would run.
  picks: string[] | null
  agent: string | null
  // The agent a voice request just went to: its chat shows in the island popup though it isn't on the strip.
  voiceAgent: string | null
  last: Record<string, IslandTarget>
  layout: IslandLayout | null
  // A voice conversation the desk shortcut started in the island popup; the shell asked for it and waits for voiceEnded.
  voice: boolean
  // The shell's wake word started that talk ("Hey Zumi"): its first utterance is a clip the shell recorded.
  wake: boolean
  folder: IslandFolder | null
}

export const initialIslandState: IslandState = {
  picks: null,
  agent: null,
  voiceAgent: null,
  last: {},
  layout: null,
  voice: false,
  wake: false,
  folder: null
}

export function applyIslandLayout(state: IslandState, layout: IslandLayout): IslandState {
  return state.layout === layout ? state : { ...state, layout }
}

export function applyIslandPicks(state: IslandState, picks: string[]): IslandState {
  return state.picks === picks ? state : { ...state, picks }
}

export function applyIslandAgent(state: IslandState, agent: string | null): IslandState {
  return state.agent === agent ? state : { ...state, agent }
}

// Where this popup stands, kept for the icon's next click (a fork's new chat too).
export function applyIslandLast(state: IslandState, agent: string, target: IslandTarget): IslandState {
  return sameTarget(state.last[agent], target) ? state : { ...state, last: { ...state.last, [agent]: target } }
}

export function applyIslandFolder(state: IslandState, folder: IslandFolder | null): IslandState {
  if (state.folder === folder) return state
  if (state.folder && folder && state.folder.agent === folder.agent && state.folder.cwd === folder.cwd) return state
  return { ...state, folder }
}

export function applyCloseIsland(state: IslandState): IslandState {
  if (state.agent === null && state.voiceAgent === null) return state
  return { ...state, agent: null, voiceAgent: null }
}

/** The desk shortcut: on opens the voice popup in place of an agent's, off stops the talk. Always ends any wake talk. */
export function applyVoiceShortcut(state: IslandState, on: boolean): IslandState {
  const agent = on ? null : state.agent
  const voiceAgent = on ? null : state.voiceAgent
  if (!state.wake && state.voice === on && state.agent === agent && state.voiceAgent === voiceAgent) return state
  return { ...state, wake: false, voice: on, agent, voiceAgent }
}

/** A wake word capture started: opens the voice popup in wake mode and closes any agent popup. Ignored while a talk runs. */
export function applyWakeStart(state: IslandState): IslandState {
  if (state.voice) return state
  return { ...state, wake: true, voice: true, agent: null, voiceAgent: null }
}

/** Ends the island voice talk, restoring the agent popup that stood before a wake talk if any. */
export function applyEndVoice(state: IslandState, restoreAgent: string | null): IslandState {
  const agent = restoreAgent ?? state.agent
  if (!state.voice && !state.wake && state.agent === agent) return state
  return { ...state, voice: false, wake: false, agent }
}

/** Opens the voice request's chat in this popup: ends the voice talk and sets both agent and voiceAgent. */
export function applyOpenVoiceChat(state: IslandState, agent: string): IslandState {
  if (!state.voice && !state.wake && state.agent === agent && state.voiceAgent === agent) return state
  return { ...state, voice: false, wake: false, agent, voiceAgent: agent }
}

/** An icon click: closes any running voice talk, clears voiceAgent, and toggles the clicked agent's popup. */
export function applyClickIcon(state: IslandState, name: string, openAgent: string | null): IslandState {
  const agent = openAgent === name ? null : name
  if (!state.voice && !state.wake && state.voiceAgent === null && state.agent === agent) return state
  return { ...state, voice: false, wake: false, voiceAgent: null, agent }
}

export type WakeRestore = (target: IslandTarget, commit: () => void) => void

export interface IslandStoreDeps<TTimer = ReturnType<typeof setTimeout>> {
  bridge: IslandBridge | null
  /** Reads the popup open when a wake talk starts, so ending without opening a chat can put it back. */
  getWakeBefore?(): WakeBefore | null
  /**
   * Restores the popup's chat/empty view when a wake talk ends without opening a chat (from timeout, cancel with no
   * listener, or endVoice). Receives `commit` (writes the store) so the host can batch store + view updates in one render.
   */
  onWakeRestore?: WakeRestore
  setTimeout?(fn: () => void, ms: number): TTimer
  clearTimeout?(id: TTimer): void
  now?(): number
}

export interface IslandStore {
  getState(): IslandState
  subscribe(listener: () => void): () => void
  setAgent(agent: string | null): void
  recordLast(agent: string, target: IslandTarget): void
  setFolder(folder: IslandFolder | null): void
  close(): void
  /**
   * Unmounting the voice view ends the talk and frees the mic; the shell is told it is over from here, whoever ended it.
   * Returns the restored target when a wake talk put its previous popup back, or null.
   */
  endVoice(restore?: WakeRestore): IslandTarget | null
  /**
   * Icon click: cancels any wake restore, ends a running voice talk, clears voiceAgent, and toggles the clicked agent's
   * popup (`openAgent` defaults to `state.agent`). Returns true when the popup opened for `name`, false when it closed.
   */
  clickIcon(name: string, openAgent?: string | null): boolean
  /**
   * The voice request's chat opened: clears any wake restore, ends the voice talk, and (when `agent` is non-null) opens
   * that agent's popup in place of the voice view.
   */
  openVoiceChat(agent: string | null): void
  markWakeStarted(): void
  subscribeWake(cb: (e: IslandWakeEvent) => void): () => void
}

const noop = (): void => {}

export function createIslandStore<TTimer = ReturnType<typeof setTimeout>>(deps: IslandStoreDeps<TTimer>): IslandStore {
  const bridge = deps.bridge
  if (bridge === null) {
    return {
      getState: () => initialIslandState,
      subscribe: () => noop,
      setAgent: noop,
      recordLast: noop,
      setFolder: noop,
      close: noop,
      endVoice: () => null,
      clickIcon: () => false,
      openVoiceChat: noop,
      markWakeStarted: noop,
      subscribeWake: () => noop
    }
  }

  let state: IslandState = initialIslandState
  const listeners = new Set<() => void>()
  let stop: (() => void) | null = null

  const setTimer: (fn: () => void, ms: number) => TTimer =
    deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as TTimer)
  const clearTimer: (id: TTimer) => void =
    deps.clearTimeout ?? ((id) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
  const now: () => number = deps.now ?? (() => Date.now())

  // Who listens to the shell's wake events: the voice view while it runs. `wakeRun` is the running wake talk and where the popup
  // stood when it began (null `before` when no popup showed a chat or a new-chat state), so it can be put back.
  const wakeListeners = new Set<(e: IslandWakeEvent) => void>()
  let wakeRun: { before: WakeBefore | null } | null = null
  // What the shell said since the start, for a view that mounts after it (a clip can come right behind the start), and the
  // timer that ends a wake talk the shell never finished (it caps a capture at 60 s).
  let wakeBuffer: WakeBuffer | null = null
  let wakeTimer: TTimer | null = null

  const clearWakeTimer = (): void => {
    if (wakeTimer !== null) clearTimer(wakeTimer)
    wakeTimer = null
  }

  const set = (next: IslandState): void => {
    if (next === state) return
    state = next
    for (const l of [...listeners]) l()
  }

  const getState = (): IslandState => state

  const setAgent = (agent: string | null): void => set(applyIslandAgent(state, agent))

  const recordLast = (agent: string, target: IslandTarget): void => set(applyIslandLast(state, agent, target))

  const setFolder = (folder: IslandFolder | null): void => set(applyIslandFolder(state, folder))

  const close = (): void => set(applyCloseIsland(state))

  // Unmounting the voice view ends the talk and frees the mic; the shell is told it is over from here, whoever ended it.
  const endVoice = (restore: WakeRestore | undefined = deps.onWakeRestore): IslandTarget | null => {
    // A wake talk that opened no chat gives the popup back as it was (the opened chat clears `wakeRun` first).
    const run = wakeRun
    wakeRun = null
    wakeBuffer = null
    clearWakeTimer()
    const back = run?.before ? popupAfterTalk(run.before.target, false) : null
    const restoreAgent = run?.before && back ? run.before.agent : null
    let committed = false
    const commit = (): void => {
      if (committed) return
      committed = true
      set(applyEndVoice(state, restoreAgent))
    }
    if (run?.before && back && restore) restore(back, commit)
    if (!committed) commit()
    bridge.voiceEnded?.()
    return back
  }

  // The wake word, as the shell reports it. A start while a talk runs is ignored (the machine's own rule for `start`).
  const onWakeEvent = (e: IslandWakeEvent): void => {
    if (e.phase === 'start') {
      if (state.voice) return
      wakeRun = { before: deps.getWakeBefore?.() ?? null }
      const startedAt = now()
      wakeBuffer = wakeBufferStart(startedAt)
      clearWakeTimer()
      wakeTimer = setTimer(() => {
        wakeTimer = null
        const b = wakeBuffer
        if (wakeRun && wakeTimedOut(startedAt, now(), b?.terminal != null, b?.talkStarted === true)) endVoice()
      }, WAKE_TIMEOUT_MS)
      set(applyWakeStart(state))
      return
    }
    if (wakeRun === null) return
    if (wakeBuffer) wakeBuffer = wakeBufferPush(wakeBuffer, e)
    for (const cb of [...wakeListeners]) cb(e)
    // No view is listening yet (it mounts after the start): a cancel still ends the talk.
    if (e.phase === 'cancel' && wakeListeners.size === 0 && wakeRun !== null) endVoice()
  }

  // An icon: its popup closes when it is the open one, else opens at the chat or new-chat state chatToOpen picks.
  const clickIcon = (name: string, openAgent: string | null = state.agent): boolean => {
    wakeRun = null // the user chose another popup: the one before the talk is not put back
    const wasVoice = state.voice
    if (wasVoice) {
      wakeBuffer = null
      clearWakeTimer()
    }
    set(applyClickIcon(state, name, openAgent))
    if (wasVoice) bridge.voiceEnded?.()
    return openAgent !== name
  }

  // The request's chat opens in this popup; the shell keeps the window while the popup is up (no agent
  // needs to be on the strip), and drops it when the popup closes.
  const openVoiceChat = (agent: string | null): void => {
    const run = wakeRun
    wakeRun = null // a chat opened: nothing to put back
    wakeBuffer = null
    clearWakeTimer()
    const back = run?.before ? popupAfterTalk(run.before.target, true) : null
    if (agent === null) set(applyEndVoice(state, run?.before && back ? run.before.agent : null))
    else set(applyOpenVoiceChat(state, agent))
    bridge.voiceEnded?.()
  }

  const markWakeStarted = (): void => {
    if (wakeBuffer) wakeBuffer = wakeBufferTalkStarted(wakeBuffer)
  }

  const subscribeWake = (cb: (e: IslandWakeEvent) => void): (() => void) => {
    wakeListeners.add(cb)
    if (wakeBuffer) for (const e of wakeReplay(wakeBuffer)) cb(e)
    return () => {
      wakeListeners.delete(cb)
    }
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    if (stop === null) {
      // The layout and picks are listened to before agents() is asked and before ready() is sent, so the shell's first layout is not missed.
      let active = true
      let pushed = false
      const offs: (() => void)[] = [
        bridge.onLayout((layout) => set(applyIslandLayout(state, layout))),
        bridge.onAgents((picks) => {
          pushed = true
          set(applyIslandPicks(state, picks))
        })
      ]
      // The shortcut: on opens the voice popup in place of an agent's (the window has one popup), off stops the talk by closing
      // it (the hook releases the mic) and says so, which is what lets the shell drop a voice-only island.
      const offVoice = bridge.onVoice?.((on) => {
        // The shortcut wins over a wake talk: it ends it, and its own talk starts in a fresh view (the key below).
        wakeRun = null
        wakeBuffer = null
        clearWakeTimer()
        set(applyVoiceShortcut(state, on))
        if (!on) bridge.voiceEnded?.()
      })
      if (offVoice) offs.push(offVoice)
      // Subscribed here, before ready() is sent: the shell delivers a wake only to a page that asked before it was ready.
      const offWake = bridge.onWake?.(onWakeEvent)
      if (offWake) offs.push(offWake)
      bridge.agents().then(
        (picks) => {
          if (active && !pushed) set(applyIslandPicks(state, picks))
        },
        () => {
          if (active && !pushed) set(applyIslandPicks(state, []))
        }
      )
      stop = () => {
        active = false
        clearWakeTimer()
        for (const off of offs) off()
      }
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        stop?.()
        stop = null
      }
    }
  }

  return {
    getState,
    subscribe,
    setAgent,
    recordLast,
    setFolder,
    close,
    endVoice,
    clickIcon,
    openVoiceChat,
    markWakeStarted,
    subscribeWake
  }
}
