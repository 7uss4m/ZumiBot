import { isAskTool } from './agentAsk'
import { restorePlan, type RestorePlan, type RestoreRefusal } from './fileRestore'
import type { ChangedFile, ChangeStep, ChatFileList } from './files'
import type { ChatItem } from './types'

export interface ReplyTurn {
  endItemId: string
  agent?: string
  anchorIndex: number
  endIndex: number
  /** The turn's last assistant message, where its Revert action shows (the end item itself when it has none). */
  replyItemId: string
}

export interface RevertRow {
  path: string
  shown: string
  agent?: string
  plan: RestorePlan | null
  refused?: RestoreRefusal
  fromId: string
  toId: string
}

export interface RevertPlan {
  rows: RevertRow[]
  laterReplies: number
  ranCommands: boolean
  askedAgents: string[]
}

export type RevertPreviewRow = RevertRow & { status: 'revert' | 'trash' | 'skip'; reason?: string }

export interface RevertPreview {
  rows: RevertPreviewRow[]
  laterReplies: number
  ranCommands: boolean
  askedAgents: string[]
}

export interface RevertResult {
  written: number
  trashed: number
  skipped: { path: string; reason: string }[]
}

export type ReplyRevertState = 'none' | 'revert' | 'revertToHere' | 'reverted'

// User messages and notices belong to no agent turn, so skipping them keeps an earlier revert notice out of the next turn's anchor.
const isAgentItem = (item: ChatItem): boolean => item.type !== 'user' && item.type !== 'notice'
const isRevertedNotice = (item: ChatItem | undefined): boolean => item?.type === 'notice' && item.kind === 'reverted'
const itemAgent = (item: ChatItem): string | undefined => ('agent' in item ? item.agent : undefined)
const turnAgent = (item: ChatItem): string | undefined => item.end?.agent ?? itemAgent(item)

// Tools that can change files without a recorded FileChange: shell commands (every engine maps its own to `Bash`), notebook
// edits, an ACP tool ZumiBot could not classify, and an ACP move or delete (what they did may not be recorded).
const UNTRACKED_WRITERS = new Set(['Bash', 'NotebookEdit', 'MultiEdit', 'AcpCall'])
function changesUntracked(it: Extract<ChatItem, { type: 'tool' }>): boolean {
  if (UNTRACKED_WRITERS.has(it.name)) return true
  if (it.name !== 'AcpEdit' || typeof it.input !== 'object' || it.input === null) return false
  const marks = it.input as { move?: unknown; delete?: unknown }
  return marks.move === true || marks.delete === true
}

function indexItems(items: readonly ChatItem[]): Map<string, number> {
  const byId = new Map<string, number>()
  for (let i = 0; i < items.length; i++) {
    if (!byId.has(items[i].id)) byId.set(items[i].id, i)
  }
  return byId
}

/**
 * One entry per agent turn. A turn ends at its `end`-stamped item; a turn that recorded none (stopped, failed, or an engine
 * that reports no session points) ends at that agent's last item before the next message the user sent (a steered one sits
 * inside the turn), or at the chat's last item. Its anchor is that agent's first item after its previous turn.
 */
export function replyTurns(items: readonly ChatItem[]): ReplyTurn[] {
  const turns: ReplyTurn[] = []
  const lastEnd = new Map<string | undefined, number>()
  const open = new Map<string | undefined, number>() // an agent's latest item not yet in a closed turn
  const close = (agent: string | undefined, i: number): void => {
    const start = (lastEnd.get(agent) ?? -1) + 1
    let anchorIndex = i
    let replyItemId = items[i].id
    let anchored = false
    for (let j = start; j <= i; j++) {
      if (!isAgentItem(items[j]) || itemAgent(items[j]) !== agent) continue
      if (!anchored) {
        anchorIndex = j
        anchored = true
      }
      if (items[j].type === 'assistant') replyItemId = items[j].id
    }
    lastEnd.set(agent, i)
    open.delete(agent)
    turns.push({ endItemId: items[i].id, ...(agent !== undefined ? { agent } : {}), anchorIndex, endIndex: i, replyItemId })
  }
  const closeOpen = (): void => {
    for (const [agent, i] of [...open]) close(agent, i)
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.type === 'user' && !item.steered) {
      closeOpen()
      continue
    }
    if (item.end !== undefined) {
      close(turnAgent(item), i)
      continue
    }
    if (isAgentItem(item)) open.set(itemAgent(item), i)
  }
  closeOpen()
  return turns.sort((x, y) => x.endIndex - y.endIndex)
}

