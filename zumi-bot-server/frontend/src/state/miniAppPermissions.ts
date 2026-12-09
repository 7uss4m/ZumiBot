import {
  revokeTrustedAskChat,
  revokeTrustedChat,
  revokeTrustedWorkflow,
  type MiniAppTrust,
  type PinnedMiniApp
} from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import { chatLabelFor, workflowLabelFor } from './miniAppView'

export type MiniAppTrustKind = 'chat' | 'ask' | 'workflow'

export interface MiniAppTrustRow {
  key: string
  kind: MiniAppTrustKind
  targetId: string
  label: string
  rowTestId: string
  revokeTestId: string
  attrName: 'data-chat-id' | 'data-workflow-id'
}

export interface MiniAppTrustGroup {
  kind: MiniAppTrustKind
  heading: string
  rows: MiniAppTrustRow[]
}

/** Builds grouped, labeled pre-trusted targets for the Mini-App Permissions modal (empty groups omitted). */
export function buildMiniAppTrustGroups(
  trust: MiniAppTrust,
  chats: readonly Pick<ChatMeta, 'id' | 'title' | 'agentName'>[],
  workflows: readonly Pick<Workflow, 'id' | 'name'>[]
): MiniAppTrustGroup[] {
  const groups: MiniAppTrustGroup[] = []

  const sendChats = trust.sendPromptChatIds ?? []
  if (sendChats.length > 0) {
    groups.push({
      kind: 'chat',
      heading: 'Send prompt to chats',
      rows: sendChats.map((chatId) => ({
        key: `chat:${chatId}`,
        kind: 'chat',
        targetId: chatId,
        label: chatLabelFor(chatId, chats),
        rowTestId: 'miniapp-trust-chat-row',
        revokeTestId: 'miniapp-revoke-chat',
        attrName: 'data-chat-id'
      }))
    })
  }

  const askChats = trust.askChatIds ?? []
  if (askChats.length > 0) {
    groups.push({
      kind: 'ask',
      heading: 'Ask agent in chats',
      rows: askChats.map((chatId) => ({
        key: `ask:${chatId}`,
        kind: 'ask',
        targetId: chatId,
        label: chatLabelFor(chatId, chats),
        rowTestId: 'miniapp-trust-ask-row',
        revokeTestId: 'miniapp-revoke-ask',
        attrName: 'data-chat-id'
      }))
    })
  }

  const runWorkflows = trust.runWorkflowIds ?? []
  if (runWorkflows.length > 0) {
    groups.push({
      kind: 'workflow',
      heading: 'Run workflows',
      rows: runWorkflows.map((workflowId) => ({
        key: `workflow:${workflowId}`,
        kind: 'workflow',
        targetId: workflowId,
        label: workflowLabelFor(workflowId, workflows),
        rowTestId: 'miniapp-trust-workflow-row',
        revokeTestId: 'miniapp-revoke-workflow',
        attrName: 'data-workflow-id'
      }))
    })
  }

  return groups
}

/** Computes the next `MiniAppTrust` object after revoking a single target of `kind`. */
export function nextTrustAfterRevoke(trust: MiniAppTrust, kind: MiniAppTrustKind, targetId: string): MiniAppTrust {
  switch (kind) {
    case 'chat':
      return revokeTrustedChat(trust, targetId)
    case 'ask':
      return revokeTrustedAskChat(trust, targetId)
    case 'workflow':
      return revokeTrustedWorkflow(trust, targetId)
  }
}

export interface MiniAppPermissionsControllerDeps {
  updateTrust(appId: string, trust: MiniAppTrust): Promise<PinnedMiniApp>
  onUpdated(app: PinnedMiniApp): void
  onError(err: unknown): void
  onBusyChange(key: string | null): void
}

/** Serializes trust-revocation RPCs so concurrent clicks cannot race or clobber each other. */
export function createMiniAppPermissionsController(d: MiniAppPermissionsControllerDeps) {
  let busyKey: string | null = null

  return {
    async revoke(app: PinnedMiniApp, kind: MiniAppTrustKind, targetId: string): Promise<boolean> {
      if (busyKey !== null) return false
      const key = `${kind}:${targetId}`
      busyKey = key
      d.onBusyChange(key)
      try {
        const nextTrust = nextTrustAfterRevoke(app.trust, kind, targetId)
        d.onUpdated(await d.updateTrust(app.id, nextTrust))
        return true
      } catch (err) {
        d.onError(err)
        return false
      } finally {
        busyKey = null
        d.onBusyChange(null)
      }
    }
  }
}

export interface MiniAppDeleteDeps {
  remove(appId: string): Promise<void>
  onDeleted(): void
  onError(err: unknown): void
  onClose(): void
  onBusyChange(busy: boolean): void
}

/** Handles the Delete Mini-App confirmation choice, managing busy state and error cleanup. */
export async function runMiniAppDelete(d: MiniAppDeleteDeps, appId: string, choice: string | null): Promise<boolean> {
  if (choice !== 'delete') {
    d.onClose()
    return false
  }
  d.onBusyChange(true)
  try {
    await d.remove(appId)
    d.onDeleted()
    return true
  } catch (err) {
    d.onBusyChange(false)
    d.onError(err)
    d.onClose()
    return false
  }
}
