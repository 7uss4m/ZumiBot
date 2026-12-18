import { describe, expect, it } from 'vitest'
import { MINIAPP_CHANNEL } from '../src/miniApps'
import { createShareHost } from '../src/miniAppShareHost'

function setup(data: { value: unknown; updatedAt: number } | null = null) {
  const posted: Record<string, unknown>[] = []
  const host = createShareHost({ nonce: 'n1', post: (m) => posted.push(m as Record<string, unknown>), data: () => data })
  const call = (method: string, params?: unknown, id: unknown = 1) =>
    host.onPortMessage({ channel: MINIAPP_CHANNEL, nonce: 'n1', id, method, params })
  return { host, posted, call }
}

describe('ShareHost', () => {
  it('round-trips state set then get', () => {
    const { posted, call } = setup()
    call('state.set', { key: 'a', value: 5 }, 1)
    call('state.get', { key: 'a' }, 2)
    call('state.get', {}, 3)
    expect(posted[0]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'n1', id: 1, ok: true, result: true })
    expect(posted[1]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'n1', id: 2, ok: true, result: 5 })
    expect(posted[2]).toMatchObject({ id: 3, ok: true, result: { a: 5 } })
  })

  it('data.get returns the provided feed', () => {
    const feed = { value: { x: 1 }, updatedAt: 9 }
    const { posted, call } = setup(feed)
    call('data.get')
    expect(posted[0]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'n1', id: 1, ok: true, result: feed })
  })

  it.each(['readFile', 'sendPrompt', 'runWorkflow', 'ask'])('refuses %s', (method) => {
    const { posted, call } = setup()
    call(method, {}, 7)
    expect(posted[0]).toEqual({
      channel: MINIAPP_CHANNEL,
      nonce: 'n1',
      id: 7,
      ok: false,
      error: 'Not available in a shared app'
    })
  })

  it('ignores a foreign nonce, wrong channel and error messages', () => {
    const { host, posted } = setup()
    host.onPortMessage({ channel: MINIAPP_CHANNEL, nonce: 'other', id: 1, method: 'state.get' })
    host.onPortMessage({ channel: 'x', nonce: 'n1', id: 1, method: 'state.get' })
    host.onPortMessage({ channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'error', message: 'boom' })
    host.onPortMessage(null)
    expect(posted).toEqual([])
  })

  it('pushData posts a zumi:data message with the current value', () => {
    const feed = { value: 'v', updatedAt: 3 }
    const { host, posted } = setup(feed)
    host.pushData()
    expect(posted[0]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'zumi:data', data: feed })
  })
})
