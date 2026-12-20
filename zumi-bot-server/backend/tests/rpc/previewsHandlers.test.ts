import { describe, it, expect, vi } from 'vitest'
import { createPreviewsHandlers } from '../../src/rpc/handlers/previewsHandlers'
import { previewLine } from '../../src/core/processes/processTools'
import { PROCESS_SYSTEM } from '../../src/core/processes/processPrompt'

const id = 'pv_0123456789'
const conn = { id: 'connection', sessionKey: 'private-session' }
function rig(embed = false) {
  const service = {
    list: vi.fn(() => []),
    listStatus: vi.fn(() => ({ mode: 'port' as const, slotsInUse: 2, slotsFree: false, previews: [] })),
    makePublic: vi.fn(),
    previewOrigin: vi.fn(() => 'https://app.preview.test'),
    enterCode: vi.fn(() => 'code'),
    revoke: vi.fn()
  }
  return {
    service,
    h: createPreviewsHandlers({
      service,
      chat: async () => ({ embed: embed || undefined }),
      previewChat: () => 'chat'
    })
  }
}
describe('preview RPC', () => {
  it('returns server mode and server-wide slot availability', async () => {
    const { h, service } = rig()
    expect(await h['previews:list'](conn, { chatId: 'chat' })).toEqual({
      mode: 'port',
      slotsInUse: 2,
      slotsFree: false,
      previews: []
    })
    expect(service.listStatus).toHaveBeenCalledWith('chat')
  })
  it('rejects bad ttl and missing acknowledgement before creating a link', async () => {
    const { h, service } = rig()
    await expect(h['previews:makePublic'](conn, { id, ttl: 'forever', ack: true })).rejects.toThrow()
    await expect(h['previews:makePublic'](conn, { id, ttl: '1h' })).rejects.toThrow()
    expect(service.makePublic).not.toHaveBeenCalled()
  })
  it('refuses embed chats', async () => {
    const { h } = rig(true)
    await expect(h['previews:list'](conn, { chatId: 'chat' })).rejects.toThrow()
    await expect(h['previews:enter'](conn, { id })).rejects.toThrow()
  })
  it('binds enter to the caller session', async () => {
    const { h, service } = rig()
    await h['previews:enter'](conn, { id })
    expect(service.enterCode).toHaveBeenCalledWith(id, true, conn.sessionKey)
  })
})
it('adds the live main preview line to a process result', () => {
  expect(
    previewLine(
      [
        {
          id,
          processId: 'p_0123456789',
          chatId: 'chat',
          main: true,
          state: 'live',
          port: 3000,
          url: `https://zumi.test/preview/${id}`,
          publicLinks: []
        }
      ],
      'p_0123456789'
    )
  ).toBe(`\nPreview: https://zumi.test/preview/${id}`)
})
it('keeps the preview instruction fixed', () => {
  expect(PROCESS_SYSTEM.endsWith("When a process serves a web app, its preview link is in wait's result; give it to the user.")).toBe(true)
})
