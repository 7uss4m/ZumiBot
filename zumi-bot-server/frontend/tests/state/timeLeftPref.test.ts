import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let store: Map<string, string>
let win: EventTarget
const load = () => import('../../src/state/timeLeftPref')
const storageEvent = (key: string | null) => Object.assign(new Event('storage'), { key })

beforeEach(() => {
  vi.resetModules()
  store = new Map()
  win = new EventTarget()
  vi.stubGlobal('window', win)
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k)
  })
})
afterEach(() => vi.unstubAllGlobals())

it('is on by default and remembers off', async () => {
  const p = await load()
  expect(p.loadTimeLeft()).toBe(true)
  p.saveTimeLeft(false)
  expect(p.loadTimeLeft()).toBe(false)
  p.saveTimeLeft(true)
  expect(p.loadTimeLeft()).toBe(true)
  expect(store.size).toBe(0)
})

it('tells listeners about changes here and in other tabs, until they leave', async () => {
  const p = await load()
  const cb = vi.fn()
  const off = p.onTimeLeftChange(cb)
  p.saveTimeLeft(false)
  expect(cb).toHaveBeenCalledTimes(1)
  win.dispatchEvent(storageEvent('zumibot.timeLeft'))
  win.dispatchEvent(storageEvent(null))
  expect(cb).toHaveBeenCalledTimes(3)
  win.dispatchEvent(storageEvent('other'))
  off()
  p.saveTimeLeft(true)
  win.dispatchEvent(storageEvent('zumibot.timeLeft'))
  expect(cb).toHaveBeenCalledTimes(3)
})

it('still follows the switch when storage is blocked', async () => {
  const blocked = () => {
    throw new Error('blocked')
  }
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
  const p = await load()
  expect(p.loadTimeLeft()).toBe(true)
  p.saveTimeLeft(false)
  expect(p.loadTimeLeft()).toBe(false)
})
