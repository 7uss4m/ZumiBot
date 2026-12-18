import type { ChatConflict } from '@zumibot/shared/conflicts'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { chatCaps } from './agentEngine'
import { pauseControl } from './pause'
import { chatTitle } from './sidebarTree'

const TOOLTIP_FILES_MAX = 5
const REBASE_FILES_MAX = 10

export interface PauseButtonView {
  label: string
  disabled: boolean
  title: string
}

export interface ConflictItemView {
  conflict: ChatConflict
  otherTitle: string
  otherBranch: string | null
  countLabel: string
  files: string[]
  more: number
  mergeSuggestion: string
  mergeBranches: string | null
  mergeReason: string
  rebaseTargetId: string
  rebaseButtonLabel: string
  rebaseButtonTitle: string
  rebasePrompt: string
  rebaseDisabled: boolean
  rebaseDisabledReason: string | null
  pauseSelf: PauseButtonView
  pauseOther: PauseButtonView
}

export interface ConflictChipView {
  label: string
  shortLabel: string
  title: string
  items: ConflictItemView[]
}

const pluralFiles = (n: number, adjective?: string): string => {
  const noun = adjective ? `${adjective} file` : 'file'
  return `${n} ${n === 1 ? noun : `${noun}s`}`
}

function mergeBranchesLine(firstBranch: string | null, thenBranch: string | null): string | null {
  const first = firstBranch?.trim() || null
  const then = thenBranch?.trim() || null
  if (first && then) return `Branches: ${first}, then ${then}`
  const only = first ?? then
  return only ? `Branch: ${only}` : null
}

/** Pure check of whether a chat can be paused right now, with a disabled tooltip explaining why not. */
export function pauseAction(chat: ChatMeta | null, agents: readonly AgentSummary[], label: string, offline: boolean): PauseButtonView {
  if (offline) return { label, disabled: true, title: 'Not connected' }
  if (!chat) return { label, disabled: true, title: 'Chat is unavailable' }
  if (chat.asked !== undefined) return { label, disabled: true, title: 'Read-only asked chat' }
  if (chat.pause === 'pausing') return { label, disabled: true, title: 'Already pausing' }
  if (chat.pause === 'paused') return { label, disabled: true, title: 'Already paused' }
  if (!chat.inFlight) return { label, disabled: true, title: 'Not running' }
  if (chat.compacting === true || chat.group?.active.some((t) => t.compacting === true)) {
    return { label, disabled: true, title: 'Compacting context' }
  }
  const caps = chatCaps(chat, agents)
  if (pauseControl(chat, caps) === null) return { label, disabled: true, title: 'This engine cannot pause' }
  return { label, disabled: false, title: 'Pause after the current step finishes' }
}

/** Ready-made heads-up sent now so the second chat knows which files overlap and waits to rebase until the first merges. */
export function headsUpMessage(firstBranch: string | null, firstTitle: string, files: readonly string[], totalCount: number): string {
  const branch = firstBranch?.trim() || null
  const shown = files.slice(0, REBASE_FILES_MAX)
  const count = Math.max(totalCount, shown.length)
  const rest = count - shown.length
  const list = shown.join(', ') + (rest > 0 ? ` and ${rest} more` : '')
  const filesText = shown.length > 0 ? `${pluralFiles(count)}: ${list}` : pluralFiles(count)
  const about = branch ? `another chat working on branch ${branch}` : 'another chat'
  const onto = branch ?? 'it'
  return `Heads-up: "${firstTitle}", ${about}, also changes ${filesText}. "${firstTitle}" should merge first. Don't rebase yet; keep going, and avoid further edits to these files where you can. When I tell you it has merged, rebase this branch onto ${onto} and resolve the conflicts.`
}

/**
 * View model for the chat header's conflict chip and popover; null when this chat has no overlapping edits.
 * Keeps all formatting and button-enable rules out of `ConflictChip.tsx`.
 */
