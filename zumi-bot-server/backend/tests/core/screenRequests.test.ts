import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenRequest } from '@zumibot/shared/screen'
import { loadScreenConfig } from '../../src/core/screen/config'
import { ScreenRequests } from '../../src/core/screen/screenRequests'

const png = (width: number, height: number): Buffer => {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}
const owner = (chatId = 'c', turnId = 't') => ({ chatId, turnId, agent: () => 'agent' })

const setup = (waitMs = 600000) => {
  const cards: ScreenRequest[] = []
  let id = 0
  const requests = new ScreenRequests({ waitMs, now: () => 1000, newId: () => `r${++id}` })
  const register = (turnId: string) => requests.registerTurn(turnId, async (r) => void cards.push({ ...r }))
  register('t')
  return { requests, cards, register }
}

describe('ScreenRequests', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('pending card then frame resolves ok with size', async () => {
    const { requests, cards } = setup()
    const pending = requests.request(owner(), '  See the error  ', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ id: 'r1', chatId: 'c', turnId: 't', agent: 'agent', reason: 'See the error', status: 'pending' })
    const bytes = png(1280, 720)
    expect(requests.frame('c', 'r1', bytes)).toBe('ok')
    const outcome = await pending
    expect(outcome).toEqual({ ok: true, mime: 'image/png', data: bytes, width: 1280, height: 720 })
    expect(cards[1]).toMatchObject({ status: 'shared', width: 1280, height: 720 })
    expect(JSON.stringify(cards)).not.toContain('data')
    expect(requests.pendingIds('c')).toEqual([])
  })

  it('carries the source and surface on the outcome and puts the name on the card', async () => {
    const { requests, cards } = setup()
    const pending = requests.request(owner(), 'x', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    const bytes = png(10, 10)
    expect(requests.frame('c', 'r1', bytes, { source: 'RedApp', surface: 'window' })).toBe('ok')
    expect(await pending).toEqual({ ok: true, mime: 'image/png', data: bytes, width: 10, height: 10, source: 'RedApp', surface: 'window' })
    expect(cards[1]).toMatchObject({ status: 'shared', source: 'RedApp' })
  })

  it('a frame without meta leaves no source on the outcome or the card', async () => {
    const { requests, cards } = setup()
    const pending = requests.request(owner(), 'x', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    requests.frame('c', 'r1', png(10, 10))
    expect(await pending).not.toHaveProperty('source')
    expect(cards[1]).not.toHaveProperty('source')
  })

  it('one pending look per turn', async () => {
    const { requests, cards } = setup()
    void requests.request(owner(), 'a', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    const second = await requests.request(owner(), 'b', new AbortController().signal)
    expect(second).toEqual({ ok: false, status: 'unavailable' })
    expect(cards).toHaveLength(1)
  })

  it('deny resolves denied', async () => {
    const { requests, cards } = setup()
    const pending = requests.request(owner(), 'a', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.answer('c', 'r1', 'deny')).toBe(true)
    expect(await pending).toEqual({ ok: false, status: 'denied' })
    expect(cards.at(-1)?.status).toBe('denied')
    expect(requests.answer('c', 'r1', 'deny')).toBe(false)
  })

  it('abort resolves interrupted', async () => {
    const { requests, cards } = setup()
    const abort = new AbortController()
    const pending = requests.request(owner(), 'a', abort.signal)
    abort.abort()
    expect(await pending).toEqual({ ok: false, status: 'interrupted' })
    // The pending card is stored before the final update, even when cancellation is immediate.
    expect(cards.map((c) => c.status)).toEqual(['pending', 'interrupted'])
  })

  it('an already aborted signal resolves interrupted without a card', async () => {
    const { requests, cards } = setup()
    const abort = new AbortController()
    abort.abort()
    expect(await requests.request(owner(), 'a', abort.signal)).toEqual({ ok: false, status: 'interrupted' })
    expect(cards).toHaveLength(0)
  })

  it('timeout resolves expired after waitMs', async () => {
    const { requests, cards } = setup(20000)
    const pending = requests.request(owner(), 'a', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(19999)
    expect(requests.pendingIds('c')).toEqual(['r1'])
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({ ok: false, status: 'expired' })
    expect(cards.at(-1)?.status).toBe('expired')
  })

  it('late frame after expiry is stale', async () => {
    const { requests } = setup(20000)
    const pending = requests.request(owner(), 'a', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(20000)
    expect(requests.frame('c', 'r1', png(10, 10))).toBe('stale')
    expect(await pending).toEqual({ ok: false, status: 'expired' })
  })

  it('frame from another chat is stale', async () => {
    const { requests } = setup()
    const pending = requests.request(owner(), 'a', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.frame('other', 'r1', png(10, 10))).toBe('stale')
    expect(requests.answer('other', 'r1', 'deny')).toBe(false)
    expect(requests.pendingIds('c')).toEqual(['r1'])
    requests.answer('c', 'r1', 'deny')
    await pending
  })

  it('non-image bytes are bad and the look stays pending', async () => {
    const { requests } = setup()
    const pending = requests.request(owner(), 'a', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.frame('c', 'r1', Buffer.from('not an image at all'))).toBe('bad')
    expect(requests.frame('c', 'r1', png(0, 10))).toBe('bad')
    expect(requests.frame('c', 'r1', png(10, 0))).toBe('bad')
    expect(requests.pendingIds('c')).toEqual(['r1'])
    requests.answer('c', 'r1', 'deny')
    await pending
  })

  it('stopChat answers every pending look of the chat', async () => {
    const { requests, register } = setup()
    register('t2')
    register('t3')
    const a = requests.request(owner('c', 't'), 'a', new AbortController().signal)
    const b = requests.request(owner('c', 't2'), 'b', new AbortController().signal)
    const other = requests.request(owner('d', 't3'), 'c', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    requests.stopChat('c')
    expect(await a).toEqual({ ok: false, status: 'stopped' })
    expect(await b).toEqual({ ok: false, status: 'stopped' })
    expect(requests.pendingIds('d')).toEqual(['r3'])
    requests.answer('d', 'r3', 'deny')
    await other
  })

  it("answer stop on one look stops the chat's others", async () => {
    const { requests, register } = setup()
    register('t2')
    const a = requests.request(owner('c', 't'), 'a', new AbortController().signal)
    const b = requests.request(owner('c', 't2'), 'b', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.answer('c', 'r1', 'stop')).toBe(true)
    expect(await a).toEqual({ ok: false, status: 'stopped' })
    expect(await b).toEqual({ ok: false, status: 'stopped' })
  })

  it('a card that cannot be stored interrupts the look', async () => {
    const requests = new ScreenRequests({ waitMs: 600000, now: () => 1, newId: () => 'r1' })
    requests.registerTurn('t', async () => {
      throw new Error('disk full')
    })
    expect(await requests.request(owner(), 'a', new AbortController().signal)).toEqual({ ok: false, status: 'interrupted' })
  })
})

describe('loadScreenConfig', () => {
  it('defaults to ten minutes', () => {
    expect(loadScreenConfig({})).toEqual({ waitMs: 600000 })
    expect(loadScreenConfig({ ZUMIBOT_SCREEN_WAIT_MS: '' })).toEqual({ waitMs: 600000 })
    expect(loadScreenConfig({ ZUMIBOT_SCREEN_WAIT_MS: '10000' })).toEqual({ waitMs: 10000 })
  })

  it.each(['abc', '5', '3600001', '-20000', '1.5e4'])('rejects %s naming the variable, not the value', (value) => {
    let message = ''
    try {
      loadScreenConfig({ ZUMIBOT_SCREEN_WAIT_MS: value })
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toContain('ZUMIBOT_SCREEN_WAIT_MS')
    expect(message).not.toContain(value)
  })
})
