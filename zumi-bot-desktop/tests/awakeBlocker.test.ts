import { describe, expect, it } from 'vitest'
import { createAwakeKeeper } from '../src/main/awakeBlocker'

function rig() {
  const started: number[] = []
  const stopped: number[] = []
  const timers = new Map<number, () => void>()
  let next = 1
  const keeper = createAwakeKeeper({
    start: () => (started.push(next), next++),
    stop: (id) => void stopped.push(id),
    isStarted: () => true,
    setInterval: (fn) => (timers.set(next, fn), next++),
    clearInterval: (t) => void timers.delete(t as number),
    pollMs: 60_000
  })
  const deferred = () => {
    let resolve!: (n: number) => void
    let reject!: (e: Error) => void
    const p = new Promise<number>((a, b) => ((resolve = a), (reject = b)))
    return { p, resolve, reject }
  }
  const tick = () => new Promise((r) => setTimeout(r, 0))
  return { keeper, started, stopped, timers, deferred, tick }
}

describe('createAwakeKeeper', () => {
  it('holds on 1, releases on 0 and on an error', async () => {
    const r = rig()
    const answers = [1, 1, 0, 1]
    r.keeper.watch(() => Promise.resolve(answers.shift()!))
    await r.tick()
    expect(r.keeper.held()).toBe(true)
    expect(r.started).toHaveLength(1)
    ;[...r.timers.values()][0]()
    await r.tick()
    expect(r.started).toHaveLength(1) // already held: no second block
    ;[...r.timers.values()][0]()
    await r.tick()
    expect(r.keeper.held()).toBe(false)
    expect(r.stopped).toHaveLength(1)
    ;[...r.timers.values()][0]()
    await r.tick()
    expect(r.keeper.held()).toBe(true)
    r.keeper.stop()
    r.keeper.watch(() => Promise.reject(new Error('older server')))
    await r.tick()
    expect(r.keeper.held()).toBe(false)
  })

  it('ignores an answer that lands after stop', async () => {
    const r = rig()
    const d = r.deferred()
    r.keeper.watch(() => d.p)
    r.keeper.stop()
    d.resolve(1)
    await r.tick()
    expect(r.keeper.held()).toBe(false)
    expect(r.started).toHaveLength(0)
    expect(r.timers.size).toBe(0)
  })

  it('a new watch clears the old interval and ignores its late answer', async () => {
    const r = rig()
    const old = r.deferred()
    r.keeper.watch(() => old.p)
    expect(r.timers.size).toBe(1)
    r.keeper.watch(() => Promise.resolve(0))
    expect(r.timers.size).toBe(1) // the aborted launch's interval is gone
    old.resolve(1)
    await r.tick()
    expect(r.keeper.held()).toBe(false)
  })
})
