import { describe, expect, it, vi } from 'vitest'
import type { Routine, RoutineRun, RoutinesSnapshot } from '@zumibot/shared/routines'
import {
  applyRoutineDuplicated,
  applyRoutinesLoaded,
  applyRoutinesPush,
  applyRoutineSaved,
  createRoutinesStore,
  initialRoutinesState,
  noRoutines,
  type RoutinesStoreDeps
} from '../src/state/routinesStore'

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'r1',
  name: 'Daily AI digest',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  target: { kind: 'new-chat', agent: 'Scout', cwd: '/x' },
  prompt: 'go',
  nextRunAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...over
})

const run = (over: Partial<RoutineRun> = {}): RoutineRun => ({
  id: 'u1',
  routineId: 'r1',
  via: 'manual',
  status: 'done',
  late: false,
  chatId: null,
  messageId: null,
  startedAt: 1,
  ...over
})

const snap = (routines: Routine[], runs: Record<string, RoutineRun[]> = {}): RoutinesSnapshot => ({ routines, runs })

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

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function fakeDeps() {
  const pending: Deferred<RoutinesSnapshot>[] = []
  let pushCb: ((s: RoutinesSnapshot) => void) | null = null
  const onChangedOff = vi.fn(() => {
    pushCb = null
  })
  const list = vi.fn(() => {
    const d = deferred<RoutinesSnapshot>()
    pending.push(d)
    return d.promise
  })
  const onChanged = vi.fn((cb: (s: RoutinesSnapshot) => void) => {
    pushCb = cb
    return onChangedOff
  })
  const deps: RoutinesStoreDeps = { list, onChanged }
  return {
    deps,
    list,
    onChanged,
    onChangedOff,
    pending,
    push(s: RoutinesSnapshot) {
      if (!pushCb) throw new Error('onChanged not subscribed')
      pushCb(s)
    }
  }
}

describe('routinesStore pure transitions', () => {
  it('applyRoutinesLoaded replaces snapshot and marks loaded', () => {
    const s = snap([routine()])
    expect(applyRoutinesLoaded(s)).toEqual({ routines: s, routinesLoaded: true })
  })

  it('applyRoutinesPush replaces snapshot and marks the list loaded (a push is the whole list)', () => {
    const s = snap([routine()])
    expect(applyRoutinesPush(initialRoutinesState, s)).toEqual({ routines: s, routinesLoaded: true })
  })

  it('applyRoutineSaved upserts new and existing routines without mutating prior state', () => {
    const r1 = routine({ id: 'r1', name: 'First' })
    const r2 = routine({ id: 'r2', name: 'Second' })
    const runs = { r1: [run()] }
    const base = applyRoutinesLoaded(snap([r1], runs))

    const added = applyRoutineSaved(base, r2)
    expect(added.routines.routines).toEqual([r1, r2])
    expect(added.routines.runs).toBe(runs)
    expect(base.routines.routines).toEqual([r1])

    const updated = routine({ id: 'r1', name: 'Renamed' })
    const replaced = applyRoutineSaved(added, updated)
    expect(replaced.routines.routines).toEqual([updated, r2])
    expect(replaced.routines.runs).toBe(runs)
    expect(added.routines.routines).toEqual([r1, r2])
  })

  it('applyRoutineDuplicated appends only if absent', () => {
    const r1 = routine({ id: 'r1' })
    const copy = routine({ id: 'r2', name: 'Copy' })
    const base = applyRoutinesLoaded(snap([r1]))

    const appended = applyRoutineDuplicated(base, copy)
    expect(appended.routines.routines).toEqual([r1, copy])
    expect(applyRoutineDuplicated(appended, routine({ id: 'r2', name: 'Different' }))).toBe(appended)
  })
})

