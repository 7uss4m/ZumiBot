import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserLeases } from '../../src/core/browser/browserLeases'
const owner = (turnId: string, profileId = 'p') => ({ turnId, profileId, chatId: 'chat' })
const signal = () => new AbortController().signal
const tick = () => vi.advanceTimersByTimeAsync(0)
describe('browser turn leases', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  it('changes epoch only on a new ownership period, including same-turn reacquisition', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000 })
    const first = await leases.acquire(owner('a'), signal())
    first.release()
    const uninterrupted = await leases.acquire(owner('a'), signal())
    uninterrupted.release()
    expect(uninterrupted.epoch).toBe(first.epoch)
    leases.release(owner('a'))
    const released = await leases.acquire(owner('a'), signal())
    released.release()
    expect(released.epoch).toBeGreaterThan(first.epoch)
    await vi.advanceTimersByTimeAsync(120000)
    const expired = await leases.acquire(owner('a'), signal())
    expired.release()
    expect(expired.epoch).toBeGreaterThan(released.epoch)
    leases.close()
  })
  it('keeps multi-command turns exclusive until release', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000 })
    const first = await leases.acquire(owner('a'), signal())
    first.release()
    let acquired = false
    const second = leases.acquire(owner('b'), signal()).then((done) => {
      acquired = true
      return done
    })
    const again = await leases.acquire(owner('a'), signal())
    again.release()
    expect(acquired).toBe(false)
    leases.release(owner('a'))
    ;(await second).release()
  })
  it('expires inactivity but never releases an active command', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 300000 })
    const done = await leases.acquire(owner('a'), signal())
    let acquired = false
    const next = leases.acquire(owner('b'), signal()).then((release) => {
      acquired = true
      return release
    })
    await vi.advanceTimersByTimeAsync(120000)
    expect(acquired).toBe(false)
    done.release()
    await vi.advanceTimersByTimeAsync(119999)
    expect(acquired).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    ;(await next).release()
  })
  it('pause drains the command and blocks subsequent observations until resumed', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000 })
    const done = await leases.acquire(owner('a'), signal())
    let paused = false,
      ran = false
    const pause = leases.pause('p').then(() => {
      paused = true
    })
    const next = leases.acquire(owner('a'), signal()).then((release) => {
      ran = true
      return release
    })
    await tick()
    expect(paused).toBe(false)
    done.release()
    await pause
    expect(ran).toBe(false)
    leases.resume('p')
    ;(await next).release()
  })
  it('expires and cancels queued work without later granting it', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000 })
    const done = await leases.acquire(owner('a'), signal())
    const abort = new AbortController()
    const cancelled = leases.acquire(owner('b'), abort.signal)
    const expired = leases.acquire(owner('c'), signal())
    const checkCancelled = expect(cancelled).rejects.toThrow('cancelled')
    const checkExpired = expect(expired).rejects.toThrow('timed out')
    abort.abort()
    await vi.advanceTimersByTimeAsync(120000)
    await checkCancelled
    await checkExpired
    done.release()
    leases.release(owner('a'))
    ;(await leases.acquire(owner('d'), signal())).release()
  })
  it('ending a turn rejects its waiters while another profile progresses', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000 })
    const done = await leases.acquire(owner('a'), signal())
    const waiting = leases.acquire(owner('b'), signal())
    const check = expect(waiting).rejects.toThrow('ended')
    leases.endTurn('b')
    await check
    ;(await leases.acquire(owner('c', 'q'), signal())).release()
    done.release()
    leases.endTurn('a')
    await expect(leases.acquire(owner('a'), signal())).rejects.toThrow('ended')
  })
  it('does not rearm ownership timers when an invalidated active command finishes', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000 })
    const done = await leases.acquire(owner('a'), signal())
    leases.invalidate('p')
    done.release()
    expect(vi.getTimerCount()).toBe(0)
    await expect(leases.acquire(owner('b'), signal())).rejects.toThrow('invalidated')
  })
  it('an untimed waiter outlasts a pause that a plain waiter times out in, then is granted on resume', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 1000 })
    await leases.pause('p')
    let granted = false
    const untimed = leases.acquire(owner('a'), signal(), { untimedWhilePaused: true }).then((lease) => {
      granted = true
      return lease
    })
    const plain = expect(leases.acquire(owner('a'), signal())).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(10000)
    await plain
    expect(granted).toBe(false)
    leases.resume('p')
    ;(await untimed).release()
    leases.close()
  })
  it("a pause stops an untimed waiter's queue limit and resume starts it again", async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 1000 })
    const holder = await leases.acquire(owner('a'), signal())
    let failed = false
    const untimed = leases.acquire(owner('b'), signal(), { untimedWhilePaused: true }).catch((error: Error) => {
      failed = true
      throw error
    })
    await vi.advanceTimersByTimeAsync(900)
    const pause = leases.pause('p')
    holder.release()
    await pause
    await vi.advanceTimersByTimeAsync(5000)
    expect(failed).toBe(false)
    // Owner a keeps the lease between commands, so b still waits, now with a fresh limit.
    leases.resume('p')
    await vi.advanceTimersByTimeAsync(999)
    expect(failed).toBe(false)
    const check = expect(untimed).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(1)
    await check
    leases.close()
  })
  it('reports the end of every ownership period, and only that', async () => {
    const released: string[] = []
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 120000, onRelease: (id) => released.push(id) })
    ;(await leases.acquire(owner('a'), signal())).release()
    // Between commands the turn still owns the browser.
    expect(released).toEqual([])
    leases.release(owner('a'))
    expect(released).toEqual(['p'])
    ;(await leases.acquire(owner('a'), signal())).release()
    await vi.advanceTimersByTimeAsync(120000)
    expect(released).toEqual(['p', 'p'])
    ;(await leases.acquire(owner('b'), signal())).release()
    leases.endTurn('b')
    expect(released).toEqual(['p', 'p', 'p'])
    // A turn that ends mid-command lets go once the command finishes.
    const active = await leases.acquire(owner('c'), signal())
    leases.endTurn('c')
    expect(released).toHaveLength(3)
    active.release()
    expect(released).toHaveLength(4)
    // Protected while a card waits: its own idle expiry, once unprotected, ends it too.
    const held = await leases.acquire(owner('d'), signal())
    held.release()
    const unprotect = leases.protect(owner('d'))
    await vi.advanceTimersByTimeAsync(240000)
    expect(released).toHaveLength(4)
    unprotect()
    await vi.advanceTimersByTimeAsync(120000)
    expect(released).toHaveLength(5)
    ;(await leases.acquire(owner('e', 'q'), signal())).release()
    leases.invalidate('q')
    expect(released).toEqual(['p', 'p', 'p', 'p', 'p', 'q'])
    // Nobody owned it any more: nothing ends twice.
    leases.invalidate('q')
    leases.release(owner('e', 'q'))
    expect(released).toHaveLength(6)
    leases.close()
  })
})

