import { isArchived } from '@zumibot/shared/archive'
import { engineOfAgent, withChatEngine } from '@zumibot/shared/engine'
import type { MiniAppRefresh, MiniAppRefreshEvery, MiniAppTrust } from '@zumibot/shared/miniApps'
import { isGroup, type AgentSummary, type ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'

export const MINIAPP_REFRESH_CHOICES: readonly { value: MiniAppRefreshEvery | null; label: string; shortLabel: string }[] = [
  { value: null, label: 'Off', shortLabel: 'Off' },
  { value: '15m', label: 'Every 15 min', shortLabel: '15 min' },
  { value: '1h', label: 'Every 1 h', shortLabel: '1 h' },
  { value: '6h', label: 'Every 6 h', shortLabel: '6 h' },
  { value: 'daily', label: 'Daily', shortLabel: 'daily' }
]

/** Formats a data feed `updatedAt` epoch timestamp as a short relative label (e.g. `"Updated 5 min ago"`). */
export function formatUpdatedAgo(updatedAt: number | null | undefined, now: number = Date.now()): string | null {
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null
  const diffMs = Math.max(0, now - updatedAt)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return 'Updated just now'
  if (mins < 60) return `Updated ${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `Updated ${hrs} hr ago`
  const days = Math.floor(hrs / 24)
  return `Updated ${days} ${days === 1 ? 'day' : 'days'} ago`
}

/** Short label for the Refresh… header button. */
export function refreshButtonLabel(refresh: MiniAppRefresh | undefined): string {
  if (!refresh) return 'Refresh…'
  const match = MINIAPP_REFRESH_CHOICES.find((c) => c.value === refresh.every)
  return match ? `Refresh: ${match.shortLabel}` : 'Refresh…'
}

/** True when the app's source chat exists and can run a quiet single-agent Claude refresh routine. */
export function canConfigureRefresh(
  chatId: string | null,
  chats: readonly ChatMeta[],
  agents: readonly Pick<AgentSummary, 'name' | 'provider'>[] = []
): boolean {
  if (!chatId) return false
  const chat = chats.find((c) => c.id === chatId)
  if (!chat) return false
  if (isArchived(chat) || chat.asked || isGroup(chat)) return false
  const agentEngine = engineOfAgent(agents.find((a) => a.name === chat.agentName))
  if (withChatEngine(chat, agentEngine) !== 'claude') return false
  return true
}

/** Clamps a dropdown menu anchor inside the viewport horizontally. */
export function computeMenuPosition(
  rect: { right: number; bottom: number; top: number },
  viewportWidth: number,
  menuWidth: number
): { left: number; top: number; above: number } {
  const left = Math.max(8, Math.min(rect.right - menuWidth, viewportWidth - menuWidth - 8))
  return { left, top: rect.bottom + 4, above: rect.top - 4 }
}

export function chatLabelFor(chatId: string, chats: readonly Pick<ChatMeta, 'id' | 'title' | 'agentName'>[]): string {
  const c = chats.find((item) => item.id === chatId)
  return c ? c.title || c.agentName || chatId : chatId
}

export function workflowLabelFor(workflowId: string, workflows: readonly Pick<Workflow, 'id' | 'name'>[]): string {
  return workflows.find((w) => w.id === workflowId)?.name ?? workflowId
}

export function hasAnyTrust(trust: MiniAppTrust): boolean {
  return (trust.sendPromptChatIds?.length ?? 0) > 0 || (trust.askChatIds?.length ?? 0) > 0 || (trust.runWorkflowIds?.length ?? 0) > 0
}

export function normalizeRenameTitle(nextTitle: string, currentTitle: string): string | null {
  const trimmed = nextTitle.trim()
  if (!trimmed || trimmed === currentTitle) return null
  return trimmed
}

export function miniAppEmptyState(requestedId: string | null, hasAnyApps: boolean): { title: string; body: string } {
  if (requestedId !== null) {
    return { title: 'Mini-App not found', body: 'This Mini-App may have been deleted.' }
  }
  if (hasAnyApps) {
    return {
      title: 'Select a Mini-App',
      body: 'Choose a pinned Mini-App from the sidebar to run it full-screen, manage permissions, or inspect its source.'
    }
  }
  return {
    title: 'No pinned Mini-Apps yet',
    body: 'Ask any agent to build an interactive dashboard, form, or calculator, then click Pin to save it here.'
  }
}
