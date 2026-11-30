import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserPoint } from '../src/state/browserView'
import { createHoverThrottle, pickRect, withTimeout } from '../src/state/browserPick'

const surface = { left: 0, top: 0, width: 640, height: 600 }
describe('pickRect', () => {
  it('maps a box onto a letterboxed surface', () => {
    // 1280x800 in 640x600: scale 0.5, the picture is 640x400 with 100px bars above and below.
    expect(pickRect({ x: 100, y: 100, width: 200, height: 50 }, surface, 1280, 800)).toEqual({ left: 50, top: 150, width: 100, height: 25 })
    expect(pickRect({ x: 0, y: 0, width: 1280, height: 800 }, surface, 1280, 800)).toEqual({ left: 0, top: 100, width: 640, height: 400 })
  })
  it('adds the surface origin and is the inverse of browserPoint', () => {
    const s = { left: 30, top: 20, width: 640, height: 600 }
    const r = pickRect({ x: 100, y: 100, width: 200, height: 50 }, s, 1280, 800)!
    expect(browserPoint(r.left, r.top, s, 1280, 800)).toEqual({ x: 100, y: 100 })
  })
  it('is null for a box off the page', () => {
    expect(pickRect({ x: 1300, y: 10, width: 50, height: 50 }, surface, 1280, 800)).toBeNull()
    expect(pickRect({ x: -80, y: 10, width: 50, height: 50 }, surface, 1280, 800)).toBeNull()
    expect(pickRect({ x: 10, y: 10, width: 0, height: 50 }, surface, 1280, 800)).toBeNull()
    expect(pickRect({ x: 10, y: 10, width: 5, height: 5 }, { ...surface, width: 0 }, 1280, 800)).toBeNull()
  })
  it('clips a box that sticks out of the page', () => {
    expect(pickRect({ x: -100, y: 700, width: 300, height: 300 }, surface, 1280, 800)).toEqual({
      left: 0,
      top: 450,
      width: 100,
      height: 50
    })
  })
})

describe('hover throttle', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  it('two moves within 66 ms send once with the latest point', async () => {
    const send = vi.fn(async () => {})
    const t = createHoverThrottle(send)
    t.move(1, 1)
    t.move(2, 2)
    await vi.advanceTimersByTimeAsync(66)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(2, 2)
  })
  it('sends at most one per interval', async () => {
    const send = vi.fn(async () => {})
    const t = createHoverThrottle(send)
    t.move(1, 1)
    await vi.advanceTimersByTimeAsync(0)
    t.move(2, 2)
    await vi.advanceTimersByTimeAsync(60)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(2, 2)
  })
  it('no second call while one is in flight', async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>((r) => (finish = r)))
    const t = createHoverThrottle(send)
    t.move(1, 1)
    await vi.advanceTimersByTimeAsync(0)
    t.move(2, 2)
    await vi.advanceTimersByTimeAsync(500)
    expect(send).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(70)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(2, 2)
  })
  it('still sends after a call that fails', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined)
    const t = createHoverThrottle(send)
    t.move(1, 1)
    await vi.advanceTimersByTimeAsync(0)
    t.move(2, 2)
    await vi.advanceTimersByTimeAsync(70)
    expect(send).toHaveBeenCalledTimes(2)
  })
  it('cancel drops the pending point', async () => {
    const send = vi.fn(async () => {})
    const t = createHoverThrottle(send)
    t.move(1, 1)
    t.cancel()
    await vi.advanceTimersByTimeAsync(500)
    expect(send).not.toHaveBeenCalled()
  })
  it('cancel while a call is in flight sends nothing more', async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>((r) => (finish = r)))
    const t = createHoverThrottle(send)
    t.move(1, 1)
    await vi.advanceTimersByTimeAsync(0)
    t.move(2, 2)
    t.cancel()
    finish()
    await vi.advanceTimersByTimeAsync(500)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('withTimeout', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  it('settles with the promise when it answers in time', async () => {
    await expect(withTimeout(Promise.resolve(7), 100, 'late')).resolves.toBe(7)
  })
  it('rejects when the reply never comes, so a dropped request cannot hang the panel', async () => {
    const p = withTimeout(new Promise(() => {}), 100, 'late')
    const seen = expect(p).rejects.toThrow('late')
    await vi.advanceTimersByTimeAsync(100)
    await seen
  })
})