describe('browser handover reservation', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const chat = (turnId: string, chatId: string, profileId = 'p') => ({ turnId, profileId, chatId })
  it('holds the lease for the handed-over chat ahead of an earlier waiter, then ends the reservation', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000 })
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 120000)
    leases.endTurn('v:1')
    expect(leases.hasDemand('p')).toBe(true)
    let other = false
    const behind = leases.acquire(chat('o:1', 'other'), signal()).then((l) => ((other = true), l))
    await tick()
    expect(other).toBe(false)
    leases.handOver('v', 'rescue')
    await tick()
    expect(other).toBe(false)
    const first = await leases.acquire(chat('r:1', 'rescue'), signal())
    expect(other).toBe(false)
    first.release()
    // The reservation is spent: the next demand follows the ordinary rules once the rescue turn is done.
    leases.endTurn('r:1')
    ;(await behind).release()
    expect(other).toBe(true)
    leases.close()
  })
  it('starts a new ownership epoch for the handed-over chat so references are dropped', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000 })
    const before = await leases.acquire(chat('v:1', 'run'), signal())
    before.release()
    leases.reserve('p', 'v', 120000)
    leases.endTurn('v:1')
    leases.handOver('v', 'rescue')
    const after = await leases.acquire(chat('r:1', 'rescue'), signal())
    expect(after.epoch).toBeGreaterThan(before.epoch)
    after.release()
    leases.close()
  })
  it('keeps every other chat waiting while a reservation has no hand-over yet, and ends it at its time', async () => {
    const idle: string[] = []
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000, onIdle: (id) => idle.push(id) })
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 120000)
    leases.endTurn('v:1')
    expect(leases.reserved('p')).toBe(true)
    let other = false
    const behind = leases.acquire(chat('o:1', 'other'), signal()).then((l) => ((other = true), l))
    await vi.advanceTimersByTimeAsync(119999)
    expect(other).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(leases.reserved('p')).toBe(false)
    ;(await behind).release()
    expect(other).toBe(true)
    // With nothing left, an expired reservation lets the idle rules take over.
    leases.endTurn('o:1')
    expect(idle).toContain('p')
    leases.close()
  })
  it('reports idle when a reservation expires with nobody waiting', async () => {
    const idle: string[] = []
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000, onIdle: (id) => idle.push(id) })
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 1000)
    leases.endTurn('v:1')
    const seen = idle.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(leases.hasDemand('p')).toBe(false)
    expect(idle.length).toBeGreaterThan(seen)
    leases.close()
  })
  it('dropReservation ends it at once and lets waiters through', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000 })
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 120000)
    leases.endTurn('v:1')
    const behind = leases.acquire(chat('o:1', 'other'), signal())
    await tick()
    leases.dropReservation('v')
    ;(await behind).release()
    expect(leases.hasDemand('p')).toBe(true)
    leases.dropReservation('missing')
    leases.close()
  })
  it('ignores a hand-over for a key that was never reserved or already ended', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000 })
    leases.handOver('nope', 'rescue')
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 1000)
    leases.endTurn('v:1')
    await vi.advanceTimersByTimeAsync(1000)
    leases.handOver('v', 'rescue')
    let other = false
    const behind = leases.acquire(chat('o:1', 'other'), signal()).then((l) => ((other = true), l))
    await tick()
    expect(other).toBe(true)
    ;(await behind).release()
    leases.close()
  })
  it('a reservation handed to a chat that never asks expires and grants the chat that waits (no deadlock)', async () => {
    const idle: string[] = []
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000, onIdle: (id) => idle.push(id) })
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 120000)
    leases.endTurn('v:1')
    leases.handOver('v', 'rescue-never-asks')
    let other = false
    const behind = leases.acquire(chat('o:1', 'other'), signal()).then((l) => ((other = true), l))
    await vi.advanceTimersByTimeAsync(119999)
    expect(other).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    ;(await behind).release()
    expect(other).toBe(true)
    leases.close()
  })
  it('hands over to a chat that also keeps a later reservation of another key', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000 })
    ;(await leases.acquire(chat('a:1', 'run-a'), signal())).release()
    leases.reserve('p', 'a', 120000)
    leases.endTurn('a:1')
    // A second Browser step takes the first one's reservation and then reserves under its own key.
    leases.handOver('a', 'run-b')
    const b = await leases.acquire(chat('b:1', 'run-b'), signal())
    b.release()
    leases.reserve('p', 'b', 120000)
    leases.endTurn('b:1')
    let other = false
    const behind = leases.acquire(chat('o:1', 'other'), signal()).then((l) => ((other = true), l))
    await tick()
    expect(other).toBe(false)
    leases.handOver('b', 'rescue')
    ;(await leases.acquire(chat('r:1', 'rescue'), signal())).release()
    leases.endTurn('r:1')
    ;(await behind).release()
    leases.close()
  })
  it('an invalidated profile loses its reservation', async () => {
    const leases = new BrowserLeases({ leaseIdleMs: 120000, queueMs: 600000 })
    ;(await leases.acquire(chat('v:1', 'run'), signal())).release()
    leases.reserve('p', 'v', 120000)
    leases.invalidate('p')
    expect(leases.reserved('p')).toBe(false)
    leases.close()
  })
})
