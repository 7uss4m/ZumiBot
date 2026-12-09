import { describe, expect, it, vi } from 'vitest'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import {
  buildMiniAppTrustGroups,
  createMiniAppPermissionsController,
  nextTrustAfterRevoke,
  runMiniAppDelete
} from '../src/state/miniAppPermissions'

function makeApp(overrides: Partial<PinnedMiniApp> = {}): PinnedMiniApp {
  return {
    id: 'app-1',
    title: 'Sales Board',
    format: 'html',
    code: '<div/>',
    chatId: 'c1',
    messageId: 'm1',
    cwd: '/work',
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    trust: {},
    ...overrides
  }
}

function makeChat(id: string, title: string, agentName = 'alice'): ChatMeta {
  return {
    id,
    agentName,
    sessionId: null,
    cwd: '/work',
    title,
    createdAt: 1000,
    updatedAt: 1000,
    inFlight: false
  }
}

describe('miniAppPermissions state module', () => {
  it('builds only non-empty trust groups with resolved labels and stable test metadata', () => {
    expect(buildMiniAppTrustGroups({}, [], [])).toEqual([])

    const groups = buildMiniAppTrustGroups(
      {
        sendPromptChatIds: ['c1', 'missing-chat'],
        askChatIds: ['c2'],
        runWorkflowIds: ['wf-1', 'wf-missing']
      },
      [makeChat('c1', 'Ops Chat'), makeChat('c2', '', 'bob')],
      [{ id: 'wf-1', name: 'Nightly Sync' }]
    )

    expect(groups).toEqual([
      {
        kind: 'chat',
        heading: 'Send prompt to chats',
        rows: [
          {
            key: 'chat:c1',
            kind: 'chat',
            targetId: 'c1',
            label: 'Ops Chat',
            rowTestId: 'miniapp-trust-chat-row',
            revokeTestId: 'miniapp-revoke-chat',
            attrName: 'data-chat-id'
          },
          {
            key: 'chat:missing-chat',
            kind: 'chat',
            targetId: 'missing-chat',
            label: 'missing-chat',
            rowTestId: 'miniapp-trust-chat-row',
            revokeTestId: 'miniapp-revoke-chat',
            attrName: 'data-chat-id'
          }
        ]
      },
      {
        kind: 'ask',
        heading: 'Ask agent in chats',
        rows: [
          {
            key: 'ask:c2',
            kind: 'ask',
            targetId: 'c2',
            label: 'bob',
            rowTestId: 'miniapp-trust-ask-row',
            revokeTestId: 'miniapp-revoke-ask',
            attrName: 'data-chat-id'
          }
        ]
      },
      {
        kind: 'workflow',
        heading: 'Run workflows',
        rows: [
          {
            key: 'workflow:wf-1',
            kind: 'workflow',
            targetId: 'wf-1',
            label: 'Nightly Sync',
            rowTestId: 'miniapp-trust-workflow-row',
            revokeTestId: 'miniapp-revoke-workflow',
            attrName: 'data-workflow-id'
          },
          {
            key: 'workflow:wf-missing',
            kind: 'workflow',
            targetId: 'wf-missing',
            label: 'wf-missing',
            rowTestId: 'miniapp-trust-workflow-row',
            revokeTestId: 'miniapp-revoke-workflow',
            attrName: 'data-workflow-id'
          }
        ]
      }
    ])
  })

  it('computes nextTrustAfterRevoke for chat, ask, and workflow targets', () => {
    const base = { sendPromptChatIds: ['c1', 'c2'], askChatIds: ['c1'], runWorkflowIds: ['wf-1'] }
    expect(nextTrustAfterRevoke(base, 'chat', 'c1')).toEqual({
      sendPromptChatIds: ['c2'],
      askChatIds: ['c1'],
      runWorkflowIds: ['wf-1']
    })
    expect(nextTrustAfterRevoke(base, 'ask', 'c1')).toEqual({
      sendPromptChatIds: ['c1', 'c2'],
      runWorkflowIds: ['wf-1']
    })
    expect(nextTrustAfterRevoke(base, 'workflow', 'wf-1')).toEqual({
      sendPromptChatIds: ['c1', 'c2'],
      askChatIds: ['c1']
    })
  })

  it('serializes trust revocation with busy state, prevents concurrent revokes, and reports errors', async () => {
    let resolveFirst!: (app: PinnedMiniApp) => void
    const updateTrust = vi.fn(
      () =>
        new Promise<PinnedMiniApp>((resolve) => {
          resolveFirst = resolve
        })
    )
    const onUpdated = vi.fn()
    const onError = vi.fn()
    const busyTrace: (string | null)[] = []

    const ctrl = createMiniAppPermissionsController({
      updateTrust,
      onUpdated,
      onError,
      onBusyChange: (k) => busyTrace.push(k)
    })

    const app = makeApp({ trust: { sendPromptChatIds: ['c1'], askChatIds: ['c1'] } })
    const p1 = ctrl.revoke(app, 'chat', 'c1')
    // Second revoke while first is in flight is ignored.
    const p2 = ctrl.revoke(app, 'ask', 'c1')
    expect(await p2).toBe(false)
    expect(updateTrust).toHaveBeenCalledTimes(1)
    expect(updateTrust).toHaveBeenCalledWith('app-1', { askChatIds: ['c1'] })
    expect(busyTrace).toEqual(['chat:c1'])

    const updated = makeApp({ trust: { askChatIds: ['c1'] } })
    resolveFirst(updated)
    expect(await p1).toBe(true)
    expect(onUpdated).toHaveBeenCalledWith(updated)
    expect(onError).not.toHaveBeenCalled()
    expect(busyTrace).toEqual(['chat:c1', null])

    // Error path still resets busyKey and reports error.
    const boom = new Error('network down')
    updateTrust.mockRejectedValueOnce(boom)
    expect(await ctrl.revoke(updated, 'ask', 'c1')).toBe(false)
    expect(onError).toHaveBeenCalledWith(boom)
    expect(busyTrace).toEqual(['chat:c1', null, 'ask:c1', null])
  })

  it('handles delete confirmation cancellation, success, and error cleanup', async () => {
    const remove = vi.fn(async () => undefined)
    const onDeleted = vi.fn()
    const onError = vi.fn()
    const onClose = vi.fn()
    const busyTrace: boolean[] = []
    const deps = { remove, onDeleted, onError, onClose, onBusyChange: (b: boolean) => busyTrace.push(b) }

    expect(await runMiniAppDelete(deps, 'app-1', 'cancel')).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(remove).not.toHaveBeenCalled()

    expect(await runMiniAppDelete(deps, 'app-1', 'delete')).toBe(true)
    expect(remove).toHaveBeenCalledWith('app-1')
    expect(onDeleted).toHaveBeenCalledTimes(1)
    expect(busyTrace).toEqual([true])

    const err = new Error('delete failed')
    remove.mockRejectedValueOnce(err)
    expect(await runMiniAppDelete(deps, 'app-1', 'delete')).toBe(false)
    expect(onError).toHaveBeenCalledWith(err)
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(busyTrace).toEqual([true, true, false])
  })
})
