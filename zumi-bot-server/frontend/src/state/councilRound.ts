import type { ChatItem } from '@zumibot/shared/types'
import type { AgentItem } from './messageGroups'

export type CouncilStatus = 'working' | 'done' | 'failed' | 'stopped'

type ErrorItem = Extract<ChatItem, { type: 'error' }>
type NoticeItem = Extract<ChatItem, { type: 'notice' }>

/** One member's work in one phase: every item of its turn (tools, thinking, cards, the reply). */
export interface CouncilEntry {
  member: string
  phase: 'answer' | 'critique'
  status: CouncilStatus
  items: AgentItem[]
  waiting: boolean // a card of the entry (tool approval, question, plan, browser or vault) waits for the user
  error: ErrorItem | null // the error that failed the turn
}

export interface CouncilRoundView {
  round: string
  stage: 'answering' | 'critiquing' | 'final' | 'done' | 'stopped'
  entries: CouncilEntry[]
  final: Extract<ChatItem, { type: 'assistant' }> | null
  error: ErrorItem | null // the final call failed, or no member could answer
  notice: NoticeItem | null // the Stop or Pause that ended the round
  notes: (ErrorItem | NoticeItem)[] // round items that belong to no member entry (a member's error with nothing to tie it to)
}

const pending = (i: AgentItem): boolean =>
  (i.type === 'approval' && i.status === 'pending') ||
  (i.type === 'browser-action' && i.handoff.status === 'pending') ||
  (i.type === 'vault-approval' && i.request.status === 'pending') ||
  (i.type === 'screen-request' && i.request.status === 'pending') ||
  (i.type === 'tab-request' && i.request.status === 'pending') ||
  (i.type === 'input-request' && i.request.status === 'pending')

const isLive = (i: ChatItem): boolean => 'turn' in i && i.turn !== undefined

/**
 * Reads one council round's items (stamped `council.round`) into what the thread shows. Entries are keyed by member and
 * phase, not turn id: a turn's `turn` stamp is gone once it ends. `running`: the chat is running this round (only its
 * latest one can be). The stage between turns is inferred from the items alone, so only a running round has one: a round
 * with no final answer and no Stop notice that is not running was cut short (a crash or restart) and reads as stopped.
 * `members`: the room's members; while running, the round is not past answering until each has an answer entry (a member
 * that has not spoken yet has no items, so without this a quiet moment between turns would read as the final answer).
 * `active`: the members at work now (`group.active`). Streamed text is no item, so a member's turn can run a long while
 * with nothing stored: one with no entry in the current phase yet gets a working entry with no items.
 */