export function conflictChipView(
  chat: ChatMeta,
  conflicts: readonly ChatConflict[],
  allChats: readonly ChatMeta[],
  agents: readonly AgentSummary[],
  offline: boolean
): ConflictChipView | null {
  if (conflicts.length === 0) return null
  const byId = new Map(allChats.map((c) => [c.id, c]))
  const selfTitle = chatTitle(chat, agents)

  const items: ConflictItemView[] = conflicts.map((conflict) => {
    const other = byId.get(conflict.otherChatId) ?? null
    const otherTitle = other ? chatTitle(other, agents) : (conflict.otherBranch ?? conflict.otherChatId)
    const { order } = conflict
    const firstIsSelf = order.first === chat.id
    const firstTitle = firstIsSelf ? selfTitle : otherTitle
    const thenTitle = order.then === chat.id ? selfTitle : otherTitle
    const firstView = firstIsSelf ? 'this chat' : otherTitle
    const thenView = order.then === chat.id ? 'this chat' : otherTitle
    const mergeSuggestion = `Merge ${firstView} first, then have ${thenView} rebase on it`
    const mergeBranches = mergeBranchesLine(order.firstBranch, order.thenBranch)

    const targetChat = order.then === chat.id ? chat : other
    let rebaseDisabled = false
    let rebaseDisabledReason: string | null = null
    if (offline) {
      rebaseDisabled = true
      rebaseDisabledReason = 'Not connected'
    } else if (!targetChat) {
      rebaseDisabled = true
      rebaseDisabledReason = 'Chat is unavailable'
    } else if (targetChat.asked !== undefined) {
      rebaseDisabled = true
      rebaseDisabledReason = 'Read-only asked chat'
    }

    return {
      conflict,
      otherTitle,
      otherBranch: conflict.otherBranch,
      countLabel: pluralFiles(conflict.count, 'overlapping'),
      files: conflict.files,
      more: Math.max(0, conflict.count - conflict.files.length),
      mergeSuggestion,
      mergeBranches,
      mergeReason: order.reason,
      rebaseTargetId: order.then,
      rebaseButtonLabel: order.then === chat.id ? 'Send heads-up to this chat' : `Send heads-up to ${thenTitle}`,
      rebaseButtonTitle:
        rebaseDisabledReason ?? `Sends a message now: tells it which files overlap and to rebase after "${firstTitle}" merges`,
      rebasePrompt: headsUpMessage(order.firstBranch, firstTitle, conflict.files, conflict.count),
      rebaseDisabled,
      rebaseDisabledReason,
      pauseSelf: pauseAction(chat, agents, 'Pause this chat', offline),
      pauseOther: pauseAction(other, agents, `Pause ${otherTitle}`, offline)
    }
  })

  let total: number
  let label: string
  if (items.length === 1) {
    const only = items[0]!
    total = only.conflict.count
    label = `Conflict: ${pluralFiles(total)} with ${only.otherTitle}`
  } else {
    const unique = new Set<string>()
    let maxCount = 0
    for (const item of items) {
      for (const f of item.files) unique.add(f)
      if (item.conflict.count > maxCount) maxCount = item.conflict.count
    }
    total = Math.max(unique.size, maxCount)
    label = `Conflict: ${pluralFiles(total)} with ${items.length} chats`
  }
  const shortLabel = pluralFiles(total)

  // Start with the full label so hovering a narrow short-label chip still names the other chat(s).
  const tipLines = [
    label,
    ...items.map((item) => {
      const shown = item.files.slice(0, TOOLTIP_FILES_MAX)
      const rest = Math.max(0, item.conflict.count - shown.length)
      const suffix = rest > 0 ? `, +${rest} more` : ''
      return `${item.otherTitle}: ${shown.join(', ')}${suffix}`
    }),
    'Click for merge order or to pause a chat'
  ]

  return { label, shortLabel, title: tipLines.join('\n'), items }
}