function turnChangedFiles(
  turn: ReplyTurn,
  items: readonly ChatItem[],
  files: ChatFileList,
  itemIndex: Map<string, number>,
  minIndex = turn.anchorIndex
): { file: ChangedFile; first: ChangeStep }[] {
  const lo = Math.max(turn.anchorIndex, minIndex)
  const out: { file: ChangedFile; first: ChangeStep }[] = []
  for (const file of files.changed) {
    const first = file.changes.find((step) => {
      const idx = itemIndex.get(step.itemId)
      return idx !== undefined && idx >= lo && idx <= turn.endIndex && !isRevertedNotice(items[idx]) && step.agent === turn.agent
    })
    if (first) out.push({ file, first })
  }
  return out
}

/**
 * Pure plan for reverting every file changed at or after a reply's anchor (`fromItemId` = turn's `endItemId`, or `'*'`
 * for before all changes). Returns null when `fromItemId` names no turn.
 */
export function revertPlan(items: readonly ChatItem[], files: ChatFileList, fromItemId: string): RevertPlan | null {
  const turns = replyTurns(items)
  let anchor = 0
  let turn: ReplyTurn | null = null
  if (fromItemId !== '*') {
    turn = turns.find((t) => t.endItemId === fromItemId) ?? null
    if (!turn) return null
    anchor = turn.anchorIndex
  }

  const itemIndex = indexItems(items)
  const rows: RevertRow[] = []
  for (const file of files.changed) {
    if (file.changes.length === 0) continue
    // Ignore revert notices as a starting step so reverting a later turn never un-reverts an earlier manual restore.
    const fromStep = file.changes.find((step) => {
      const idx = itemIndex.get(step.itemId)
      return idx !== undefined && idx >= anchor && !isRevertedNotice(items[idx])
    })
    if (!fromStep) continue
    const toStep = file.changes[file.changes.length - 1]
    const res = restorePlan(file, fromStep.id, toStep.id)
    rows.push({
      path: file.path,
      shown: file.shown,
      ...(fromStep.agent !== undefined ? { agent: fromStep.agent } : {}),
      ...('refused' in res ? { plan: null, refused: res.refused } : { plan: res }),
      fromId: fromStep.id,
      toId: toStep.id
    })
  }

  const laterReplies = turn
    ? turns.filter((t) => t.endIndex > turn.endIndex && turnChangedFiles(t, items, files, itemIndex, anchor).length > 0).length
    : 0

  let ranCommands = false
  const askedAgents: string[] = []
  const askedSeen = new Set<string>()
  for (let i = anchor; i < items.length; i++) {
    const it = items[i]
    if (it.type !== 'tool') continue
    if (!it.blocked && changesUntracked(it)) ranCommands = true
    if (isAskTool(it.name) && typeof it.input === 'object' && it.input !== null) {
      const target = (it.input as Record<string, unknown>).agent
      if (typeof target === 'string' && target !== '' && !askedSeen.has(target)) {
        askedSeen.add(target)
        askedAgents.push(target)
      }
    }
  }

  return { rows, laterReplies, ranCommands, askedAgents }
}