export function councilRound(
  round: string,
  items: readonly ChatItem[],
  running: boolean,
  members?: readonly string[],
  active: readonly string[] = []
): CouncilRoundView {
  const entries = new Map<string, CouncilEntry>()
  const turnMember = new Map<string, string>()
  let final: CouncilRoundView['final'] = null
  let error: ErrorItem | null = null
  let notice: NoticeItem | null = null
  const notes: CouncilRoundView['notes'] = []
  // The latest member item, for an error that kept neither an agent nor its turn id (see below).
  let last: { member: string; phase: 'answer' | 'critique' } | null = null

  const entry = (member: string, phase: 'answer' | 'critique'): CouncilEntry => {
    const key = `${phase}\0${member}`
    let e = entries.get(key)
    if (!e) {
      e = { member, phase, status: 'working', items: [], waiting: false, error: null }
      entries.set(key, e)
    }
    return e
  }

  for (const item of items) {
    const stamp = 'council' in item ? item.council : undefined
    if (stamp?.round !== round) continue
    if (item.type === 'notice' && (item.kind === 'stopped' || item.kind === 'userPaused')) {
      notice = item
    } else if (stamp.phase === 'final') {
      if (item.type === 'assistant') final = item
      else if (item.type === 'error') error = item
      else if (item.type === 'notice') notes.push(item)
    } else {
      const own = 'agent' in item ? item.agent : undefined
      // An error or notice has no author: its live turn id names the member, else the item right before it (a turn's items
      // are kept together when it ends). Where neither tells, it stays a note rather than fail the wrong member.
      const turn = 'turn' in item ? item.turn : undefined
      const prev = turn === undefined && item.type === 'error' && last?.phase === stamp.phase ? last.member : undefined
      const member = own ?? (turn === undefined ? prev : turnMember.get(turn))
      if (member === undefined) {
        if (item.type === 'error' || item.type === 'notice') notes.push(item)
        continue
      }
      if (own !== undefined) {
        last = { member: own, phase: stamp.phase }
        if (turn !== undefined) turnMember.set(turn, own)
      }
      const e = entry(member, stamp.phase)
      if (item.type === 'error') e.error = item
      else if (item.type !== 'notice' && item.type !== 'user') e.items.push(item) // a user item carries no stamp
    }
  }

  const list = [...entries.values()]
  for (const e of list) {
    e.waiting = e.items.some(pending)
    const reply = e.items.some((i) => i.type === 'assistant')
    const working = e.items.some(isLive)
    e.status = e.error ? 'failed' : working ? 'working' : reply ? 'done' : notice ? 'stopped' : 'working'
  }

  // Only while the round runs on: after a final answer, an error or a Stop nobody is at work for it.
  const atWork = running && !final && !error && !notice
  const phase = list.some((e) => e.phase === 'critique') ? 'critique' : 'answer'
  let started = false
  if (atWork) {
    for (const member of active) {
      if (list.some((e) => e.member === member && e.phase === phase)) continue
      list.push({ member, phase, status: 'working', items: [], waiting: false, error: null })
      started = true
    }
  }

  const answers = list.filter((e) => e.phase === 'answer')
  const critiques = list.filter((e) => e.phase === 'critique')
  const live = started || list.some((e) => e.items.some(isLive))
  let stage: CouncilRoundView['stage']
  if (final || error) stage = 'done'
  else if (notice || !running) stage = 'stopped'
  else if (live) stage = critiques.length > 0 ? 'critiquing' : 'answering'
  else if (list.length === 0) stage = 'answering'
  else if (critiques.length === 0 && members?.some((m) => !answers.some((e) => e.member === m))) stage = 'answering'
  // Every turn so far has ended. Every answering member critiques, so until each has a critique entry the next phase is
  // starting (no gap shows as the final answer); with fewer than two good answers the critique is skipped.
  else if (critiques.length > 0) stage = critiques.length >= answers.length ? 'final' : 'critiquing'
  else stage = answers.filter((e) => e.status === 'done').length >= 2 ? 'critiquing' : 'final'
  return { round, stage, entries: list, final, error, notice, notes }
}

const ended = (e: CouncilEntry): boolean => e.status !== 'working'

/** The panel header: "Answering 2/3" (members that ended their answer, of the room), "Critiquing 1/3", then the stage's own words. */
export function councilStageLabel(view: CouncilRoundView, total: number | undefined): string {
  if (view.stage === 'final') return 'Writing final answer'
  if (view.stage === 'done') return 'Done'
  if (view.stage === 'stopped') return 'Stopped'
  const phase = view.stage === 'answering' ? 'answer' : 'critique'
  const of = view.entries.filter((e) => e.phase === phase)
  // Every member with an answer entry critiques, so a member that left none (its answer failed unseen) is not waited for.
  const all = phase === 'answer' ? (total ?? of.length) : view.entries.filter((e) => e.phase === 'answer').length
  return `${view.stage === 'answering' ? 'Answering' : 'Critiquing'} ${of.filter(ended).length}/${all}`
}

/** A row's status text, or null to show none: once the round is done a status still reading working is only a turn that left nothing behind. */
export function entryStatusLabel(view: CouncilRoundView, entry: CouncilEntry): string | null {
  if (entry.status === 'done') return 'Done'
  if (entry.status === 'failed') return 'Failed'
  if (entry.status === 'stopped') return 'Stopped'
  if (view.stage === 'done') return null
  return view.stage === 'stopped' ? 'Stopped' : 'Working…'
}

/** Whether the panel is open: the reader's own toggle if any, else open until the final answer or error lands; a waiting card forces it open. */
export function panelOpen(view: CouncilRoundView, toggled: boolean | null): boolean {
  if (view.entries.some((e) => e.waiting)) return true
  return toggled ?? view.stage !== 'done'
}

/** What the Council chip and the new-room switch say a council room does. */
export const COUNCIL_CHIP_TEXT =
  'A council room: every message runs a round. Each member answers alone, they critique each other, and one final answer is written.'
