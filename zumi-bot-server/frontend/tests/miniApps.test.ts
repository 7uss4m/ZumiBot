import { describe, expect, it } from 'vitest'
import {
  grantTrustedAskChat,
  grantTrustedChat,
  grantTrustedWorkflow,
  hasTrustedAskChat,
  hasTrustedChat,
  hasTrustedWorkflow,
  MINIAPP_ASK_PROMPT_MAX,
  type PinnedMiniApp
} from '@zumibot/shared/miniApps'
import { MINIAPP_CHANNEL } from '../src/state/miniAppSandbox'
import { evaluateBridgeCall, existingAppsForChat, filterMiniApps, sortMiniApps } from '../src/state/miniApps'

function makeApp(overrides: Partial<PinnedMiniApp> = {}): PinnedMiniApp {
  return {
    id: 'app-1',
    title: 'CSV Explorer',
    format: 'html',
    code: '<div>app</div>',
    chatId: 'chat-1',
    messageId: 'msg-1',
    cwd: '/workspace/sales-report',
    trust: {},
    createdAt: 100,
    updatedAt: 100,
    lastOpenedAt: null,
    ...overrides
  }
}

describe('evaluateBridgeCall', () => {
  it('rejects wrong nonce, wrong channel, or unknown method', () => {
    const ctx = { nonce: 'good-nonce', pinned: true, chatId: 'chat-1', trust: {} }

    expect(evaluateBridgeCall({ channel: MINIAPP_CHANNEL, nonce: 'wrong-nonce', method: 'state.get' }, ctx)).toBe('reject')
    expect(evaluateBridgeCall({ channel: MINIAPP_CHANNEL, nonce: '', method: 'state.get' }, { ...ctx, nonce: '' })).toBe('reject')
    expect(evaluateBridgeCall({ channel: 'other-channel', nonce: 'good-nonce', method: 'state.get' }, ctx)).toBe('reject')
    expect(evaluateBridgeCall({ channel: MINIAPP_CHANNEL, nonce: 'good-nonce', method: 'unknownMethod' }, ctx)).toBe('reject')
  })

  it('allows state.get, valid state.set, and data.get without gesture', () => {
    const ctx = { nonce: 'n1', pinned: false }
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'state.get', params: {}, gesture: false }, ctx)).toBe('execute')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'state.set', params: { key: 'k', value: 1 }, gesture: false }, ctx)).toBe('execute')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'state.set', params: { state: { a: 1 } }, gesture: false }, ctx)).toBe('execute')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'state.set', params: {}, gesture: false }, ctx)).toBe('reject')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'data.get', params: {}, gesture: false }, ctx)).toBe('execute')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'data.get', params: {}, gesture: false }, { nonce: 'n1', pinned: true })).toBe(
      'execute'
    )
  })

  it('rejects sendPrompt and runWorkflow when gesture is false even if pinned and pre-trusted', () => {
    const trust = grantTrustedWorkflow(grantTrustedChat({}, 'chat-1'), 'wf-1')
    const ctx = {
      nonce: 'n1',
      pinned: true,
      chatId: 'chat-1',
      trust
    }

    expect(evaluateBridgeCall({ nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Run audit' }, gesture: false }, ctx)).toBe('reject')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Run audit' } }, ctx)).toBe('reject')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'runWorkflow', params: { workflow: 'wf-1' }, gesture: false }, ctx)).toBe('reject')
    expect(evaluateBridgeCall({ nonce: 'n1', method: 'runWorkflow', params: { workflow: 'wf-1' } }, ctx)).toBe('reject')
  })

  it('gates sendPrompt with gesture: true by pinned status and scoped chat trust', () => {
    const trustedChat = grantTrustedChat({}, 'chat-1')

    // Unpinned widget always requires confirmation even if trust is passed
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Check logs' }, gesture: true },
        { nonce: 'n1', pinned: false, chatId: 'chat-1', trust: trustedChat }
      )
    ).toBe('confirm')

    // Pinned app targeting an untrusted chat requires confirmation
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Check logs', chatId: 'chat-2' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-1', trust: trustedChat }
      )
    ).toBe('confirm')

    // Pinned app targeting a trusted chat (default or explicit) executes directly
    expect(hasTrustedChat(trustedChat, 'chat-1')).toBe(true)
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Check logs' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-1', trust: trustedChat }
      )
    ).toBe('execute')
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Check logs', chatId: 'chat-1' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-other', trust: trustedChat }
      )
    ).toBe('execute')

    // Missing prompt or missing chatId is rejected
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'sendPrompt', params: { prompt: '   ' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-1', trust: trustedChat }
      )
    ).toBe('reject')
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'sendPrompt', params: { prompt: 'Hello' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: null, trust: trustedChat }
      )
    ).toBe('reject')
  })

  it('gates runWorkflow with gesture: true by pinned status and scoped workflow trust', () => {
    const trustedWf = grantTrustedWorkflow({}, 'wf-1')
    const workflows = [
      { id: 'wf-1', name: 'Daily Summary' },
      { id: 'wf-2', name: 'Deploy Check' }
    ]

    expect(hasTrustedWorkflow(trustedWf, 'wf-1')).toBe(true)

    // Unpinned widget always asks for confirmation
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'runWorkflow', params: { workflow: 'wf-1' }, gesture: true },
        { nonce: 'n1', pinned: false, trust: trustedWf, workflows }
      )
    ).toBe('confirm')

    // Untrusted workflow asks for confirmation
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'runWorkflow', params: { workflow: 'wf-2' }, gesture: true },
        { nonce: 'n1', pinned: true, trust: trustedWf, workflows }
      )
    ).toBe('confirm')

    // Trusted workflow executes by ID or exact case-insensitive name
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'runWorkflow', params: { workflow: 'wf-1' }, gesture: true },
        { nonce: 'n1', pinned: true, trust: trustedWf, workflows }
      )
    ).toBe('execute')
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'runWorkflow', params: { workflow: 'daily summary' }, gesture: true },
        { nonce: 'n1', pinned: true, trust: trustedWf, workflows }
      )
    ).toBe('execute')

    // Blank workflow is rejected
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'runWorkflow', params: { workflow: ' ' }, gesture: true },
        { nonce: 'n1', pinned: true, trust: trustedWf, workflows }
      )
    ).toBe('reject')
  })

  it('requires activation for readFile on inline unpinned widgets and allows it on pinned apps', () => {
    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'readFile', params: { path: 'data.csv' }, gesture: false },
        { nonce: 'n1', pinned: false, activated: false, chatId: 'chat-1' }
      )
    ).toBe('reject')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'readFile', params: { path: 'data.csv' }, gesture: false },
        { nonce: 'n1', pinned: false, activated: true, chatId: 'chat-1' }
      )
    ).toBe('execute')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'readFile', params: { path: 'data.csv' }, gesture: false },
        { nonce: 'n1', pinned: true, chatId: 'chat-1' }
      )
    ).toBe('execute')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'readFile', params: { path: '' }, gesture: false },
        { nonce: 'n1', pinned: true, chatId: 'chat-1' }
      )
    ).toBe('reject')
  })

  it('gates ask with gesture, prompt cap, pinned status, and trust.askChatIds', () => {
    const trustedAsk = grantTrustedAskChat({}, 'chat-1')
    expect(hasTrustedAskChat(trustedAsk, 'chat-1')).toBe(true)

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'ask', params: { prompt: 'What is new?' }, gesture: false },
        { nonce: 'n1', pinned: true, chatId: 'chat-1', trust: trustedAsk }
      )
    ).toBe('reject')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'ask', params: { prompt: 'x'.repeat(MINIAPP_ASK_PROMPT_MAX + 1) }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-1', trust: trustedAsk }
      )
    ).toBe('reject')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'ask', params: { prompt: 'What is new?' }, gesture: true },
        { nonce: 'n1', pinned: false, chatId: 'chat-1', trust: trustedAsk }
      )
    ).toBe('confirm')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'ask', params: { prompt: 'What is new?' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-2', trust: trustedAsk }
      )
    ).toBe('confirm')

    expect(
      evaluateBridgeCall(
        { nonce: 'n1', method: 'ask', params: { prompt: 'What is new?' }, gesture: true },
        { nonce: 'n1', pinned: true, chatId: 'chat-1', trust: trustedAsk }
      )
    ).toBe('execute')
  })
})