/**
 * Button state for every loaded reply in one pass (the list redraws on every streamed item, so a per-reply rescan of
 * the whole chat would grow with the square of its length). `partial`: older items are still on the server, so each
 * agent's first loaded reply is left out: its start may sit on a page not loaded yet.
 */
export function replyRevertStates(
  items: readonly ChatItem[],
  files: ChatFileList,
  opts: { partial?: boolean } = {}
): Map<string, ReplyRevertState> {
  const turns = replyTurns(items)
  const itemIndex = indexItems(items)
  const own = turns.map((t) => turnChangedFiles(t, items, files, itemIndex))
  // The latest item index of each turn's own changes, so "a later reply changed files after this one began" is one compare.
  const lastOwn = turns.map((t, j) => {
    let max = -1
    for (const { file } of own[j]) {
      for (const step of file.changes) {
        const idx = itemIndex.get(step.itemId)
        if (idx === undefined || idx < t.anchorIndex || idx > t.endIndex || step.agent !== t.agent || isRevertedNotice(items[idx])) continue
        if (idx > max) max = idx
      }
    }
    return max
  })
  const states = new Map<string, ReplyRevertState>()
  const seen = new Set<string | undefined>()
  turns.forEach((turn, i) => {
    const first = !seen.has(turn.agent)
    seen.add(turn.agent)
    if (opts.partial && first) return
    states.set(turn.endItemId, stateOf(turn, i))
  })
  return states

  function stateOf(turn: ReplyTurn, i: number): ReplyRevertState {
    const mine = own[i]
    if (mine.length === 0) return 'none'
    const allReverted = mine.every(({ file, first }) => {
      const last = file.changes[file.changes.length - 1]
      const lastIdx = itemIndex.get(last.itemId)
      if (lastIdx === undefined || !isRevertedNotice(items[lastIdx])) return false
      if (first.before !== null) return last.after === first.before
      return first.op === 'create' && last.after === null && last.why?.after === 'deleted'
    })
    if (allReverted) return 'reverted'
    const hasLater = turns.some((t, j) => t.endIndex > turn.endIndex && own[j].length > 0 && lastOwn[j] >= turn.anchorIndex)
    return hasLater ? 'revertToHere' : 'revert'
  }
}

/** Each turn's state keyed by the message that shows its Revert action, with the turn's `endItemId` to revert from. */
export function replyRevertTargets(
  items: readonly ChatItem[],
  files: ChatFileList,
  opts: { partial?: boolean } = {}
): Map<string, { endItemId: string; state: ReplyRevertState }> {
  const states = replyRevertStates(items, files, opts)
  const out = new Map<string, { endItemId: string; state: ReplyRevertState }>()
  for (const t of replyTurns(items)) {
    const state = states.get(t.endItemId)
    if (state !== undefined) out.set(t.replyItemId, { endItemId: t.endItemId, state })
  }
  return out
}

/** Button state for one turn, named by its end item. */
export function replyRevertState(items: readonly ChatItem[], files: ChatFileList, endItemId: string): ReplyRevertState {
  return replyRevertStates(items, files).get(endItemId) ?? 'none'
}

/** One-line note prepended to an agent's next turn when the user reverted files since its last reply. */
export function revertNote(items: readonly ChatItem[], agent?: string): string | null {
  // After this agent's last turn, stamped or not, so a turn that recorded no end does not hear the same note again.
  const mine = replyTurns(items).filter((t) => t.agent === agent)
  const start = mine.length > 0 ? mine[mine.length - 1].endIndex + 1 : 0
  const paths: string[] = []
  const seen = new Set<string>()
  for (let i = start; i < items.length; i++) {
    const it = items[i]
    if (it.type !== 'notice' || it.kind !== 'reverted' || !it.shown) continue
    for (const p of it.shown) {
      if (!seen.has(p)) {
        seen.add(p)
        paths.push(p)
      }
    }
  }
  if (paths.length === 0) return null
  return `The user reverted these files since your last reply; read them again before editing: ${paths.join(', ')}.`
}
