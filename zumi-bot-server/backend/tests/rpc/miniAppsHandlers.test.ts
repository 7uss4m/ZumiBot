import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createHandlers, type HandlerDeps, type Handlers } from '../../src/rpc/handlers'
import { MiniAppStore } from '../../src/core/miniapps/miniAppStore'
import type { MiniAppBridge } from '../../src/core/miniapps/miniAppBridge'

let dir: string
let store: MiniAppStore
let bridge: {
  readFile: ReturnType<typeof vi.fn>
  sendPrompt: ReturnType<typeof vi.fn>
  runWorkflow: ReturnType<typeof vi.fn>
  confirmAsk: ReturnType<typeof vi.fn>
  ask: ReturnType<typeof vi.fn>
}
let changed: ReturnType<typeof vi.fn>
let dataChanged: ReturnType<typeof vi.fn>
let refreshService: {
  setRefresh: ReturnType<typeof vi.fn>
  refreshNow: ReturnType<typeof vi.fn>
  cleanupForRemovedApp: ReturnType<typeof vi.fn>
  reconcileList: ReturnType<typeof vi.fn>
}
let chatsMock: {
  get: ReturnType<typeof vi.fn>
  loadItems: ReturnType<typeof vi.fn>
}
let h: Handlers

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapps-rpc-'))
  let seq = 0
  store = new MiniAppStore(
    dir,
    () => 1000 + seq,
    () => `app-${++seq}`
  )
  bridge = {
    readFile: vi.fn(async () => ({ ok: true as const, content: 'hi', size: 2, name: 'hi.txt' })),
    sendPrompt: vi.fn(async (o: { chatId: string }) => ({ chatId: o.chatId, messageId: 'm-1' })),
    runWorkflow: vi.fn(async () => ({ runId: 'r-1', workflowId: 'w-1' })),
    confirmAsk: vi.fn(async () => ({ confirmToken: 'tok-1' })),
    ask: vi.fn(async () => ({ answer: 'answer text' }))
  }
  changed = vi.fn()
  dataChanged = vi.fn()
  refreshService = {
    setRefresh: vi.fn(async (id: string, every: string | null) => ({
      ...(await store.get(id)),
      ...(every ? { refresh: { routineId: 'r-1', every } } : {})
    })),
    refreshNow: vi.fn(async () => ({ runId: 'run-9' })),
    cleanupForRemovedApp: vi.fn(async () => undefined),
    reconcileList: vi.fn(async (list: unknown[]) => list)
  }
  chatsMock = {
    get: vi.fn(async (id: string) => {
      if (id === 'c1') return { id: 'c1', agentName: 'alice' }
      if (id === 'room-1') return { id: 'room-1', agentName: 'alice', group: { members: ['alice', 'bob'] } }
      return null
    }),
    loadItems: vi.fn(async (id: string) =>
      id === 'room-1' ? [{ id: 'm-room', type: 'assistant', agent: 'bob', text: '```html\n<div/>\n```' }] : []
    )
  }
  h = createHandlers({
    chats: chatsMock,
    miniAppStore: store,
    miniAppBridge: bridge as unknown as MiniAppBridge,
    miniAppRefresh: refreshService,
    miniAppsChanged: changed,
    miniAppDataChanged: dataChanged
  } as unknown as HandlerDeps)
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('miniapps:* RPC handlers', () => {
  it('lists, pins, updates, and removes apps while broadcasting miniapps:changed on mutations', async () => {
    expect(await h['miniapps:list']()).toEqual([])
    expect(changed).not.toHaveBeenCalled()

    const pinned = (await h['miniapps:pin']({
      title: 'Explorer',
      format: 'html',
      code: '<div>ok</div>',
      chatId: 'c1',
      messageId: 'm1',
      cwd: '/proj'
    })) as { id: string; title: string }
    expect(pinned.id).toBe('app-1')
    expect(changed).toHaveBeenCalledTimes(1)

    const updated = (await h['miniapps:update'](pinned.id, {
      title: 'Explorer v2',
      trust: { sendPromptChatIds: ['c1'] }
    })) as { title: string; trust: { sendPromptChatIds?: string[] } }
    expect(updated.title).toBe('Explorer v2')
    expect(updated.trust).toEqual({ sendPromptChatIds: ['c1'] })
    expect(changed).toHaveBeenCalledTimes(2)

    await expect(h['miniapps:update']('missing-id', { title: 'Nope' })).rejects.toThrow(/not found/i)
    expect(changed).toHaveBeenCalledTimes(2)

    await h['miniapps:remove'](pinned.id)
    expect(await h['miniapps:list']()).toEqual([])
    expect(changed).toHaveBeenCalledTimes(3)

    // Removing a non-existent id does not broadcast.
    await h['miniapps:remove'](pinned.id)
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('persists and retrieves state without broadcasting miniapps:changed', async () => {
    const pinned = (await h['miniapps:pin']({ title: 'S', format: 'html', code: '<p/>' })) as { id: string }
    changed.mockClear()

    expect(await h['miniapps:getState'](pinned.id)).toEqual({})
    await h['miniapps:setState'](pinned.id, { filter: 'open', count: 3 })
    expect(await h['miniapps:getState'](pinned.id)).toEqual({ filter: 'open', count: 3 })
    expect(changed).not.toHaveBeenCalled()
  })

  it('forwards readFile, sendPrompt, and runWorkflow to MiniAppBridge', async () => {
    expect(await h['miniapps:readFile']({ appId: 'app-1', path: 'a.txt' })).toEqual({
      ok: true,
      content: 'hi',
      size: 2,
      name: 'hi.txt'
    })
    expect(bridge.readFile).toHaveBeenCalledWith({ appId: 'app-1', path: 'a.txt' })

    expect(await h['miniapps:sendPrompt']({ appId: 'app-1', chatId: 'c1', prompt: 'Run', trusted: false })).toEqual({
      chatId: 'c1',
      messageId: 'm-1'
    })
    expect(bridge.sendPrompt).toHaveBeenCalledWith({ appId: 'app-1', chatId: 'c1', prompt: 'Run', trusted: false })

    expect(await h['miniapps:runWorkflow']({ workflow: 'Daily', input: 'x', trusted: true })).toEqual({
      runId: 'r-1',
      workflowId: 'w-1'
    })
    expect(bridge.runWorkflow).toHaveBeenCalledWith({ workflow: 'Daily', input: 'x', trusted: true })

    expect(await h['miniapps:confirmAsk']({ appId: 'app-1', prompt: 'What changed?' })).toEqual({
      confirmToken: 'tok-1'
    })
    expect(bridge.confirmAsk).toHaveBeenCalledWith({ appId: 'app-1', prompt: 'What changed?' })

    expect(await h['miniapps:ask']({ appId: 'app-1', prompt: 'What changed?', trusted: false, confirmToken: 'tok-1' })).toEqual({
      answer: 'answer text'
    })
    expect(bridge.ask).toHaveBeenCalledWith({
      appId: 'app-1',
      prompt: 'What changed?',
      trusted: false,
      confirmToken: 'tok-1'
    })
    expect(changed).not.toHaveBeenCalled()
  })

  it('validates arguments strictly', async () => {
    await expect(h['miniapps:pin']('bad')).rejects.toThrow(TypeError)
    await expect(h['miniapps:pin']({ title: 'X', format: 'vue', code: '<div/>' })).rejects.toThrow(TypeError)
    await expect(h['miniapps:pin']({ title: 123, format: 'html', code: '<div/>' })).rejects.toThrow(TypeError)

    await expect(h['miniapps:update']('../bad', { title: 'X' })).rejects.toThrow(TypeError)
    await expect(h['miniapps:update']('app-1', [])).rejects.toThrow(TypeError)
    await expect(h['miniapps:update']('app-1', { trust: { sendPromptChatIds: [123] } })).rejects.toThrow(TypeError)

    await expect(h['miniapps:remove']('../bad')).rejects.toThrow(TypeError)
    await expect(h['miniapps:getState']('../bad')).rejects.toThrow(TypeError)
    await expect(h['miniapps:setState']('../bad', {})).rejects.toThrow(TypeError)
    await expect(h['miniapps:setState']('app-1', ['not-an-object'])).rejects.toThrow(TypeError)

    await expect(h['miniapps:readFile'](null)).rejects.toThrow(TypeError)
    await expect(h['miniapps:readFile']({ path: 123 })).rejects.toThrow(TypeError)
    await expect(h['miniapps:readFile']({ appId: '../bad', path: 'a.txt' })).rejects.toThrow(TypeError)

    await expect(h['miniapps:sendPrompt']({ chatId: '', prompt: 'hi', trusted: false })).rejects.toThrow(TypeError)
    await expect(h['miniapps:sendPrompt']({ chatId: 'c1', prompt: '   ', trusted: false })).rejects.toThrow(TypeError)
    await expect(h['miniapps:sendPrompt']({ chatId: 'c1', prompt: 'hi', trusted: 'yes' })).rejects.toThrow(TypeError)

    await expect(h['miniapps:runWorkflow']({ workflow: '  ', trusted: false })).rejects.toThrow(TypeError)
    await expect(h['miniapps:runWorkflow']({ workflow: 'wf', trusted: 1 })).rejects.toThrow(TypeError)

    await expect(h['miniapps:getData']('../bad')).rejects.toThrow(TypeError)
    await expect(h['miniapps:setData']('../bad', { ok: true })).rejects.toThrow(TypeError)
    await expect(h['miniapps:confirmAsk']({ prompt: '   ' })).rejects.toThrow(TypeError)
    await expect(h['miniapps:confirmAsk']({ prompt: 'a'.repeat(4001) })).rejects.toThrow(TypeError)
    await expect(h['miniapps:ask']({ prompt: '   ', trusted: false })).rejects.toThrow(TypeError)
    await expect(h['miniapps:ask']({ prompt: 'a'.repeat(4001), trusted: false })).rejects.toThrow(TypeError)
    await expect(h['miniapps:ask']({ prompt: 'hi', trusted: 'no' })).rejects.toThrow(TypeError)
    await expect(h['miniapps:ask']({ prompt: 'hi', trusted: false, confirmToken: 123 })).rejects.toThrow(TypeError)
    await expect(h['miniapps:setRefresh']('../bad', '1h')).rejects.toThrow(TypeError)
    await expect(h['miniapps:setRefresh']('app-1', '5m')).rejects.toThrow(TypeError)
    await expect(h['miniapps:refreshNow']('../bad')).rejects.toThrow(TypeError)
  })

  it('forwards setRefresh, refreshNow, and cleans up refresh routine on remove', async () => {
    const pinned = (await h['miniapps:pin']({ title: 'R', format: 'html', code: '<p/>', chatId: 'c1' })) as { id: string }
    await store.update(pinned.id, { refresh: { routineId: 'r-1', every: '1h' } })

    await h['miniapps:setRefresh'](pinned.id, '1h', 'UTC')
    expect(refreshService.setRefresh).toHaveBeenCalledWith(pinned.id, '1h', 'UTC')

    expect(await h['miniapps:refreshNow'](pinned.id)).toEqual({ runId: 'run-9' })
    expect(refreshService.refreshNow).toHaveBeenCalledWith(pinned.id)

    await h['miniapps:remove'](pinned.id)
    expect(refreshService.cleanupForRemovedApp).toHaveBeenCalledWith(expect.objectContaining({ id: pinned.id }))

    // If routine deletion fails on remove, the app stays in the store and miniapps:changed is not broadcast
    const pinned2 = (await h['miniapps:pin']({ title: 'R2', format: 'html', code: '<p/>', chatId: 'c1' })) as { id: string }
    await store.update(pinned2.id, { refresh: { routineId: 'r-2', every: '1h' } })
    changed.mockClear()
    refreshService.cleanupForRemovedApp.mockRejectedValueOnce(new Error('routine delete failed'))
    await expect(h['miniapps:remove'](pinned2.id)).rejects.toThrow(/routine delete failed/)
    expect(await store.get(pinned2.id)).not.toBeNull()
    expect(changed).not.toHaveBeenCalled()
  })

  it('reads, writes, and clears data feed while broadcasting miniapps:dataChanged', async () => {
    const pinned = (await h['miniapps:pin']({ title: 'Feed', format: 'html', code: '<p/>' })) as { id: string }
    changed.mockClear()
    dataChanged.mockClear()

    expect(await h['miniapps:getData'](pinned.id)).toBeNull()
    const written = (await h['miniapps:setData'](pinned.id, { rows: [1, 2] })) as { value: unknown; updatedAt: number }
    expect(written).toEqual({ value: { rows: [1, 2] }, updatedAt: 1001 })
    expect(await h['miniapps:getData'](pinned.id)).toEqual(written)
    expect(dataChanged).toHaveBeenCalledWith({ id: pinned.id, updatedAt: 1001 })
    expect(changed).not.toHaveBeenCalled()

    const cleared = await h['miniapps:setData'](pinned.id, null)
    expect(cleared).toBeNull()
    expect(await h['miniapps:getData'](pinned.id)).toBeNull()
    expect(dataChanged).toHaveBeenLastCalledWith({ id: pinned.id, updatedAt: null })

    dataChanged.mockClear()
    await expect(h['miniapps:setData']('missing-app', { orphan: true })).rejects.toThrow(/not found/i)
    expect(dataChanged).not.toHaveBeenCalled()
  })

  it('derives createdBy authoritatively on pin for single chats and rooms, and reconciles refresh on list', async () => {
    const single = (await h['miniapps:pin']({
      title: 'Single',
      format: 'html',
      code: '<div/>',
      chatId: 'c1',
      createdBy: { chatId: 'spoof', agent: 'mallory' }
    })) as { createdBy?: { chatId: string; agent: string } }
    expect(single.createdBy).toEqual({ chatId: 'c1', agent: 'alice' })

    const room = (await h['miniapps:pin']({
      title: 'Room App',
      format: 'html',
      code: '<div/>',
      chatId: 'room-1',
      messageId: 'm-room'
    })) as { createdBy?: { chatId: string; agent: string } }
    expect(room.createdBy).toEqual({ chatId: 'room-1', agent: 'bob' })

    await h['miniapps:list']()
    expect(refreshService.reconcileList).toHaveBeenCalled()
  })

  describe('share links', () => {
    const theme = { tokens: { '--bg': '#fff' }, dark: false }
    let share: Record<'reviewShare' | 'share' | 'list' | 'revoke' | 'resumeShare' | 'resumeData' | 'revokeApp', ReturnType<typeof vi.fn>>
    let hs: Handlers
    beforeEach(() => {
      share = {
        reviewShare: vi.fn(async () => ({ reviewId: 'r1' })),
        share: vi.fn(async () => ({ id: 'l1' })),
        list: vi.fn(() => []),
        revoke: vi.fn(async () => undefined),
        resumeShare: vi.fn(async () => ({ id: 'l1' })),
        resumeData: vi.fn(async () => undefined),
        revokeApp: vi.fn(async () => undefined)
      }
      hs = createHandlers({
        chats: chatsMock,
        miniAppStore: store,
        miniAppShare: share,
        miniAppsChanged: changed
      } as unknown as HandlerDeps)
    })

    it('routes the RPCs and checks their arguments', async () => {
      await hs['miniapps:reviewShare']('app-1')
      expect(share.reviewShare).toHaveBeenCalledWith('app-1')
      await hs['miniapps:share']('app-1', { reviewId: 'r1', ttl: '1d', theme })
      expect(share.share).toHaveBeenCalledWith('app-1', { reviewId: 'r1', ttl: '1d', theme })
      await expect(hs['miniapps:share']('app-1', { reviewId: 'r1', ttl: 'never', theme })).rejects.toThrow(/ttl/)
      await expect(hs['miniapps:share']('app-1', { reviewId: 'r1', ttl: '1h', theme: { tokens: { a: 1 }, dark: false } })).rejects.toThrow(
        /theme/
      )
      await expect(hs['miniapps:share']('bad id!', { reviewId: 'r1', ttl: '1h', theme })).rejects.toThrow(/id/)
      expect(await hs['miniapps:shares']('app-1')).toEqual([])
      await hs['miniapps:revokeShare']('l1')
      expect(share.revoke).toHaveBeenCalledWith('l1')
      await hs['miniapps:resumeShare']('l1', { reviewId: 'r1', theme })
      expect(share.resumeShare).toHaveBeenCalledWith('l1', { reviewId: 'r1', theme })
      await hs['miniapps:resumeData']('app-1')
      expect(share.resumeData).toHaveBeenCalledWith('app-1')
    })

    it('remove revokes the links before the record goes', async () => {
      const app = (await hs['miniapps:pin']({ title: 'A', format: 'html', code: '<p/>' })) as { id: string }
      share.revokeApp.mockImplementation(async () => {
        expect(await store.get(app.id)).not.toBeNull()
      })
      await hs['miniapps:remove'](app.id)
      expect(share.revokeApp).toHaveBeenCalledWith(app.id)
      expect(await store.get(app.id)).toBeNull()
    })
  })
})