describe('miniApps list helpers', () => {
  it('existingAppsForChat returns pinned apps linked to a chat sorted by recency', () => {
    const a = makeApp({ id: 'a', title: 'Older', chatId: 'c1', updatedAt: 100 })
    const b = makeApp({ id: 'b', title: 'Other chat', chatId: 'c2', updatedAt: 500 })
    const c = makeApp({ id: 'c', title: 'Newer', chatId: 'c1', updatedAt: 200, lastOpenedAt: 400 })

    expect(existingAppsForChat([a, b, c], 'c1').map((x) => x.id)).toEqual(['c', 'a'])
    expect(existingAppsForChat([a, b, c], 'missing')).toEqual([])
    expect(existingAppsForChat([a, b, c], null)).toEqual([])
  })

  it('sortMiniApps orders by most recently opened or updated, and filterMiniApps matches title or folder', () => {
    const a = makeApp({ id: 'a', title: 'Budget Calc', cwd: '/home/u/finance', updatedAt: 100, lastOpenedAt: 500 })
    const b = makeApp({ id: 'b', title: 'Alpha Logs', cwd: '/home/u/logs', updatedAt: 300, lastOpenedAt: null })
    const c = makeApp({ id: 'c', title: 'Beta Logs', cwd: null, updatedAt: 300, lastOpenedAt: null })

    expect(sortMiniApps([c, b, a]).map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(filterMiniApps([a, b, c], '').map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(filterMiniApps([a, b, c], 'budget').map((x) => x.id)).toEqual(['a'])
    expect(filterMiniApps([a, b, c], 'finance').map((x) => x.id)).toEqual(['a'])
    expect(filterMiniApps([a, b, c], 'logs').map((x) => x.id)).toEqual(['b', 'c'])
  })
})
