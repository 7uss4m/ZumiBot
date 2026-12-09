import { describe, expect, it, vi } from 'vitest'
import { grantTrustedAskChat, grantTrustedChat, type MiniAppTrust, type PinnedMiniApp } from '@zumibot/shared/miniApps'
import { MINIAPP_CHANNEL } from '../src/state/miniAppSandbox'
import { createMiniAppBridgeHost, type MiniAppBridgeHostApi, type MiniAppBridgeSnapshot } from '../src/state/miniAppBridgeHost'

function makeApp(overrides: Partial<PinnedMiniApp> = {}): PinnedMiniApp {
  return {
    id: 'app-1',
    title: 'Metrics',
    format: 'html',
    code: '<div/>',
    chatId: 'chat-1',
    messageId: 'msg-1',
    cwd: '/work',
    trust: {},
    createdAt: 100,
    updatedAt: 100,
    lastOpenedAt: null,
    ...overrides
  }
}

function setupHost(overrides: Partial<MiniAppBridgeSnapshot> = {}) {
  const posted: unknown[] = []
  const resized: number[] = []
  let activated = overrides.activated ?? overrides.app !== null
  let needsActivation = false
  let appUpdated: PinnedMiniApp | null = null

  const state: MiniAppBridgeSnapshot = {
    app: makeApp(),
    isPinned: true,
    effectiveTitle: 'Metrics',
    effectiveChatId: 'chat-1',
    chatLabel: 'Alice Chat',
    chats: [{ id: 'chat-1', title: 'Alice Chat', agentName: 'alice' }],
    workflows: [{ id: 'wf-1', name: 'Daily' }],
    effectiveTrust: {},
    activated,
    nonce: 'nonce-1',
    minHeight: 160,
    maxHeight: 640,
    ...overrides
  }

  const api: MiniAppBridgeHostApi = {
    getState: vi.fn(async () => ({ count: 1 })),
    setState: vi.fn(async () => undefined),
    getData: vi.fn(async () => ({ value: { ok: true }, updatedAt: 5000 })),
    readFile: vi.fn(async () => ({ ok: true as const, content: 'abc', size: 3, name: 'a.txt' })),
    sendPrompt: vi.fn(async (o) => ({ chatId: o.chatId, messageId: 'm-9' })),
    runWorkflow: vi.fn(async () => ({ runId: 'r-9', workflowId: 'wf-1' })),
    ask: vi.fn(async () => ({ answer: 'It looks healthy.' })),
    confirmAsk: vi.fn(async () => ({ token: 'tok-1' })),
    updateTrust: vi.fn(async (id: string, trust: MiniAppTrust) => ({ ...(state.app ?? makeApp({ id })), trust }))
  }

  const askConfirm = vi.fn(async () => ({ confirmed: true, trust: false }))

  const host = createMiniAppBridgeHost({
    api,
    getSnapshot: () => ({ ...state, activated }),
    postToPort: (msg) => posted.push(msg),
    askConfirm,
    onActivated: () => {
      activated = true
      needsActivation = false
    },
    onNeedsActivation: () => {
      needsActivation = true
    },
    onResize: (h) => resized.push(h),
    onTrustUpdated: (_appId, trust) => {
      state.effectiveTrust = trust
    },
    onAppUpdated: (app) => {
      appUpdated = app
    }
  })

  const waitMicro = () => new Promise((r) => setTimeout(r, 15))
  return {
    host,
    api,
    state,
    posted,
    resized,
    askConfirm,
    waitMicro,
    getActivated: () => activated,
    getNeedsActivation: () => needsActivation,
    getAppUpdated: () => appUpdated
  }
}

