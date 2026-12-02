import { describe, expect, it } from 'vitest'
import { createHandlers, type HandlerDeps } from '../../src/rpc/handlers'
import { ScreenRequests } from '../../src/core/screen/screenRequests'

const setup = () => {
  const requests = new ScreenRequests({ waitMs: 600000, now: () => 1, newId: () => 'r1' })
  const h = createHandlers({ screenRequests: requests } as unknown as HandlerDeps)
  return { requests, h }
}
const look = (requests: ScreenRequests) =>
  requests.request({ chatId: 'c1', turnId: 't1', agent: () => 'dev' }, 'why', new AbortController().signal)

describe('screen:answer', () => {
  it('denies a look pending for that chat', async () => {
    const { requests, h } = setup()
    const pending = look(requests)
    expect(await h['screen:answer']!('c1', 'r1', 'deny')).toBe(true)
    expect(await pending).toEqual({ ok: false, status: 'denied' })
  })

  it('stop ends the look as stopped', async () => {
    const { requests, h } = setup()
    const pending = look(requests)
    expect(await h['screen:answer']!('c1', 'r1', 'stop')).toBe(true)
    expect(await pending).toEqual({ ok: false, status: 'stopped' })
  })

  it('rejects a non-string id and a kind other than deny or stop with TypeError', async () => {
    const { h } = setup()
    await expect(h['screen:answer']!(1, 'r1', 'deny')).rejects.toBeInstanceOf(TypeError)
    await expect(h['screen:answer']!('c1', null, 'deny')).rejects.toBeInstanceOf(TypeError)
    await expect(h['screen:answer']!('c1', 'r1', 'allow')).rejects.toBeInstanceOf(TypeError)
    await expect(h['screen:answer']!('c1', 'r1', undefined)).rejects.toBeInstanceOf(TypeError)
    await expect(h['screen:answer']!('c'.repeat(129), 'r1', 'deny')).rejects.toBeInstanceOf(TypeError)
  })

  it('returns false for an unknown request or another chat', async () => {
    const { requests, h } = setup()
    const pending = look(requests)
    expect(await h['screen:answer']!('c1', 'nope', 'deny')).toBe(false)
    expect(await h['screen:answer']!('c2', 'r1', 'deny')).toBe(false)
    expect(requests.pendingIds('c1')).toEqual(['r1'])
    requests.stopChat('c1')
    await pending
  })
})
