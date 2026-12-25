import { isPrivateChat } from '@zumibot/shared/privateChat'
import { isAsked } from '@zumibot/shared/agentAsk'
import { isArchived } from '@zumibot/shared/archive'
import type { Engine } from '@zumibot/shared/engine'
import type { TurnEnd } from '@zumibot/shared/notify'
import {
  REMEMBER_IDLE_MS,
  REMEMBER_INPUT_CHARS,
  REMEMBER_PARALLEL,
  REMEMBER_PER_CHAT,
  REMEMBER_SEED_WINDOW_MS,
  REMEMBER_TOTAL,
  type LooseEnd
} from '@zumibot/shared/remembering'
import { isGroup, type ChatItem, type ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ackMessage } from '../chat/acknowledge'
import { agentAllowKey } from '../chat/controlProtocol'
import { typedByUser } from '../coach/coachGate'
import { isEmbedChat } from '../embeds/embedChats'
import type { WatchService } from '../routines/watchService'
import type { ApprovalStore } from '../store/approvalStore'
import type { ChatStore } from '../store/chatStore'
import type { RunCost } from '../usage/runCost'
import type { NoteInput, NoteMessage } from './noteTakerCall'
import type { RememberingStore } from './rememberingStore'

export interface NoteSkipContext {
  enabled: boolean
  engine: Engine
  isolation: string
  hasWebSearch: boolean
  hasWebFetch: boolean
  chatCount: number
  totalCount: number
  overBudget: boolean
  routineChat?: boolean
  nightShift?: boolean
  allFailedOrStopped?: boolean
}

export interface NoteTakerDeps {
  store: RememberingStore
  chats: Pick<ChatStore, 'list' | 'get' | 'loadItems'>
  approvals: Pick<ApprovalStore, 'has'>
  watches: Pick<WatchService, 'createRemembered' | 'rememberedOf' | 'subjectsOf'>
  usage: { recordModerator(chatId: string, cost: RunCost, id: string | null, at: number): void }
  engineOf(agent: string): Promise<Engine>
  isolationOf(agent: string): string
  isRoutineChat?(chatId: string): boolean | Promise<boolean>
  isNightShift?(chatId: string): boolean
  timeZone?(): Promise<string>
  call(o: {
    chatId: string
    input: NoteInput
    signal: AbortSignal
    onCost(cost: RunCost, id: string | null): void
  }): Promise<LooseEnd | null>
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
  /** Quiet time before a chat is read; defaults to REMEMBER_IDLE_MS (a test hook shortens it). */
  idleMs?: number
}

interface QueueJob {
  chatId: string
  seededWindowStart: number | null
}

const MIN_REPLY_TAIL_CHARS = 400

/** Structural chat types the note-taker never reads (cheap check without loading items or approvals). */
function metaSkip(meta: ChatMeta, agent: string): string | null {
  if (isPrivateChat(meta)) return 'private'
  if (isGroup(meta)) return 'room'
  if (isArchived(meta)) return 'archived'
  if (isAsked(meta)) return 'asked'
  if (isEmbedChat(meta)) return 'embed'
  if (meta.task !== undefined || meta.cardComments !== undefined || meta.attempt !== undefined) return 'task'
  if (meta.workflow !== undefined || meta.workflowTest !== undefined) return 'workflow'
  if (meta.autopilot !== undefined) return 'autopilot'
  if (agent === ZUMI_BOT_NAME || meta.agentName === ZUMI_BOT_NAME) return 'zumi-bot'
  if (!agent) return 'no-agent'
  return null
}

/** Pure skip gate for the note-taker; returns a short reason code to skip, or null to proceed. */
export function noteSkip(meta: ChatMeta, agent: string, ctx: NoteSkipContext): string | null {
  if (!ctx.enabled) return 'off'
  const structural = metaSkip(meta, agent)
  if (structural) return structural
  if (ctx.routineChat === true) return 'routine'
  if (ctx.nightShift === true) return 'night-shift'
  if (ctx.engine !== 'claude') return 'engine'
  if (ctx.isolation !== 'off') return 'sandboxed'
  if (!ctx.hasWebSearch || !ctx.hasWebFetch) return 'no-web'
  if (ctx.chatCount >= REMEMBER_PER_CHAT) return 'per-chat-cap'
  if (ctx.totalCount >= REMEMBER_TOTAL) return 'total-cap'
  if (ctx.overBudget) return 'over-budget'
  if (ctx.allFailedOrStopped === true) return 'stretch-failed'
  return null
}

