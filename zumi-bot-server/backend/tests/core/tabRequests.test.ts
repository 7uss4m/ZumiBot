import type { TabRequest } from '@zumibot/shared/webTab'
import { it, expect, vi } from 'vitest'
import { TabRequests } from '../../src/core/webtab/tabRequests'
const owner = { chatId: 'chat', turnId: 'turn', agent: () => 'Agent', messageId: 'message' }
const offer = { key: 'key', origin: 'https://example.com:8443', connId: 'connection' }
it('shares a card, waits for Allow, binds results, and ends on disconnect', async () => {
  const send = vi.fn(() => true)
  const cards = vi.fn(async (_request: TabRequest) => {})
  let n = 0
  const requests = new TabRequests({ waitMs: 1000, send, newId: () => String(++n), now: () => 0 })
  const turn = requests.create(owner, offer, cards)
  const first = turn.run({ op: 'observe' })
  const second = turn.run({ op: 'back' })
  await vi.waitFor(() => expect(cards).toHaveBeenCalledTimes(1))
  expect(send).not.toHaveBeenCalled()
  expect(requests.answer('wrong', '1', true)).toBe(false)
  expect(requests.answer('chat', '1', true)).toBe(true)
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(requests.result('other', '2', { ok: true })).toBe(false)
  expect(requests.result('connection', '2', { ok: true })).toBe(true)
  expect(await first).toEqual({ ok: true })
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
  requests.dropConnection('connection')
  expect(await second).toEqual({ ok: false, code: 'ended' })
  expect(await turn.run({ op: 'observe' })).toEqual({ ok: false, code: 'ended' })
  turn.dispose()
})
it('Deny is final and expiry closes the card', async () => {
  vi.useFakeTimers()
  const cards = vi.fn(async (_request: TabRequest) => {})
  const requests = new TabRequests({ waitMs: 10, send: () => true, newId: () => 'request', now: () => 0 })
  const turn = requests.create(owner, offer, cards)
  const result = turn.run({ op: 'observe' })
  await vi.advanceTimersByTimeAsync(11)
  expect(await result).toEqual({ ok: false, code: 'expired' })
  expect(cards.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'expired' })
  expect(await turn.run({ op: 'observe' })).toEqual({ ok: false, code: 'expired' })
  turn.dispose()
  vi.useRealTimers()
})
it('Deny is final even for parallel first calls', async () => {
  const send = vi.fn(() => true)
  const cards = vi.fn(async (_request: TabRequest) => {})
  const requests = new TabRequests({ waitMs: 1000, send, newId: () => 'request', now: () => 0 })
  const turn = requests.create(owner, offer, cards)
  const first = turn.run({ op: 'observe' })
  const second = turn.run({ op: 'back' })
  await vi.waitFor(() => expect(cards).toHaveBeenCalledTimes(1))
  expect(requests.answer('chat', 'request', false)).toBe(true)
  expect(await first).toEqual({ ok: false, code: 'denied' })
  expect(await second).toEqual({ ok: false, code: 'denied' })
  expect(await turn.run({ op: 'observe' })).toEqual({ ok: false, code: 'denied' })
  expect(send).not.toHaveBeenCalled()
  turn.dispose()
})

it('a move to another site is final, and still says what was done before it', async () => {
  let n = 0
  const requests = new TabRequests({ waitMs: 1000, send: () => true, newId: () => String(++n), now: () => 0 })
  const turn = requests.create(owner, offer, async () => {})
  const first = turn.run({ op: 'click', ref: 'kqz1' })
  await vi.waitFor(() => expect(requests.answer('chat', '1', true)).toBe(true))
  const moved = { ok: false, code: 'moved', done: [{ op: 'click', label: 'Partner' }] }
  await vi.waitFor(() => expect(requests.result('connection', '2', moved)).toBe(true))
  expect(await first).toEqual(moved)
  expect(await turn.run({ op: 'observe' })).toEqual({ ok: false, code: 'moved' })
  turn.dispose()
})
