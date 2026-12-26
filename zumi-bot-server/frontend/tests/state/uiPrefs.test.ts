import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UiPrefs } from '@zumibot/shared/uiPrefs'

let store: Map<string, string>
let win: EventTarget
const load = () => import('../../src/state/uiPrefs')
const storageEvent = (key: string | null) => Object.assign(new Event('storage'), { key })

/** The server's side: what it holds, what it was sent, and its two events. */
function fakeServer(held: Partial<UiPrefs>) {
  let status = (_: 'connected' | 'reconnecting'): void => {}
  let changed = (_: Partial<UiPrefs>): void => {}
  const sent: Partial<UiPrefs>[] = []
  const s = {
    held,
    sent,
    get: vi.fn(async () => ({ ...s.held })),
    set: vi.fn(async (patch: Partial<UiPrefs>) => {
      sent.push(patch)
      return (s.held = { ...s.held, ...patch })
    }),
    onChanged: (cb: typeof changed) => void (changed = cb),
    onStatus: (cb: typeof status) => void (status = cb),
    connect: () => status('connected'),
    tell: (p: Partial<UiPrefs>) => changed(p)
  }
  return s
}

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

it('is on by default, and remembers off for the next load', async () => {
  const p = await load()
  expect([p.loadUiPref('snow'), p.loadUiPref('undoSend'), p.loadUiPref('timeLeft')]).toEqual([true, true, true])
  p.applyUiPrefs({ undoSend: false })
  vi.resetModules()
  const again = await load()
  expect(again.loadUiPref('undoSend')).toBe(false)
  expect(again.loadUiPref('snow')).toBe(true)
})

it('keeps snow where the sign-in pages read it', async () => {
  const p = await load()
  p.applyUiPrefs({ snow: false })
  expect(store.get('zumibot-snow')).toBe('off')
})

it('a browser that never chose takes what the server holds', async () => {
  const p = await load()
  const server = fakeServer({ snow: false, undoSend: false })
  p.followServerPrefs(server)
  server.connect()
  await vi.waitFor(() => expect(p.loadUiPref('snow')).toBe(false))
  expect(p.loadUiPref('undoSend')).toBe(false)
  expect(server.sent).toEqual([])
})

it('hands over an off chosen here before the server kept these, and never over a choice it holds', async () => {
  store.set('zumibot-snow', 'off')
  store.set('zumibot.undoSend', 'off')
  const p = await load()
  const server = fakeServer({ undoSend: true })
  p.followServerPrefs(server)
  server.connect()
  await vi.waitFor(() => expect(server.sent).toEqual([{ snow: false }]))
  expect(p.loadUiPref('snow')).toBe(false)
  expect(p.loadUiPref('undoSend')).toBe(true)
})

it('follows a change made elsewhere, also over an older answer still on its way', async () => {
  const p = await load()
  const server = fakeServer({ snow: true })
  let answer = (_: Partial<UiPrefs>): void => {}
  server.get.mockImplementationOnce(() => new Promise((r) => (answer = r)))
  p.followServerPrefs(server)
  server.connect()
  server.tell({ snow: false })
  answer({ snow: true })
  await Promise.resolve()
  expect(p.loadUiPref('snow')).toBe(false)
})

it('a change shows at once, goes to the server, and comes back when refused', async () => {
  const p = await load()
  const server = fakeServer({})
  p.followServerPrefs(server)
  const done = p.changeUiPref('timeLeft', false)
  expect(p.loadUiPref('timeLeft')).toBe(false)
  await done
  expect(server.sent).toEqual([{ timeLeft: false }])
  server.set.mockRejectedValueOnce(new Error('offline'))
  await p.changeUiPref('timeLeft', true)
  expect(p.loadUiPref('timeLeft')).toBe(false)
})

it('tells listeners about changes here and in other tabs, until they leave', async () => {
  const p = await load()
  const cb = vi.fn()
  const off = p.onUiPrefsChange(cb)
  p.applyUiPrefs({ timeLeft: false })
  expect(cb).toHaveBeenCalledTimes(1)
  win.dispatchEvent(storageEvent('zumibot.timeLeft'))
  win.dispatchEvent(storageEvent(null))
  expect(cb).toHaveBeenCalledTimes(3)
  win.dispatchEvent(storageEvent('other'))
  off()
  p.applyUiPrefs({ timeLeft: true })
  win.dispatchEvent(storageEvent('zumibot.timeLeft'))
  expect(cb).toHaveBeenCalledTimes(3)
})

it('still follows when storage is blocked, as in a framed page', async () => {
  const blocked = () => {
    throw new Error('blocked')
  }
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
  const p = await load()
  expect(p.loadUiPref('snow')).toBe(true)
  p.applyUiPrefs({ snow: false })
  expect(p.loadUiPref('snow')).toBe(false)
})
