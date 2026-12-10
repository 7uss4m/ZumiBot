import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import { createGuestApi } from '../../src/net/guestApi'
import { FakeSocket } from './fakeSocket'

const make = () => createGuestApi('ws://x/guest/ws', { WebSocketImpl: FakeSocket as unknown as typeof WebSocket, backoffMs: () => 10 })

// The one call the last socket sent, after answering it.
async function answered<T>(p: Promise<T>, value: unknown): Promise<{ method: string; args: unknown[] }> {
  const req = JSON.parse(FakeSocket.last().sent.at(-1) as string)
  FakeSocket.last().receive({ id: req.id, ok: true, value })
  await p
  return req
}

beforeEach(() => {
  FakeSocket.reset()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe('createGuestApi', () => {
  it('connects to the guest socket it is given', () => {
    make()
    expect(FakeSocket.last().url).toBe('ws://x/guest/ws')
  })

  it('every method is a guest:* call with the handlers argument order', async () => {
    const api = make()
    FakeSocket.last().open()
    const calls: [string, unknown[]][] = []
    const run = async (p: Promise<unknown>, value: unknown = null): Promise<void> => {
      const r = await answered(p, value)
      calls.push([r.method, r.args])
    }
    await run(api.me())
    await run(api.chats(), [])
    await run(api.newChat())
    await run(api.items('c1'))
    await run(api.items('c1', 'i9', 'i3'))
    await run(api.send('c1', 'hi'))
    await run(api.stop('c1'))
    await run(api.answerQuestions('c1', 'r1', { Q: 'A' }))
    await run(api.answerQuestions('c1', 'r1', null))
    await run(api.answerPlan('c1', 'r2', true))
    await run(api.answerPlan('c1', 'r2', false, 'shorter'))
    expect(calls).toEqual([
      ['guest:me', []],
      ['guest:chats', []],
      ['guest:newChat', []],
      ['guest:items', ['c1']],
      ['guest:items', ['c1', 'i9', 'i3']],
      ['guest:send', ['c1', 'hi']],
      ['guest:stop', ['c1']],
      ['guest:answerQuestions', ['c1', 'r1', { Q: 'A' }]],
      ['guest:answerQuestions', ['c1', 'r1', null]],
      ['guest:answerPlan', ['c1', 'r2', true]],
      ['guest:answerPlan', ['c1', 'r2', false, 'shorter']]
    ])
    expect(calls.every(([m]) => m.startsWith('guest:'))).toBe(true)
  })

  it('onPush hands over guest:push payloads and stops after unsubscribe', () => {
    const api = make()
    FakeSocket.last().open()
    const cb = vi.fn()
    const off = api.onPush(cb)
    FakeSocket.last().receive({ event: 'guest:push', payload: { chatId: 'c1', kind: 'waiting', waiting: true } })
    expect(cb).toHaveBeenCalledWith({ chatId: 'c1', kind: 'waiting', waiting: true })
    off()
    FakeSocket.last().receive({ event: 'guest:push', payload: { chatId: 'c1', kind: 'waiting', waiting: false } })
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('onEnded fires once on CLOSE_SIGNED_OUT and no reconnect follows', () => {
    const api = make()
    FakeSocket.last().open()
    const ended = vi.fn()
    api.onEnded(ended)
    FakeSocket.last().drop(CLOSE_SIGNED_OUT)
    vi.advanceTimersByTime(60_000)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('an ordinary drop reconnects and does not end the invite', () => {
    const api = make()
    FakeSocket.last().open()
    const ended = vi.fn()
    api.onEnded(ended)
    FakeSocket.last().drop(1006)
    vi.advanceTimersByTime(20)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(ended).not.toHaveBeenCalled()
  })

  it('a call after the invite ended fails without a socket', async () => {
    const api = make()
    FakeSocket.last().open()
    FakeSocket.last().drop(CLOSE_SIGNED_OUT)
    await expect(api.send('c1', 'hi')).rejects.toThrow('Not connected')
  })
})
