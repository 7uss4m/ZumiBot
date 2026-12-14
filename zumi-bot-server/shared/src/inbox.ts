import type { ShiftCard, ShiftOutcome, ShiftSummary } from './nightShift'
import type { Step, Visit } from './workflows'

/** A workflow Notify step's message, kept in the Inbox. */
export interface WorkflowMessage {
  id: string // the Notify visit's id, so a second add of the same visit is a no-op
  workflowId: string
  workflowName: string
  runId: string
  stepName: string
  title: string
  body?: string
  at: number // when the step fired
  archivedAt?: number
  deletedAt?: number // tombstone; title/body are emptied once STRIP_AFTER_MS passed
  updatedAt: number // bumped by archive, unarchive, delete, restore: sync's per-message winner
}

export interface WorkflowMessagesFile {
  v: 1
  seenAt: number
  messages: WorkflowMessage[]
}

/** A shift's card as the report lists it, with what the board says of it now, read when the list is built. */
export type ShiftReportCard = ShiftCard & {
  title?: string // the card's title; absent when the card is gone
  removed?: true // the card was removed since the shift (or its tombstone is gone)
  done?: true // the card is Done: the board's page of done cards may no longer hold it
  // A hub's report read on a paired server (docs/architecture/hub.md): the card's outcome now, read where its chats are.
  outcome?: ShiftOutcome
}

/** A filed Night Shift report in the Messages stream (docs/architecture/night-shift.md); its id is the shift's. */
export interface ShiftReportEntry {
  kind: 'shift'
  id: string
  at: number // when it was filed
  title: string // "Night Shift · Fri 28 Nov"
  headline: string
  summary: ShiftSummary
  costUsd: number
  cards: ShiftReportCard[]
  autopilot?: AutopilotShiftLine[] // Autopilot runs this shift started, as they stand now (autopilot.md)
  hub?: string // the hub's label, on a paired server: its chats are the hub's, so none opens here
  archivedAt?: number
  deletedAt?: number
}

/** One Autopilot run a shift started, read when the list is built: its title and where it stands. */
export interface AutopilotShiftLine {
  runId: string
  chatId: string // the run's starting chat, where its report card is
  title: string
  headline: string
}

/** What the list RPC returns: tombstones left out. `reports` is absent on a server without Night Shift. */
export interface InboxMessages {
  messages: WorkflowMessage[]
  seenAt: number
  reports?: ShiftReportEntry[]
}

export type NewWorkflowMessage = Omit<WorkflowMessage, 'archivedAt' | 'deletedAt' | 'updatedAt'>

export const INBOX_KEPT = 500
// Sync never deletes, so a tombstone must outlive any machine that still holds the message.
export const TOMBSTONE_KEEP_MS = 365 * 86_400_000
export const UNDO_MS = 6_000
export const STRIP_AFTER_MS = 60_000 // server-side slack over the 6 s toast

/** Strips old tombstones' text, drops very old ones, and keeps the newest INBOX_KEPT live messages. */
export function pruneMessages(f: WorkflowMessagesFile, now: number): WorkflowMessagesFile {
  const live = f.messages.filter((m) => m.deletedAt === undefined)
  // Stable: ties on `at` keep their stored order.
  const newest = new Set(
    live
      .map((m, i) => ({ m, i }))
      .sort((a, b) => b.m.at - a.m.at || a.i - b.i)
      .slice(0, INBOX_KEPT)
      .map((x) => x.m)
  )
  const messages: WorkflowMessage[] = []
  for (const m of f.messages) {
    if (m.deletedAt === undefined) {
      if (newest.has(m)) messages.push(m)
      continue
    }
    const age = now - m.deletedAt
    if (age > TOMBSTONE_KEEP_MS) continue
    if (age > STRIP_AFTER_MS) {
      const { body: _body, ...rest } = m
      messages.push({ ...rest, title: '' })
    } else messages.push(m)
  }
  return { ...f, messages }
}

export function isNewMessage(m: WorkflowMessage, seenAt: number): boolean {
  return m.at > seenAt && m.archivedAt === undefined && m.deletedAt === undefined
}

export function isNewReportEntry(r: Pick<ShiftReportEntry, 'at' | 'archivedAt' | 'deletedAt'>, seenAt: number): boolean {
  return r.at > seenAt && r.archivedAt === undefined && r.deletedAt === undefined
}

/** A run's Approval waiting for the user, with the step as the run's snapshot has it. */
export interface WorkflowApproval {
  workflowId: string
  workflowName: string
  runId: string
  visit: Visit // the waiting Approval visit only
  step: Extract<Step, { kind: 'approval' }>
}
