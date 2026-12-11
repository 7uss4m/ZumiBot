import { describe, expect, it } from 'vitest'
import type { EmbedView } from '@zumibot/shared/embeds'
import { mergeHandlerAreas, type HandlerDeps } from '../../src/rpc/handlers'
import { createEmbedsHandlers } from '../../src/rpc/handlers/embedsHandlers'

const VIEW = { id: 'e1' } as EmbedView
let calls: [string, ...unknown[]][]

const h = () =>
  mergeHandlerAreas([
    createEmbedsHandlers({
      embeds: {
        list: async () => (calls.push(['list']), [VIEW]),
        save: async (id, input) => (calls.push(['save', id, input]), VIEW),
        remove: async (id) => void calls.push(['remove', id]),
        rotateKey: async (id) => (calls.push(['rotateKey', id]), VIEW),
        status: async () => ({ mode: 'vps' as const, origin: 'https://x.example', warnings: [] })
      } as HandlerDeps['embeds']
    })
  ])

describe('embeds handlers', () => {
  it('passes list, save, remove, rotateKey and status through', async () => {
    calls = []
    expect(await h()['embeds:list']()).toEqual([VIEW])
    expect(await h()['embeds:save'](null, { name: 'a' })).toBe(VIEW)
    expect(await h()['embeds:save']('e1', { name: 'b' })).toBe(VIEW)
    await h()['embeds:remove']('e1')
    expect(await h()['embeds:rotateKey']('e1')).toBe(VIEW)
    expect(await h()['embeds:status']()).toMatchObject({ mode: 'vps' })
    expect(calls).toEqual([['list'], ['save', null, { name: 'a' }], ['save', 'e1', { name: 'b' }], ['remove', 'e1'], ['rotateKey', 'e1']])
  })

  it('refuses an id that is not text, or too long, before the service sees it', async () => {
    calls = []
    await expect(h()['embeds:save'](5, {})).rejects.toThrow(TypeError)
    await expect(h()['embeds:save']('', {})).rejects.toThrow(TypeError)
    await expect(h()['embeds:remove']('x'.repeat(65))).rejects.toThrow(TypeError)
    await expect(h()['embeds:rotateKey'](undefined)).rejects.toThrow(TypeError)
    expect(calls).toEqual([])
  })

  it('treats undefined as a new embed, as the page sends it', async () => {
    calls = []
    await h()['embeds:save'](undefined, { name: 'a' })
    expect(calls).toEqual([['save', null, { name: 'a' }]])
  })
})