describe('createMiniAppBridgeHost', () => {
  it('handles data.get for pinned apps (no gesture) and returns null for inline unpinned widgets', async () => {
    const pinned = setupHost()
    pinned.host.handleMessage('nonce-1', { channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: '1', method: 'data.get', params: {} })
    await pinned.waitMicro()
    expect(pinned.api.getData).toHaveBeenCalledWith('app-1')
    expect(pinned.posted).toEqual([
      { channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: '1', ok: true, result: { value: { ok: true }, updatedAt: 5000 } }
    ])

    const inline = setupHost({ app: null, isPinned: false, activated: false })
    inline.host.handleMessage('nonce-1', { channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: '2', method: 'data.get', params: {} })
    await inline.waitMicro()
    expect(inline.api.getData).not.toHaveBeenCalled()
    expect(inline.posted).toEqual([{ channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: '2', ok: true, result: null }])
  })

  it('pushes zumi:data over the port when dataChanged matches the pinned app', async () => {
    const ctx = setupHost()
    await ctx.host.pushDataForChange('other-app')
    expect(ctx.posted).toEqual([])

    await ctx.host.pushDataForChange('app-1')
    expect(ctx.api.getData).toHaveBeenCalledWith('app-1')
    expect(ctx.posted).toEqual([
      { channel: MINIAPP_CHANNEL, nonce: 'nonce-1', type: 'zumi:data', data: { value: { ok: true }, updatedAt: 5000 } }
    ])
  })

  it('gates ask with gesture, confirms unless trusted, grants askChatIds trust, and resolves with string answer', async () => {
    const ctx = setupHost()

    // Without gesture -> rejected
    ctx.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'a1',
      method: 'ask',
      params: { prompt: 'Status?' },
      gesture: false
    })
    expect(ctx.posted[0]).toMatchObject({ id: 'a1', ok: false, error: expect.stringMatching(/click or key/i) })

    // With gesture, untrusted, confirmed WITHOUT trust -> requests server confirmToken and passes it to ask
    ctx.askConfirm.mockResolvedValueOnce({ confirmed: true, trust: false })
    ctx.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'a1b',
      method: 'ask',
      params: { prompt: 'Once?' },
      gesture: true
    })
    await ctx.waitMicro()
    expect(ctx.api.confirmAsk).toHaveBeenCalledWith({ appId: 'app-1', chatId: 'chat-1', prompt: 'Once?' })
    expect(ctx.api.ask).toHaveBeenCalledWith({
      appId: 'app-1',
      chatId: 'chat-1',
      prompt: 'Once?',
      trusted: false,
      confirmToken: 'tok-1'
    })

    // With gesture, untrusted -> opens confirm dialog; checking trust updates askChatIds
    ctx.askConfirm.mockResolvedValueOnce({ confirmed: true, trust: true })
    ctx.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'a2',
      method: 'ask',
      params: { prompt: 'Status?' },
      gesture: true
    })
    await ctx.waitMicro()
    expect(ctx.askConfirm).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ask', chatId: 'chat-1', prompt: 'Status?', pinned: true }))
    expect(ctx.api.updateTrust).toHaveBeenCalledWith('app-1', grantTrustedAskChat({}, 'chat-1'))
    expect(ctx.api.ask).toHaveBeenLastCalledWith({ appId: 'app-1', chatId: 'chat-1', prompt: 'Status?', trusted: true })
    expect(ctx.posted[2]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: 'a2', ok: true, result: 'It looks healthy.' })

    // Subsequent ask with granted trust skips confirm dialog
    ctx.askConfirm.mockClear()
    ctx.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'a3',
      method: 'ask',
      params: { prompt: 'Again?' },
      gesture: true
    })
    await ctx.waitMicro()
    expect(ctx.askConfirm).not.toHaveBeenCalled()
    expect(ctx.api.ask).toHaveBeenLastCalledWith({ appId: 'app-1', chatId: 'chat-1', prompt: 'Again?', trusted: true })
    expect(ctx.posted[3]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: 'a3', ok: true, result: 'It looks healthy.' })
  })

  it('clamps resize height, activates unpinned widgets on readFile rejection, and serializes state updates', async () => {
    const inline = setupHost({ app: null, isPinned: false, activated: false })
    inline.host.handleMessage('nonce-1', { channel: MINIAPP_CHANNEL, nonce: 'nonce-1', type: 'resize', height: 999 })
    expect(inline.resized).toEqual([640])

    inline.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'r1',
      method: 'readFile',
      params: { path: 'a.txt' },
      gesture: false
    })
    expect(inline.getNeedsActivation()).toBe(true)
    expect(inline.posted[0]).toMatchObject({ id: 'r1', ok: false, error: expect.stringMatching(/Activate/i) })

    inline.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 's1',
      method: 'state.set',
      params: { key: 'k', value: 7 }
    })
    inline.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 's2',
      method: 'state.get',
      params: { key: 'k' }
    })
    await inline.waitMicro()
    expect(inline.posted[2]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'nonce-1', id: 's2', ok: true, result: 7 })
  })

  it('executes pre-trusted sendPrompt without confirmation', async () => {
    const ctx = setupHost({ effectiveTrust: grantTrustedChat({}, 'chat-1') })
    ctx.host.handleMessage('nonce-1', {
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'p1',
      method: 'sendPrompt',
      params: { prompt: 'Run' },
      gesture: true
    })
    await ctx.waitMicro()
    expect(ctx.askConfirm).not.toHaveBeenCalled()
    expect(ctx.api.sendPrompt).toHaveBeenCalledWith({ appId: 'app-1', chatId: 'chat-1', prompt: 'Run', trusted: true })
    expect(ctx.posted[0]).toEqual({
      channel: MINIAPP_CHANNEL,
      nonce: 'nonce-1',
      id: 'p1',
      ok: true,
      result: { chatId: 'chat-1', messageId: 'm-9' }
    })
  })
})