/** True when no turn in the stretch produced a clean assistant reply without an error or stopped/interrupted notice. */
export function stretchAllFailedOrStopped(items: readonly ChatItem[]): boolean {
  const turns: ChatItem[][] = []
  let current: ChatItem[] = []
  for (const item of items) {
    if (item.type === 'user') {
      if (current.length > 0) turns.push(current)
      current = [item]
    } else {
      current.push(item)
    }
  }
  if (current.length > 0) turns.push(current)
  if (turns.length === 0) return true
  for (const turn of turns) {
    const failedOrStopped = turn.some(
      (i) => i.type === 'error' || (i.type === 'notice' && (i.kind === 'stopped' || i.kind === 'interrupted'))
    )
    const hasReply = turn.some((i) => i.type === 'assistant' && i.text.trim() !== '')
    if (!failedOrStopped && hasReply) return false
  }
  return true
}

const charLen = (s: string): number => [...s].length

const tail = (text: string, max: number): string => {
  if (max <= 0) return ''
  const chars = [...text]
  if (chars.length <= max) return text
  if (max === 1) return chars[chars.length - 1]
  return '…' + chars.slice(chars.length - (max - 1)).join('')
}

/**
 * Extracts user-typed messages and assistant replies oldest-first, trimming each reply to its tail
 * and keeping the newest messages so the combined text fits within `maxChars`.
 */
export function buildNoteMessages(items: readonly ChatItem[], maxChars = REMEMBER_INPUT_CHARS): NoteMessage[] {
  const raw: NoteMessage[] = []
  for (const item of items) {
    if (typedByUser(item)) {
      const text = ackMessage(item).trim()
      if (text !== '') raw.push({ role: 'user', id: item.id, text })
    } else if (item.type === 'assistant') {
      const text = item.text.trim()
      if (text === '') continue
      const prev = raw[raw.length - 1]
      if (prev && prev.role === 'assistant') prev.text = `${prev.text}\n\n${text}`
      else raw.push({ role: 'assistant', text })
    }
  }
  if (raw.length === 0) return []

  const totalChars = (list: readonly NoteMessage[]): number => list.reduce((n, m) => n + charLen(m.text), 0)
  if (totalChars(raw) <= maxChars) return raw

  // Trim each reply to its tail first so long replies do not crowd out user messages or recent turns.
  const replies = raw.filter((m) => m.role === 'assistant')
  let trimmed = raw
  if (replies.length > 0) {
    const userChars = raw.reduce((n, m) => (m.role === 'user' ? n + charLen(m.text) : n), 0)
    const reservedForReplies = Math.max(MIN_REPLY_TAIL_CHARS, maxChars - Math.min(userChars, Math.max(0, maxChars - MIN_REPLY_TAIL_CHARS)))
    const perReply = Math.max(MIN_REPLY_TAIL_CHARS, Math.floor(reservedForReplies / replies.length))
    trimmed = raw.map((m) => (m.role === 'assistant' ? { ...m, text: tail(m.text, perReply) } : m))
  }
  if (totalChars(trimmed) <= maxChars) return trimmed

  // Still over cap: walk newest-to-oldest, keeping as much of the newest stretch as fits.
  const kept: NoteMessage[] = []
  let left = maxChars
  for (let i = trimmed.length - 1; i >= 0 && left > 0; i--) {
    const m = trimmed[i]
    const len = charLen(m.text)
    if (len <= left) {
      kept.push(m)
      left -= len
    } else {
      kept.push({ ...m, text: tail(m.text, left) })
      left = 0
    }
  }
  kept.reverse()
  return kept
}

// From the last user message on (the whole list when there is none).
function newestTurn(items: readonly ChatItem[]): ChatItem[] {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].type === 'user') return items.slice(i)
  return [...items]
}

function sliceFromWindow(items: readonly ChatItem[], windowStart: number): ChatItem[] {
  let start = items.findIndex((i) => i.ts >= windowStart)
  if (start < 0) return []
  // Include the user message that opened the turn if the window cut landed mid-turn.
  while (start > 0 && items[start].type !== 'user') start--
  return items.slice(start)
}

function lastTurnAt(meta: ChatMeta, items: readonly ChatItem[]): number {
  return meta.replyAt ?? items[items.length - 1]?.ts ?? meta.updatedAt
}

function formatChatDate(ms: number, timeZone: string): string {
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone }).format(ms)
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(ms)
  }
}

const errCode = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'error'
}

/**
 * Watches idle single chats and runs a bounded Haiku pass (`REMEMBER_PARALLEL`) to turn genuine loose ends
 * into remembered threads. Never logs chat text, subjects or prompts.
 */
export class NoteTaker {
  private readonly timers = new Map<string, { handle: unknown }>()
  private readonly queue: QueueJob[] = []
  private readonly inFlight = new Map<string, AbortController>()
  private readonly workers = new Set<Promise<void>>()
  private stopped = false

  private readonly idleMs: number

  constructor(private readonly d: NoteTakerDeps) {
    this.idleMs = d.idleMs ?? REMEMBER_IDLE_MS
  }