describe('createRoutinesStore', () => {
  it('starts with noRoutines and routinesLoaded false, with stable getState identity', () => {
    const { deps } = fakeDeps()
    const store = createRoutinesStore(deps)
    const first = store.getState()
    expect(first).toEqual({ routines: noRoutines, routinesLoaded: false })
    expect(store.getState()).toBe(first)
  })

  it('resync loads snapshot, marks routinesLoaded, notifies subscribers, and reloads on reconnect', async () => {
    const { deps, pending } = fakeDeps()
    const store = createRoutinesStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const before = store.getState()
    store.resync()
    expect(store.getState()).toBe(before)

    const firstSnap = snap([routine({ id: 'r1' })])
    pending[0].resolve(firstSnap)
    await flush()

    expect(store.getState()).toEqual({ routines: firstSnap, routinesLoaded: true })
    expect(store.getState()).not.toBe(before)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Reconnect calls resync again and replaces with the fresh snapshot.
    const secondSnap = snap([routine({ id: 'r1' }), routine({ id: 'r2' })])
    store.resync()
    pending[1].resolve(secondSnap)
    await flush()

    expect(store.getState()).toEqual({ routines: secondSnap, routinesLoaded: true })
    expect(onChange).toHaveBeenCalledTimes(2)
    unsub()
  })

  it('resync forwards errors to the injected handler without changing state', async () => {
    const { deps, pending } = fakeDeps()
    const store = createRoutinesStore(deps)
    const onChange = vi.fn()
    const onError = vi.fn()
    const unsub = store.subscribe(onChange)

    const before = store.getState()
    store.resync(onError)
    const err = new Error('boom')
    pending[0].reject(err)
    await flush()

    expect(onError).toHaveBeenCalledWith(err)
    expect(store.getState()).toBe(before)
    expect(onChange).not.toHaveBeenCalled()
    unsub()
  })

  it('push replaces the snapshot, marks it loaded and notifies subscribers', () => {
    const { deps, push } = fakeDeps()
    const store = createRoutinesStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const pushed = snap([routine({ id: 'r1' })], { r1: [run({ status: 'waiting' })] })
    push(pushed)

    expect(store.getState()).toEqual({ routines: pushed, routinesLoaded: true })
    expect(onChange).toHaveBeenCalledTimes(1)

    const stable = store.getState()
    expect(store.getState()).toBe(stable)
    unsub()
  })

  it('subscribes to onChanged while there are listeners and unsubscribes when the last leaves', () => {
    const { deps, onChanged, onChangedOff } = fakeDeps()
    const store = createRoutinesStore(deps)
    expect(onChanged).not.toHaveBeenCalled()

    const a = vi.fn()
    const b = vi.fn()
    const offA = store.subscribe(a)
    const offB = store.subscribe(b)
    expect(onChanged).toHaveBeenCalledTimes(1)

    offA()
    expect(onChangedOff).not.toHaveBeenCalled()

    offB()
    expect(onChangedOff).toHaveBeenCalledTimes(1)

    // Re-subscribing attaches again.
    const offC = store.subscribe(vi.fn())
    expect(onChanged).toHaveBeenCalledTimes(2)
    offC()
    expect(onChangedOff).toHaveBeenCalledTimes(2)
  })

  it('saved upserts new and existing routines and notifies subscribers', () => {
    const { deps } = fakeDeps()
    const store = createRoutinesStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const r1 = routine({ id: 'r1', name: 'Original' })
    store.saved(r1)
    expect(store.getState().routines.routines).toEqual([r1])
    expect(onChange).toHaveBeenCalledTimes(1)

    const r1Edited = routine({ id: 'r1', name: 'Edited' })
    store.saved(r1Edited)
    expect(store.getState().routines.routines).toEqual([r1Edited])
    expect(onChange).toHaveBeenCalledTimes(2)

    const r2 = routine({ id: 'r2', name: 'Second' })
    store.saved(r2)
    expect(store.getState().routines.routines).toEqual([r1Edited, r2])
    expect(onChange).toHaveBeenCalledTimes(3)
    unsub()
  })

  it('duplicated appends only if absent and keeps state identity when already present', () => {
    const { deps } = fakeDeps()
    const store = createRoutinesStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const copy = routine({ id: 'r-copy', name: 'Copy' })
    store.duplicated(copy)
    const afterAdd = store.getState()
    expect(afterAdd.routines.routines).toEqual([copy])
    expect(onChange).toHaveBeenCalledTimes(1)

    // Already present (e.g. push beat the RPC answer): no state replacement, no notification.
    store.duplicated(routine({ id: 'r-copy', name: 'Copy again' }))
    expect(store.getState()).toBe(afterAdd)
    expect(onChange).toHaveBeenCalledTimes(1)
    unsub()
  })

  it('resync settling after a newer push overwrites it (pins today ungated behaviour)', async () => {
    const { deps, pending, push } = fakeDeps()
    const store = createRoutinesStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.resync()
    const newerPush = snap([routine({ id: 'r-new', name: 'Newer from push' })])
    push(newerPush)
    expect(store.getState()).toEqual({ routines: newerPush, routinesLoaded: true })

    const olderList = snap([routine({ id: 'r-old', name: 'Older from list' })])
    pending[0].resolve(olderList)
    await flush()

    expect(store.getState()).toEqual({ routines: olderList, routinesLoaded: true })
    expect(onChange).toHaveBeenCalledTimes(2)
    unsub()
  })
})
