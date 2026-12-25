import { useSyncExternalStore } from 'react'
import { capSpeech, speechText } from '@zumibot/shared/speech'
import { fetchSpeech } from './net/speech'
import { SpeechCache, speechCacheKey, stepPlayer, type PlayerEvent, type PlayerState } from './state/speech'
import { useVoiceStatus } from './useDictation'

// ---- one player per page: the decisions are in state/speech.ts, this file only does the I/O ----

let state: PlayerState = { phase: 'idle' }
let runs = 0
let audio: HTMLAudioElement | null = null
let pending: AbortController | null = null
const cache = new SpeechCache()
const listeners = new Set<() => void>()

/** What each press asks for: the reply's text and the settings that key the cache. */
const requests = new Map<number, { text: string; key: string; chatId?: string }>()

function dispatch(e: PlayerEvent): void {
  const out = stepPlayer(state, e, runs + 1)
  if (out.state !== state && out.state.phase === 'loading' && 'run' in out.state) runs = out.state.run
  state = out.state
  for (const fx of out.effects) {
    if (fx.type === 'cancel') cancel()
    else void start(fx.run)
  }
  for (const cb of [...listeners]) cb()
}

function cancel(): void {
  pending?.abort()
  pending = null
  if (audio) {
    // Detached first: clearing the source can fire error, which must not land on the next play's handlers.
    audio.onended = null
    audio.onerror = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
}

async function start(run: number): Promise<void> {
  const req = requests.get(run)
  requests.delete(run)
  if (!req) return
  let url = cache.get(req.key)
  if (url === undefined) {
    const ac = new AbortController()
    pending = ac
    const r = await fetchSpeech((...a) => fetch(...a), req.text, ac.signal, undefined, req.chatId)
    if (pending === ac) pending = null
    if (!r.ok) return dispatch({ type: 'failed', run, error: r.error })
    url = URL.createObjectURL(r.audio)
    for (const old of cache.put(req.key, url)) URL.revokeObjectURL(old)
    // Stopped while it loaded: keep the audio for next time, play nothing.
    if (!('run' in state) || state.run !== run) return
  }
  audio ??= new Audio()
  const a = audio
  a.onended = () => dispatch({ type: 'ended', run })
  a.onerror = () => dispatch({ type: 'failed', run, error: 'playback' })
  a.src = url
  try {
    await a.play()
    dispatch({ type: 'loaded', run })
  } catch (e) {
    // play() rejects with AbortError when a newer press paused it first.
    dispatch({ type: 'failed', run, error: e instanceof Error && e.name === 'AbortError' ? 'aborted' : 'playback' })
  }
}

/**
 * Reads `markdown` aloud as `id`, or stops it when `id` is already loading or playing. The settings key the cache, so a
 * new voice fetches again and the same one plays from memory.
 */
export function pressSpeak(id: string, markdown: string, s: Parameters<typeof speechCacheKey>[2], chatId?: string): void {
  const { text } = capSpeech(speechText(markdown))
  if (text === '') return
  const run = runs + 1
  requests.set(run, { text, chatId, key: speechCacheKey(id, text, s) })
  dispatch({ type: 'press', id })
  // A press that stopped this reply started nothing.
  if (!('run' in state) || state.run !== run) requests.delete(run)
}

export function stopSpeaking(): void {
  dispatch({ type: 'stop' })
}

/** Stops `id` if it is the one loading or playing: its button is gone (another chat opened), so nothing could stop it. */
export function stopIfSpeaking(id: string): void {
  if ((state.phase === 'loading' || state.phase === 'playing') && state.id === id) dispatch({ type: 'stop' })
}

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb)
  return () => void listeners.delete(cb)
}

export function usePlayer(): PlayerState {
  return useSyncExternalStore(subscribe, () => state)
}

/** The reading-aloud settings when it is on, else null: the play buttons show only then. */
export function useSpeechSettings() {
  const st = useVoiceStatus()
  return st?.speechOn === true ? st.speech : null
}