  /** Feeds a finished turn: resets the chat's 30-minute idle timer (or skips immediately on ineligible TurnEnd). */
  turnEnded(e: TurnEnd): void {
    if (this.stopped) return
    if (e.outcome !== 'ok' || e.asked || e.workflow || e.council) return
    if (!this.d.store.settings().enabled) return

    // A new turn supersedes any queued or in-flight pass so the full stretch is read once after the last turn.
    this.dropQueued(e.chatId)
    const active = this.inFlight.get(e.chatId)
    if (active) {
      active.abort()
      this.inFlight.delete(e.chatId)
    }
    this.arm(e.chatId, this.idleMs, null)
  }

  /** Seeds chats at startup or switch-on: queues recent/idle chats, marks older unread chats, then starts draining. */
  async start(): Promise<void> {
    this.stopped = false
    if (!this.d.store.settings().enabled) return
    const chats = await this.d.chats.list()
    // Older chats are only marked read: one store write at the end, not one per chat.
    const marks = new Map<string, string>()
    for (const meta of chats) {
      if (this.stopped || !this.d.store.settings().enabled) break
      if (meta.inFlight || this.timers.has(meta.id) || this.inFlight.has(meta.id) || this.isQueued(meta.id)) continue
      if (metaSkip(meta, meta.agentName) !== null) continue
      if (this.d.isNightShift?.(meta.id)) continue
      if (this.d.isRoutineChat && (await this.d.isRoutineChat(meta.id))) continue
      const items = await this.d.chats.loadItems(meta.id)
      if (this.stopped || !this.d.store.settings().enabled) break
      if (items.length === 0) continue

      const lastItem = items[items.length - 1]
      const rp = this.d.store.readPoint(meta.id)
      const now = this.d.now()
      const endedAt = lastTurnAt(meta, items)
      const age = now - endedAt

      if (rp === null) {
        if (age <= REMEMBER_SEED_WINDOW_MS) {
          const windowStart = endedAt - REMEMBER_SEED_WINDOW_MS
          if (age >= this.idleMs) this.enqueue({ chatId: meta.id, seededWindowStart: windowStart })
          else this.arm(meta.id, Math.max(1, this.idleMs - age), windowStart)
        } else {
          marks.set(meta.id, lastItem.id)
        }
      } else if (lastItem.id !== rp) {
        if (age >= this.idleMs) this.enqueue({ chatId: meta.id, seededWindowStart: null })
        else this.arm(meta.id, Math.max(1, this.idleMs - age), null)
      }
    }
    if (marks.size > 0) await this.d.store.setReadPoints(marks)
    this.drain()
  }

  /** Stops all timers, drops the queue, and aborts any in-flight note-taker calls. */
  stop(): void {
    this.stopped = true
    for (const { handle } of this.timers.values()) this.d.clearTimer(handle)
    this.timers.clear()
    this.queue.length = 0
    for (const ctl of this.inFlight.values()) ctl.abort()
    this.inFlight.clear()
  }

  /** Resolves once all currently queued and in-flight note-taker passes have settled. */
  async idle(): Promise<void> {
    while (this.workers.size > 0) {
      await Promise.allSettled([...this.workers])
    }
  }

  private arm(chatId: string, delayMs: number, seededWindowStart: number | null): void {
    const prev = this.timers.get(chatId)
    if (prev) this.d.clearTimer(prev.handle)
    const token: { handle: unknown } = { handle: undefined }
    this.timers.set(chatId, token)
    token.handle = this.d.setTimer(() => {
      if (this.timers.get(chatId) === token) this.timers.delete(chatId)
      if (this.stopped || !this.d.store.settings().enabled) return
      this.enqueue({ chatId, seededWindowStart })
      this.drain()
    }, delayMs)
  }

  private isQueued(chatId: string): boolean {
    return this.queue.some((q) => q.chatId === chatId)
  }

  private dropQueued(chatId: string): void {
    const idx = this.queue.findIndex((q) => q.chatId === chatId)
    if (idx >= 0) this.queue.splice(idx, 1)
  }

  private enqueue(job: QueueJob): void {
    if (this.isQueued(job.chatId) || this.inFlight.has(job.chatId)) return
    this.queue.push(job)
  }

  private drain(): void {
    while (!this.stopped && this.inFlight.size < REMEMBER_PARALLEL && this.queue.length > 0) {
      if (!this.d.store.settings().enabled) {
        this.queue.length = 0
        return
      }
      const job = this.queue.shift()!
      if (this.inFlight.has(job.chatId)) continue
      const ctl = new AbortController()
      this.inFlight.set(job.chatId, ctl)
      const work = this.processChat(job, ctl).finally(() => {
        if (this.inFlight.get(job.chatId) === ctl) this.inFlight.delete(job.chatId)
        this.workers.delete(work)
        this.drain()
      })
      this.workers.add(work)
    }
  }

