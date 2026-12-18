import type { Routine, RoutinesSnapshot } from '@zumibot/shared/routines'

export interface RoutinesState {
  routines: RoutinesSnapshot
  routinesLoaded: boolean
}

export const noRoutines: RoutinesSnapshot = { routines: [], runs: {} }

export const initialRoutinesState: RoutinesState = {
  routines: noRoutines,
  routinesLoaded: false
}

/** Applies a `routines:list` answer: replaces the snapshot and marks the list loaded. */
export function applyRoutinesLoaded(snapshot: RoutinesSnapshot): RoutinesState {
  return { routines: snapshot, routinesLoaded: true }
}

/**
 * Applies a `routines:changed` push: replaces the snapshot and marks the list loaded, since a push is the whole list. A list
 * that failed while the hub was away (hub.md, Retry) loads by the push that follows the hub's return.
 */
export function applyRoutinesPush(_state: RoutinesState, snapshot: RoutinesSnapshot): RoutinesState {
  return { routines: snapshot, routinesLoaded: true }
}

/** Show the saved routine at once; the pushed snapshot may arrive a moment later. */
export function applyRoutineSaved(state: RoutinesState, saved: Routine): RoutinesState {
  const list = state.routines.routines
  const routines = list.some((r) => r.id === saved.id) ? list.map((r) => (r.id === saved.id ? saved : r)) : [...list, saved]
  return { ...state, routines: { ...state.routines, routines } }
}

/** A copy opens on its RPC answer, which may come before the push that lists it; listed first so it never reads as missing. */
export function applyRoutineDuplicated(state: RoutinesState, copy: Routine): RoutinesState {
  if (state.routines.routines.some((r) => r.id === copy.id)) return state
  return { ...state, routines: { ...state.routines, routines: [...state.routines.routines, copy] } }
}

export interface RoutinesStoreDeps {
  list(): Promise<RoutinesSnapshot>
  onChanged(cb: (snapshot: RoutinesSnapshot) => void): () => void
}

export interface RoutinesStore {
  getState(): RoutinesState
  subscribe(listener: () => void): () => void
  /** Reloads routines from the server (ungated, matching App's resync). */
  resync(onError?: (e: unknown) => void): void
  saved(routine: Routine): void
  duplicated(copy: Routine): void
}

const noop = (): void => {}

export function createRoutinesStore(deps: RoutinesStoreDeps): RoutinesStore {
  let state: RoutinesState = initialRoutinesState
  const listeners = new Set<() => void>()
  let stop: (() => void) | null = null

  const set = (next: RoutinesState): void => {
    if (next === state) return
    state = next
    for (const l of [...listeners]) l()
  }

  const getState = (): RoutinesState => state

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    // Pushes are heard while something reads the store (App, for the page's life).
    if (stop === null) stop = deps.onChanged((snapshot) => set(applyRoutinesPush(state, snapshot)))
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        stop?.()
        stop = null
      }
    }
  }

  const resync = (onError: (e: unknown) => void = noop): void => {
    deps.list().then((snapshot) => set(applyRoutinesLoaded(snapshot)), onError)
  }

  const saved = (routine: Routine): void => set(applyRoutineSaved(state, routine))

  const duplicated = (copy: Routine): void => set(applyRoutineDuplicated(state, copy))

  return { getState, subscribe, resync, saved, duplicated }
}
