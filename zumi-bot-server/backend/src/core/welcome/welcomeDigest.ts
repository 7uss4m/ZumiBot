// The Welcome back card's contents, built from what the stores hold now: pure, so the rules are tested alone.
import type { ChatItem, ChatPr } from '@zumibot/shared/types'
import {
  WELCOME_COST_AGENTS,
  WELCOME_LINES_MAX,
  type WelcomeCost,
  type WelcomeDigest,
  type WelcomeLine,
  type WelcomeSection
} from '@zumibot/shared/welcomeBack'

export interface DigestChat {
  id: string
  title: string
  /** The agent's display name, or 'Room' for a group. */
  who: string
  replyAt?: number
  muted?: true
  /**
   * A workflow step's chat, an A→B asked chat or a Night Shift chat: the run, the asker or the report speaks for it.
   */
  sidecar: boolean
  pr?: Pick<ChatPr, 'number' | 'state'>
  /** The text of the error its last turn ended on; absent when it ended on a reply. */
  error?: string
}

export interface DigestInput {
  since: number
  until: number
  chats: DigestChat[]
  /** Waiting on the user now: approvals, questions and card questions (each chat once, from its oldest). */
  waiting: { chatId: string; since: number }[]
  /** chatId: the card's task chat, whose own line the card's stands for. */
  cardsDone: { id: string; text: string; at: number; by: string; chatId?: string }[]
  reports: { id: string; at: number }[]
  routineFailures: { routineId: string; name: string; chatId: string | null; at: number; error?: string }[]
  workflowFailures: { workflowId: string; name: string; runId: string; at: number; error?: string }[]
  cost: WelcomeCost
}

const ERROR_TEXT_MAX = 120

/**
 * The error a chat's last turn ended on, or undefined when it ended on a reply. A usage-limit stop is no failure: it
 * resumes by itself (usage-limit-waits.md).
 */
export function lastTurnError(items: readonly ChatItem[]): string | undefined {
  for (let n = items.length - 1; n >= 0; n--) {
    const it = items[n]
    if (it.type === 'assistant' || it.type === 'user') return undefined
    if (it.type === 'error') return it.limit ? undefined : it.text
  }
  return undefined
}

const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

const section = (lines: WelcomeLine[]): WelcomeSection => ({
  lines: lines.slice(0, WELCOME_LINES_MAX),
  more: Math.max(0, lines.length - WELCOME_LINES_MAX)
})

const prTag = (pr: DigestChat['pr']): string | undefined => (pr ? `PR #${pr.number} ${pr.state}` : undefined)

export function buildDigest(i: DigestInput): WelcomeDigest {
  const inside = (at: number | undefined): at is number => at !== undefined && at >= i.since && at <= i.until
  const byId = new Map(i.chats.map((c) => [c.id, c] as const))

  const waitingSince = new Map<string, number>()
  for (const w of i.waiting) {
    if (!byId.has(w.chatId)) continue
    waitingSince.set(w.chatId, Math.min(waitingSince.get(w.chatId) ?? Infinity, w.since))
  }
  const waiting: WelcomeLine[] = [...waitingSince]
    .sort((a, b) => a[1] - b[1])
    .map(([chatId, at]) => {
      const c = byId.get(chatId)!
      return { text: c.title, who: c.who, at, target: { kind: 'chat', chatId } }
    })

  // A chat that waits is told there, and a done card's task chat as the card: neither again as a chat.
  const cardChats = new Set(i.cardsDone.filter((c) => inside(c.at) && c.chatId !== undefined).map((c) => c.chatId!))
  const turned = i.chats.filter((c) => inside(c.replyAt) && !c.muted && !c.sidecar && !waitingSince.has(c.id) && !cardChats.has(c.id))
  const replied = turned.filter((c) => c.error === undefined)
  const errored = turned.filter((c) => c.error !== undefined)

  const shipped: WelcomeLine[] = [
    ...i.cardsDone
      .filter((c) => inside(c.at))
      .map((c): WelcomeLine => ({
        text: c.text,
        ...(c.by !== 'user' ? { who: c.by } : {}),
        tag: 'card done',
        at: c.at,
        target: { kind: 'card', todoId: c.id }
      })),
    ...i.reports
      .filter((r) => inside(r.at))
      .map((r): WelcomeLine => ({ text: 'Night Shift report', tag: 'ready', at: r.at, target: { kind: 'report', shiftId: r.id } })),
    ...replied.map((c): WelcomeLine => {
      const tag = prTag(c.pr)
      return { text: c.title, who: c.who, ...(tag ? { tag } : {}), at: c.replyAt!, target: { kind: 'chat', chatId: c.id } }
    })
  ].sort((a, b) => b.at - a.at)

  // A routine's failed run whose chat already shows its error is told once, as the routine's.
  const routineChats = new Set(i.routineFailures.filter((r) => inside(r.at) && r.chatId !== null).map((r) => r.chatId!))
  const failed: WelcomeLine[] = [
    ...errored
      .filter((c) => !routineChats.has(c.id))
      .map((c): WelcomeLine => ({
        text: c.title,
        who: c.who,
        tag: clip(c.error!, ERROR_TEXT_MAX),
        at: c.replyAt!,
        target: { kind: 'chat', chatId: c.id }
      })),
    ...i.routineFailures
      .filter((r) => inside(r.at))
      .map((r): WelcomeLine => ({
        text: r.name,
        who: 'Routine',
        ...(r.error ? { tag: clip(r.error, ERROR_TEXT_MAX) } : {}),
        at: r.at,
        target: { kind: 'routine', routineId: r.routineId, chatId: r.chatId }
      })),
    ...i.workflowFailures
      .filter((w) => inside(w.at))
      .map((w): WelcomeLine => ({
        text: w.name,
        who: 'Workflow',
        ...(w.error ? { tag: clip(w.error, ERROR_TEXT_MAX) } : {}),
        at: w.at,
        target: { kind: 'run', workflowId: w.workflowId, runId: w.runId }
      }))
  ].sort((a, b) => b.at - a.at)

  return {
    since: i.since,
    until: i.until,
    shipped: section(shipped),
    waiting: section(waiting),
    failed: section(failed),
    cost: { totalUsd: i.cost.totalUsd, agents: i.cost.agents.filter((a) => a.usd >= 0.005).slice(0, WELCOME_COST_AGENTS) }
  }
}