  private async processChat(job: QueueJob, ctl: AbortController): Promise<void> {
    const aborted = (): boolean => this.stopped || ctl.signal.aborted
    try {
      if (aborted() || !this.d.store.settings().enabled) return
      const meta = await this.d.chats.get(job.chatId)
      if (aborted() || !meta || meta.inFlight) return

      const agent = meta.agentName
      const structural = metaSkip(meta, agent)
      if (structural !== null) return

      const items = await this.d.chats.loadItems(job.chatId)
      if (aborted() || items.length === 0) return

      const rp = this.d.store.readPoint(job.chatId)
      let stretch: ChatItem[]
      if (rp !== null) {
        const idx = items.findIndex((i) => i.id === rp)
        if (idx === items.length - 1) return
        // The read item is gone (no time is stored with it): only the newest turn, never the whole chat paid for again.
        stretch = idx >= 0 ? items.slice(idx + 1) : newestTurn(items)
      } else if (job.seededWindowStart !== null) {
        stretch = sliceFromWindow(items, job.seededWindowStart)
      } else {
        stretch = items
      }
      if (stretch.length === 0) return
      const newestItemId = stretch[stretch.length - 1].id

      const [engine, allRemembered, routineChat] = await Promise.all([
        this.d.engineOf(agent),
        this.d.watches.rememberedOf(),
        this.d.isRoutineChat ? Promise.resolve(this.d.isRoutineChat(job.chatId)) : Promise.resolve(false)
      ])
      if (aborted()) return

      const now = this.d.now()
      const settings = this.d.store.settings()
      const on = allRemembered.filter((r) => r.enabled && (r.endsAt === undefined || r.endsAt > now))
      const skip = noteSkip(meta, agent, {
        enabled: settings.enabled,
        engine,
        isolation: this.d.isolationOf(agent),
        hasWebSearch: this.d.approvals.has(agent, agentAllowKey('WebSearch', {})),
        hasWebFetch: this.d.approvals.has(agent, agentAllowKey('WebFetch', {})),
        chatCount: on.filter((r) => r.watch?.chatId === job.chatId).length,
        totalCount: on.length,
        overBudget: this.d.store.spend(now) >= settings.weeklyBudgetUsd,
        routineChat,
        nightShift: this.d.isNightShift ? this.d.isNightShift(job.chatId) : false,
        allFailedOrStopped: stretchAllFailedOrStopped(stretch)
      })
      if (skip !== null) return

      const messages = buildNoteMessages(stretch, REMEMBER_INPUT_CHARS)
      if (!messages.some((m) => m.role === 'user')) return

      const [known, tz] = await Promise.all([
        this.d.watches.subjectsOf(job.chatId),
        this.d.timeZone ? this.d.timeZone() : Promise.resolve('UTC')
      ])
      if (aborted() || !this.d.store.settings().enabled) return

      const input: NoteInput = {
        messages,
        chatDate: formatChatDate(stretch[stretch.length - 1].ts, tz),
        known
      }

      const spendOps: Promise<void>[] = []
      const onCost = (cost: RunCost, id: string | null): void => {
        const at = this.d.now()
        this.d.usage.recordModerator(job.chatId, cost, id, at)
        spendOps.push(
          this.d.store.addSpend(cost.totalUsd, at).catch((err) => {
            console.error('note-taker spend failed:', job.chatId, errCode(err))
          })
        )
      }

      let result: LooseEnd | null = null
      let failed = false
      try {
        result = await this.d.call({ chatId: job.chatId, input, signal: ctl.signal, onCost })
      } catch (err) {
        failed = true
        if (!aborted()) console.error('note-taker call failed:', job.chatId, errCode(err))
      }

      await Promise.allSettled(spendOps)
      if (aborted()) return

      // Always advance readPoint after a completed call (including null and failure) so a stretch is never paid for twice.
      try {
        await this.d.store.setReadPoint(job.chatId, newestItemId)
      } catch (err) {
        console.error('note-taker readPoint failed:', job.chatId, errCode(err))
      }

      if (failed || !result || aborted() || !this.d.store.settings().enabled) return

      const sourceItem = stretch.find((i) => i.id === result.sourceItemId) ?? items.find((i) => i.id === result.sourceItemId)
      const askedAt = sourceItem ? sourceItem.ts : this.d.now()
      try {
        await this.d.watches.createRemembered(job.chatId, agent, result, askedAt)
      } catch (err) {
        console.error('note-taker create failed:', job.chatId, errCode(err))
      }
    } catch (err) {
      if (!aborted()) console.error('note-taker failed:', job.chatId, errCode(err))
    }
  }
}
