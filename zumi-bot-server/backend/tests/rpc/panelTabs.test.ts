import { describe, expect, it, vi } from 'vitest'
import { createHandlers, type HandlerDeps } from '../../src/rpc/handlers'
import { PANEL_METHODS, panelTabHandlers } from '../../src/rpc/panelHub'
import { TabRequests } from '../../src/core/webtab/tabRequests'

const tab = { key: '11111111-1111-4111-8111-111111111111', origin: 'https://app.example.com' }
const conn = { id: 'panel-1', sessionKey: 'b1' }
const setup = (send = vi.fn(async (..._a: unknown[]): Promise<unknown> => 'sent')) => {
  const tabs = { offer: vi.fn(), drop: vi.fn(), result: vi.fn(() => true), ended: vi.fn() }
  return { tabs, send, h: panelTabHandlers(send, tabs) }
}
const args = ['c1', 'hi', [], null, 'm1', null, null, null]

describe('a message with a tab', () => {
  it('binds the tab to the socket it came on, and hands the message on without it', async () => {
    const { tabs, send, h } = setup()
    expect(await h['chats:send']!(conn, ...args, tab)).toBe('sent')
    expect(tabs.offer).toHaveBeenCalledWith('c1', 'm1', { ...tab, connId: 'panel-1' })
    expect(send).toHaveBeenCalledWith(...args)
    expect(tabs.drop).not.toHaveBeenCalled()
  })
  it('sends a plain message as before', async () => {
    const { tabs, send, h } = setup()
    await h['chats:send']!(conn, ...args)
    await h['chats:send']!(conn, ...args, null)
    expect(send).toHaveBeenCalledTimes(2)
    expect(tabs.offer).not.toHaveBeenCalled()
  })
  it('refuses a bad tab, and drops the tab of a refused message', async () => {
    const { tabs, send, h } = setup(vi.fn(async () => Promise.reject(new Error('Queue is full'))))
    await expect(h['chats:send']!(conn, ...args, { ...tab, origin: 'https://app.example.com/path?token=1' })).rejects.toThrow('Bad tab')
    await expect(h['chats:send']!(conn, 'c1', 'hi', [], null, null, null, null, null, tab)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    await expect(h['chats:send']!(conn, ...args, tab)).rejects.toThrow('Queue is full')
    expect(tabs.drop).toHaveBeenCalledWith('c1', 'm1')
  })
  it('takes results and ends as the socket they came on', async () => {
    const { tabs, h } = setup()
    await h['webtab:result']!(conn, 'r1', { ok: true })
    await h['webtab:ended']!(conn, tab.key, 'stopped')
    expect(tabs.result).toHaveBeenCalledWith('panel-1', 'r1', { ok: true })
    expect(tabs.ended).toHaveBeenCalledWith('panel-1', tab.key, 'stopped')
    await expect(h['webtab:ended']!(conn, tab.key, 'denied')).rejects.toBeInstanceOf(TypeError)
  })
})

it('the card is answered in the panel and in the app; only the panel has the tab itself', async () => {
  const answer = vi.fn(() => true)
  const h = createHandlers({ tabRequests: { answer } as unknown as TabRequests } as unknown as HandlerDeps)
  expect(PANEL_METHODS.has('tab:answer')).toBe(true)
  expect(await h['tab:answer']!('c1', 'r1', true)).toBe(true)
  expect(answer).toHaveBeenCalledWith('c1', 'r1', true)
  await expect(h['tab:answer']!('c1', 'r1', 'yes')).rejects.toBeInstanceOf(TypeError)
  expect(Object.keys(h).filter((k) => k.startsWith('webtab:'))).toEqual([])
})
