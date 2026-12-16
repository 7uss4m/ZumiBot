import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScreenBusy, ScreenLock } from '../../../src/core/desktop/screenLock'

const never = () => new AbortController().signal

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('ScreenLock', () => {
  it('lets one key hold the screen and the others wait in turn', async () => {
    const lock = new ScreenLock()
    await lock.take('a', never(), 1000)
    await lock.take('a', never(), 1000)
    const order: string[] = []
    const b = lock.take('b', never(), 60_000).then(() => order.push('b'))
    const c = lock.take('c', never(), 60_000).then(() => order.push('c'))
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual([])
    lock.free((k) => k === 'someone else')
    expect(lock.current).toBe('a')
    lock.free((k) => k === 'a')
    await b
    expect(lock.current).toBe('b')
    lock.free(() => true)
    await c
    expect(order).toEqual(['b', 'c'])
  })
  it('gives up after the wait, and on abort, without ever holding', async () => {
    const lock = new ScreenLock()
    await lock.take('a', never(), 1000)
    const late = lock.take('b', never(), 5000)
    const caught = late.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await caught).toBeInstanceOf(ScreenBusy)
    const stop = new AbortController()
    const stopped = lock.take('c', stop.signal, 5000).catch((e: Error) => e.message)
    stop.abort()
    expect(await stopped).toBe('cancelled')
    lock.free(() => true)
    expect(lock.current).toBeNull()
  })
})
