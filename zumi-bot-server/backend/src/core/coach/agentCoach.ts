import { isPrivateChat } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import { displayName } from '@zumibot/shared/agentName'
import {
  COACH_DEDUPE_MS,
  COACH_PENDING_MAX,
  COACH_WEEK_MS,
  coachOn,
  normalizeRule,
  replaceableLine,
  ruleProblem,
  type CoachFile,
  type CoachProposal,
  type CoachReviewResult,
  type CoachTarget
} from '@zumibot/shared/coach'
import { parseAgent } from '@zumibot/shared/frontmatter'
import { ratedTime, type ReplyRating } from '@zumibot/shared/ratings'
import type { AgentSummary, ChatItem, ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { RatingStore } from '../ratings/ratingStore'
import type { ChatStore } from '../store/chatStore'
import {
  COACH_CORRECTIONS_MAX,
  COACH_PROPOSED_MAX,
  type CoachAgentContext,
  type CoachCorrection,
  type CoachInput,
  type CoachLesson
} from './coachCall'
import { correctionGate, typedByUser } from './coachGate'
import { hasCoachMemory, projectClaudeMd, readText, userClaudeMd, validTargets } from './coachTargets'
import type { CoachStore } from './coachStore'

export const COACH_SWEEP_MS = 300_000
export const COACH_FIRST_SWEEP_MS = 60_000
export const COACH_QUIET_MS = 900_000
export const COACH_CHATS_PER_SWEEP = 5
export const COACH_REVIEW_CHATS_MAX = 15

// Chats whose "user" messages are not the user's: another agent's ask, a workflow's, a card attempt's, a website visitor's.
const SKIPPED = ['asked', 'workflow', 'workflowTest', 'attempt', 'embed'] as const

export interface AgentCoachDeps {
  store: CoachStore
  /** Reply ratings (ratings.md): a note is a correction; a 👎 lets the next typed message past the gate. */
  ratings: Pick<RatingStore, 'read'>
  chats: Pick<ChatStore, 'list' | 'get' | 'loadItems' | 'patchInPlace'>
  agents(): Promise<AgentSummary[]>
  readAgent(filePath: string): Promise<string>
  /** MEMORY.md text, null when there is none. */
  memoryIndex(agent: string): Promise<string | null>
  /** A run holds the chat: true from its claim on, before its meta is stored as inFlight. */
  running(chatId: string): boolean
  /** Null: no answer (claude missing, a failure, the timeout, an abort); nothing is stored then. */
  read(chatId: string, input: CoachInput, signal: AbortSignal): Promise<CoachLesson[] | null>
  changed(): void
  home: string
  claudeDir: string
  now(): number
}

// Zumi Bot's file is written by the server and a remote agent's body is never sent, so neither is coached.
const coachable = (a: AgentSummary): boolean => a.error === null && a.name !== ZUMI_BOT_NAME && a.provider !== 'ag-ui'

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim()

export const COACH_QUOTE_MAX = 300
// The stored quote is the validated one, never the model's raw string; cut by characters, not code units.
const capQuote = (q: string): string => {
  const chars = [...q]
  return chars.length > COACH_QUOTE_MAX ? chars.slice(0, COACH_QUOTE_MAX).join('') + '…' : q
}

interface Snapshot {
  list: AgentSummary[]
  /** Coachable agents with coaching on, by name. */
  coached: Map<string, AgentSummary>
  file: CoachFile
  ratings: Map<string, ReplyRating[]>
}

function settledAt(list: ReplyRating[], now: number): number {
  let max = -Infinity
  for (const r of list) {
    const t = ratedTime(r)
    if (now - t >= COACH_QUIET_MS && t > max) max = t
  }
  return max
}

interface Checking {
  ctl: AbortController
  agents: string[]
}

/** Reads chats that went quiet for the user's corrections and proposes lasting ones (see docs/architecture/agent-coach.md). */
export class AgentCoach {
  private timer: NodeJS.Timeout | null = null
  private sweeping: Promise<void> | null = null
  private reviewing: Promise<CoachReviewResult> | null = null
  private current: Checking | null = null
  private closed = false

  constructor(private readonly d: AgentCoachDeps) {}

  start(): void {
    if (this.closed || this.timer) return
    const tick = (delay: number): void => {
      this.timer = setTimeout(() => {
        void this.sweep().finally(() => {
          if (!this.closed) tick(COACH_SWEEP_MS)
        })
      }, delay)
      this.timer.unref()
    }
    tick(COACH_FIRST_SWEEP_MS)
  }

  sweep(): Promise<void> {
    if (this.reviewing) return Promise.resolve()
    if (!this.sweeping) {
      this.sweeping = this.run().finally(() => {
        this.sweeping = null
      })
    }
    return this.sweeping
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.current?.ctl.abort()
  }

  /** Number of reviewable, settled 👎 ratings from the last 7 days (same filters as reviewDownThisWeek). */
  async weekDownCount(): Promise<number> {
    const list = await this.d.agents()
    const coached = new Map(list.filter((a) => coachable(a) && coachOn(a)).map((a) => [a.name, a]))
    if (coached.size === 0) return 0
    const file = await this.d.store.read()
    const ratings = new Map<string, ReplyRating[]>()
    for (const r of (await this.d.ratings.read()).ratings) {
      if (r.private) continue
      const bucket = ratings.get(r.chatId)
      if (bucket) bucket.push(r)
      else ratings.set(r.chatId, [r])
    }
    const groups = await this.collectWeekDowns({ list, coached, file, ratings }, this.d.now(), false)
    return groups.reduce((n, g) => n + g.corrections.length, 0)
  }

  /** On-demand pass over settled, coachable 👎 ratings from the last 7 days (including bare 👎 in live non-skipped chats). */
  reviewDownThisWeek(): Promise<CoachReviewResult> {
    if (!this.reviewing) {
      this.reviewing = this.runWeekReview().finally(() => {
        this.reviewing = null
      })
    }
    return this.reviewing
  }

  private async collectWeekDowns(
    snap: Snapshot,
    now: number,
    loadAllItems: boolean
  ): Promise<Array<{ chatId: string; meta: ChatMeta | null; corrections: CoachCorrection[]; ratings: ReplyRating[] }>> {
    const cutoff = now - COACH_WEEK_MS
    const reviewed = snap.file.reviewed ?? {}
    const byChat = new Map<string, { latest: number; list: ReplyRating[] }>()
    for (const [chatId, list] of snap.ratings) {
      const downs = list.filter((r) => {
        if (r.rating !== 'down' || !snap.coached.has(r.agent)) return false
        const t = ratedTime(r)
        if (t < cutoff || now - t < COACH_QUIET_MS) return false
        if (t <= (snap.file.agents[r.agent]?.since ?? Infinity)) return false
        if (reviewed[`${r.chatId}\n${r.itemId}`] === t) return false
        return true
      })
      if (downs.length === 0) continue
      downs.sort((a, b) => ratedTime(a) - ratedTime(b))
      byChat.set(chatId, { latest: ratedTime(downs.at(-1)!), list: downs })
    }
    if (byChat.size === 0) return []

    const ordered = [...byChat.entries()].sort((a, b) => b[1].latest - a[1].latest)
    const out: Array<{ chatId: string; meta: ChatMeta | null; corrections: CoachCorrection[]; ratings: ReplyRating[] }> = []
    for (const [chatId, group] of ordered) {
      if (out.length >= COACH_REVIEW_CHATS_MAX) break
      const meta = await this.d.chats.get(chatId)
      if (isPrivateChat(meta)) continue
      if (meta && SKIPPED.some((k) => meta[k] !== undefined)) continue
      const inChat = meta ? new Set(this.chatAgents(meta)) : null
      const eligible = inChat ? group.list.filter((r) => inChat.has(r.agent)) : group.list
      if (eligible.length === 0) continue
      // For weekDownCount (loadAllItems: false), only load chat items when a bare 👎 lacks a stored prompt
      // and could still qualify via a following typed user message.
      const needItems = meta !== null && (loadAllItems || eligible.some((r) => !r.note && (!r.prompt || r.prompt.trim() === '')))
      const items = needItems ? await this.d.chats.loadItems(chatId).catch(() => []) : []
      const pairs: Array<{ c: CoachCorrection; r: ReplyRating }> = []
      const usedNext = new Set<string>()
      for (const r of eligible) {
        const idx = items.findIndex((i) => i.id === r.itemId)
        const vis = idx >= 0 ? items[idx] : undefined
        const replyText = vis && vis.type === 'assistant' && vis.text.trim() !== '' ? vis.text : r.reply
        if (r.note) {
          pairs.push({
            c: { agent: r.agent, speaker: displayName(r.agent), reply: replyText, message: r.note, rated: 'down', note: true },
            r
          })
          continue
        }
        // A deleted chat has no meta to prove it wasn't an embed or agent-ask chat: never send its raw prompt.
        if (!meta) continue
        let next: Extract<ChatItem, { type: 'user' }> | undefined
        if (idx >= 0) {
          for (let j = idx + 1; j < items.length; j++) {
            const cand = items[j]
            if (typedByUser(cand)) {
              next = cand
              break
            }
          }
        }
        if (next && !usedNext.has(next.id)) {
          pairs.push({
            c: { agent: r.agent, speaker: displayName(r.agent), reply: replyText, message: next.text, rated: 'down' },
            r
          })
          usedNext.add(next.id)
        } else if (r.prompt && r.prompt.trim() !== '') {
          pairs.push({
            c: {
              agent: r.agent,
              speaker: displayName(r.agent),
              reply: replyText,
              message: r.prompt,
              rated: 'down',
              bareDown: true
            },
            r
          })
        }
      }
      if (pairs.length === 0) continue
      // Cap per-chat corrections and their ratings together so count, model input, and reviewed markers always match.
      const kept = pairs.slice(-COACH_CORRECTIONS_MAX)
      out.push({ chatId, meta, corrections: kept.map((p) => p.c), ratings: kept.map((p) => p.r) })
    }
    return out
  }

  private async runWeekReview(): Promise<CoachReviewResult> {
    if (this.closed) return { reviewed: 0, proposed: 0, capped: false }
    // Wait for any in-flight background sweep so only one call runs at a time and `this.current` is never clobbered.
    if (this.sweeping) await this.sweeping
    if (this.closed) return { reviewed: 0, proposed: 0, capped: false }
    const snap = await this.snapshot()
    if (snap.coached.size === 0) return { reviewed: 0, proposed: 0, capped: false }
    const reviewNow = this.d.now()
    const groups = await this.collectWeekDowns(snap, reviewNow, true)
    if (groups.length === 0) return { reviewed: 0, proposed: 0, capped: false }
    if (pendingCount(snap.file) >= COACH_PENDING_MAX) return { reviewed: 0, proposed: 0, capped: true }

    let reviewed = 0
    let proposed = 0
    let capped = false

    for (const { chatId, meta, corrections, ratings } of groups) {
      if (this.closed) break
      try {
        const freshFile = await this.d.store.read()
        if (pendingCount(freshFile) >= COACH_PENDING_MAX) {
          capped = true
          break
        }
        const names = [...new Set(corrections.map((c) => c.agent))]
        const contexts = await this.agentContexts(names, snap.coached)
        if (contexts.length === 0) continue
        const project = meta ? await projectClaudeMd(meta, this.d.home) : null
        const input: CoachInput = {
          agents: contexts,
          corrections,
          projectClaudeMd: project === null ? null : await readText(project),
          userClaudeMd: await readText(userClaudeMd(this.d.claudeDir)),
          proposed: proposedLines(
            freshFile,
            contexts.map((c) => c.name),
            project,
            this.d.now()
          )
        }
        const ctl = new AbortController()
        const cur: Checking = { ctl, agents: contexts.map((c) => c.name) }
        this.current = cur
        try {
          if (this.closed) break
          const lessons = await this.d.read(chatId, input, ctl.signal)
          if (this.closed) break
          // agentsChanged() aborted this chat because its agent was switched off: skip it and continue with other chats.
          if (ctl.signal.aborted) continue
          reviewed += corrections.length
          await this.d.store
            .mutate((f) => {
              const nextReviewed = { ...(f.reviewed ?? {}) }
              for (let i = 0; i < ratings.length; i++) {
                const r = ratings[i]
                const c = corrections[i]
                const key = `${r.chatId}\n${r.itemId}`
                nextReviewed[key] = ratedTime(r)
                // Track when a bare 👎 was paired with its follow-up message (not prompt/note), so sweep skips only that follow-up.
                if (!c.note && !c.bareDown) nextReviewed[`${key}\nmsg`] = ratedTime(r)
              }
              return { ...f, reviewed: nextReviewed }
            })
            .catch(() => undefined)
          if (lessons && lessons.length > 0) {
            const effectiveMeta =
              meta ??
              ({
                id: chatId,
                title: '',
                agentName: names[0],
                ...(names.length > 1 ? { group: { members: names } } : {})
              } as ChatMeta)
            proposed += await this.propose(effectiveMeta, lessons, corrections, project, ctl.signal)
          }
          // Advance the chat's rating marker only up to just before any unsent settled rating (e.g. a 👍 note),
          // and preserve `at: 0` when the chat was never swept before so typed corrections are not hidden.
          if (meta && !ctl.signal.aborted && !this.closed) {
            const sentIds = new Set(ratings.map((r) => r.itemId))
            const prev = meta.coach?.ratedAt ?? -Infinity
            const unsentTimes = (snap.ratings.get(chatId) ?? [])
              .filter((r) => {
                if (sentIds.has(r.itemId)) return false
                const t = ratedTime(r)
                return t > prev && reviewNow - t >= COACH_QUIET_MS
              })
              .map(ratedTime)
            const ceiling = unsentTimes.length > 0 ? Math.min(...unsentTimes) : Infinity
            const safeTimes = ratings.map(ratedTime).filter((t) => t < ceiling)
            if (safeTimes.length > 0) {
              const maxSafe = Math.max(...safeTimes)
              await this.d.chats
                .patchInPlace(chatId, (m) => {
                  const curRated = m.coach?.ratedAt ?? -Infinity
                  if (maxSafe <= curRated) return null
                  return { coach: { after: m.coach?.after ?? '', at: m.coach?.at ?? 0, ratedAt: maxSafe } }
                })
                .catch(() => undefined)
            }
          }
        } finally {
          if (this.current === cur) this.current = null
        }
        if (pendingCount(await this.d.store.read()) >= COACH_PENDING_MAX) {
          capped = true
          break
        }
      } catch (err) {
        this.logFailure(chatId, err)
      }
    }
    if (reviewed > 0 && !this.closed) this.d.changed()
    return { reviewed, proposed, capped }
  }

  /** An agent's switch may have changed: a running check whose chat holds no coached agent any more is dropped. */
  async agentsChanged(): Promise<void> {
    const cur = this.current
    // No agents yet: the check has not read its chat; propose() rechecks the switches anyway.
    if (!cur || cur.agents.length === 0) return
    const list = await this.d.agents()
    const still = cur.agents.some((n) => {
      const a = list.find((x) => x.name === n)
      return a !== undefined && coachable(a) && coachOn(a)
    })
    if (!still) cur.ctl.abort()
  }

  private async run(): Promise<void> {
    try {
      if (this.closed) return
      const first = await this.snapshot()
      if (first.coached.size === 0 || pendingCount(first.file) >= COACH_PENDING_MAX) return
      const picked = (await this.d.chats.list())
        .filter((m) => this.qualifies(m, first))
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, COACH_CHATS_PER_SWEEP)
      for (const m of picked) {
        if (this.closed) return
        // Re-read each time: an earlier chat of this sweep may have filled the Inbox.
        if (pendingCount(await this.d.store.read()) >= COACH_PENDING_MAX) return
        await this.check(m.id)
      }
    } catch (err) {
      this.logFailure('sweep', err)
    }
  }

  // Only the code: an fs error names a path, and chat text must never reach a log.
  private logFailure(id: string, err: unknown): void {
    const code = (err as { code?: unknown } | null)?.code
    console.error('agent coach failed:', id, typeof code === 'string' ? code : 'error')
  }

  /** The agent list with each new, switched-on or switched-off agent recorded in the store (section 1: `since`). */
  private async snapshot(): Promise<Snapshot> {
    const list = await this.d.agents()
    const at = this.d.now()
    const file = await this.d.store.mutate((f) => {
      const agents = { ...f.agents }
      let dirty = false
      for (const a of list) {
        if (!coachable(a)) continue
        const on = coachOn(a)
        const cur = agents[a.name]
        if (!cur) {
          agents[a.name] = { on, since: at }
          dirty = true
        } else if (cur.on !== on) {
          // Off to on starts from now, so old history is never swept; on to off keeps `since` for nothing to read.
          agents[a.name] = { on, since: on ? at : cur.since }
          dirty = true
        }
      }
      return dirty ? { ...f, agents } : null
    })
    const coached = new Map(list.filter((a) => coachable(a) && coachOn(a)).map((a) => [a.name, a]))
    const ratings = new Map<string, ReplyRating[]>()
    for (const r of (await this.d.ratings.read()).ratings) {
      if (r.private) continue
      const bucket = ratings.get(r.chatId)
      if (bucket) bucket.push(r)
      else ratings.set(r.chatId, [r])
    }
    return { list, coached, file, ratings }
  }

  private chatAgents(meta: ChatMeta): string[] {
    return meta.group ? meta.group.members : [meta.agentName]
  }

  private qualifies(meta: ChatMeta, snap: Snapshot): boolean {
    if (isPrivateChat(meta)) return false
    if (SKIPPED.some((k) => meta[k] !== undefined)) return false
    if (meta.inFlight || meta.pause || this.d.running(meta.id)) return false
    const now = this.d.now()
    if (now - meta.updatedAt < COACH_QUIET_MS) return false
    const newItems = meta.updatedAt > (meta.coach?.at ?? -Infinity)
    const ratedAt = settledAt(snap.ratings.get(meta.id) ?? [], now)
    const newRatings = ratedAt > (meta.coach?.ratedAt ?? -Infinity)
    if (!newItems && !newRatings) return false
    const sinces = this.chatAgents(meta)
      .filter((n) => snap.coached.has(n))
      .map((n) => snap.file.agents[n]?.since ?? Infinity)
    if (sinces.length === 0) return false
    return Math.max(newItems ? meta.updatedAt : -Infinity, newRatings ? ratedAt : -Infinity) >= Math.min(...sinces)
  }

  private corrections(
    meta: ChatMeta,
    items: ChatItem[],
    snap: Snapshot,
    now: number
  ): { list: CoachCorrection[]; downRatings: ReplyRating[] } {
    const chatRatings = (snap.ratings.get(meta.id) ?? []).filter((r) => !r.private)
    const reviewed = snap.file.reviewed ?? {}
    const downByItem = new Map(chatRatings.filter((r) => r.rating === 'down').map((r) => [r.itemId, r]))
    const isReviewedDown = (r: ReplyRating): boolean => reviewed[`${r.chatId}\n${r.itemId}`] === ratedTime(r)
    const marker = meta.coach ? items.findIndex((i) => i.id === meta.coach!.after) : -1
    // The marker item is hidden (Edit, Resend, regenerate): only what came after the last check is new, or it would be paid for twice.
    const since = meta.coach && marker === -1 ? meta.coach.at : -Infinity
    const out: { at: number; c: CoachCorrection; down?: ReplyRating }[] = []
    const used = new Set<string>()
    for (let i = marker + 1; i < items.length; i++) {
      const item = items[i]
      if (!typedByUser(item) || item.ts <= since) continue
      let at = i - 1
      while (at >= 0 && !(items[at].type === 'assistant' && (items[at] as { text: string }).text.trim() !== '')) at--
      if (at < 0) continue // a first message corrects nothing
      const reply = items[at] as Extract<ChatItem, { type: 'assistant' }>
      const speaker = reply.agent ?? meta.agentName
      if (!snap.coached.has(speaker)) continue
      if (item.ts <= (snap.file.agents[speaker]?.since ?? Infinity)) continue
      const down = downByItem.get(reply.id)
      const downKey = down ? `${down.chatId}\n${down.itemId}` : ''
      const downReviewed = down !== undefined && isReviewedDown(down)
      // Skip only when reviewDownThisWeek already sent this reply's paired follow-up message (not a note or bare prompt).
      if (down !== undefined && reviewed[`${downKey}\nmsg`] === ratedTime(down)) continue
      // A bare 👎 that only sent its stored prompt still lets a later typed follow-up bypass the gate and carry `rated: 'down'`.
      const isDown = down !== undefined && !(down.note && downReviewed)
      if (!correctionGate(item.text) && !isDown) continue
      out.push({
        at: item.ts,
        c: {
          agent: speaker,
          speaker: displayName(speaker),
          reply: reply.text,
          message: item.text,
          ...(isDown ? { rated: 'down' as const } : {})
        },
        // Only mark a bare (noteless) 👎 here; a noted 👎 is marked by the ratings loop once its note is actually sent.
        ...(down && !down.note && !downReviewed ? { down } : {})
      })
      used.add(item.id)
    }

    const inChat = new Set(this.chatAgents(meta))
    const ratedSince = meta.coach?.ratedAt ?? -Infinity
    for (const r of chatRatings) {
      if (r.rating === null) continue
      const t = ratedTime(r)
      if (t <= ratedSince || now - t < COACH_QUIET_MS) continue
      if (r.rating === 'down' && isReviewedDown(r)) continue
      if (!snap.coached.has(r.agent) || !inChat.has(r.agent)) continue
      if (t <= (snap.file.agents[r.agent]?.since ?? Infinity)) continue
      const idx = items.findIndex((i) => i.id === r.itemId)
      const vis = idx >= 0 ? items[idx] : undefined
      const replyText = vis && vis.type === 'assistant' && vis.text.trim() !== '' ? vis.text : r.reply
      if (r.note) {
        out.push({
          at: t,
          c: {
            agent: r.agent,
            speaker: displayName(r.agent),
            reply: replyText,
            message: r.note,
            rated: r.rating,
            note: true
          },
          ...(r.rating === 'down' ? { down: r } : {})
        })
      } else if (r.rating === 'down' && idx >= 0) {
        let next: Extract<ChatItem, { type: 'user' }> | undefined
        for (let j = idx + 1; j < items.length; j++) {
          const cand = items[j]
          if (typedByUser(cand)) {
            next = cand
            break
          }
        }
        if (next && !used.has(next.id)) {
          out.push({
            at: t,
            c: {
              agent: r.agent,
              speaker: displayName(r.agent),
              reply: replyText,
              message: next.text,
              rated: 'down'
            },
            down: r
          })
          used.add(next.id)
        }
      }
    }

    const kept = out.sort((a, b) => a.at - b.at).slice(-COACH_CORRECTIONS_MAX)
    return {
      list: kept.map((x) => x.c),
      downRatings: kept.flatMap((x) => (x.down ? [x.down] : []))
    }
  }

  // An aborted check (switch off, server stop) leaves the marker: it read nothing worth keeping.
  private async mark(chatId: string, after: string, at: number, ratedAt: number | undefined, signal?: AbortSignal): Promise<void> {
    await this.d.chats.patchInPlace(chatId, (cur) =>
      signal?.aborted || (cur.coach?.after === after && cur.coach.at === at && cur.coach.ratedAt === ratedAt)
        ? null
        : { coach: { after, at, ...(ratedAt !== undefined ? { ratedAt } : {}) } }
    )
  }

  /** One chat. Whatever happens to it, it is marked (unless aborted): a chat that keeps failing must not hold a sweep slot forever. */
  private async check(chatId: string): Promise<void> {
    if (this.closed) return
    // Made first, so a close() during any await below finds it and the read after it never starts.
    const ctl = new AbortController()
    const cur: Checking = { ctl, agents: [] }
    this.current = cur
    const seen: { updatedAt: number; after: string; ratedAt?: number } = { updatedAt: -1, after: '' }
    try {
      await this.inspect(chatId, ctl, cur, seen)
    } catch (err) {
      this.logFailure(chatId, err)
      if (seen.updatedAt >= 0 && !ctl.signal.aborted && !this.closed) {
        try {
          await this.mark(chatId, seen.after, seen.updatedAt, seen.ratedAt, ctl.signal)
        } catch (err2) {
          this.logFailure(chatId, err2)
        }
      }
    } finally {
      if (this.current === cur) this.current = null
    }
  }

  private async inspect(
    chatId: string,
    ctl: AbortController,
    cur: Checking,
    seen: { updatedAt: number; after: string; ratedAt?: number }
  ): Promise<void> {
    const snap = await this.snapshot()
    const meta = await this.d.chats.get(chatId)
    if (!meta || !this.qualifies(meta, snap)) return
    // One clock for the marker and the corrections, or a rating settling in between is read but not marked.
    const now = this.d.now()
    const s = settledAt(snap.ratings.get(chatId) ?? [], now)
    const prev = meta.coach?.ratedAt
    seen.ratedAt = Math.max(prev ?? -Infinity, s)
    if (!Number.isFinite(seen.ratedAt)) seen.ratedAt = undefined
    seen.updatedAt = meta.updatedAt
    // A throw below must not reset the marker.
    seen.after = meta.coach?.after ?? ''
    const items = await this.d.chats.loadItems(chatId)
    const last = items.at(-1)
    seen.after = last?.id ?? ''
    // A chat with no item yet (just created) has nothing to read.
    if (!last) return this.mark(chatId, '', meta.updatedAt, seen.ratedAt, ctl.signal)
    const { list: corrections, downRatings } = this.corrections(meta, items, snap, now)
    if (corrections.length === 0) return this.mark(chatId, last.id, meta.updatedAt, seen.ratedAt, ctl.signal)

    const names = [...new Set(this.chatAgents(meta).filter((n) => snap.coached.has(n)))]
    const contexts = await this.agentContexts(names, snap.coached)
    // Every coached agent file is unreadable: nothing to ask about, and asking again would find the same.
    if (contexts.length === 0) return this.mark(chatId, last.id, meta.updatedAt, seen.ratedAt, ctl.signal)
    const project = await projectClaudeMd(meta, this.d.home)
    const input: CoachInput = {
      agents: contexts,
      corrections,
      projectClaudeMd: project === null ? null : await readText(project),
      userClaudeMd: await readText(userClaudeMd(this.d.claudeDir)),
      proposed: proposedLines(
        snap.file,
        contexts.map((c) => c.name),
        project,
        this.d.now()
      )
    }

    cur.agents = contexts.map((c) => c.name)
    // Checked after the awaits above: a close() or switch-off meanwhile must spawn no call.
    if (ctl.signal.aborted || this.closed) return
    const lessons = await this.d.read(chatId, input, ctl.signal)
    // Aborted (the switch went off, or the server stops): no answer counts, and the marker stays so nothing is lost.
    if (ctl.signal.aborted || this.closed) return
    // A failing call is never paid for twice: the marker moves on a null answer too.
    if (downRatings.length > 0) {
      await this.d.store
        .mutate((f) => {
          const nextReviewed = { ...(f.reviewed ?? {}) }
          for (const r of downRatings) nextReviewed[`${r.chatId}\n${r.itemId}`] = ratedTime(r)
          return { ...f, reviewed: nextReviewed }
        })
        .catch(() => undefined)
    }
    const added = lessons !== null && lessons.length > 0 ? await this.propose(meta, lessons, corrections, project, ctl.signal) : 0
    if (downRatings.length > 0 && added === 0 && !ctl.signal.aborted && !this.closed) this.d.changed()
    await this.mark(chatId, last.id, meta.updatedAt, seen.ratedAt, ctl.signal)
  }

  private async agentContexts(names: string[], coached: Map<string, AgentSummary>): Promise<CoachAgentContext[]> {
    const contexts: CoachAgentContext[] = []
    for (const name of names) {
      const a = coached.get(name)
      if (!a) continue
      const parsed = parseAgent(await this.d.readAgent(a.filePath))
      if (!parsed.ok) continue
      const claude = a.provider === undefined
      const hasMemory = hasCoachMemory(a)
      contexts.push({
        name,
        display: displayName(name),
        instructions: parsed.body,
        memoryIndex: hasMemory ? ((await this.d.memoryIndex(name)) ?? '') : null,
        claude
      })
    }
    return contexts
  }

  private async propose(
    meta: ChatMeta,
    lessons: CoachLesson[],
    corrections: CoachCorrection[],
    project: string | null,
    signal: AbortSignal
  ): Promise<number> {
    // Agents and their switches as they are now: either may have changed during the call.
    const list = await this.d.agents()
    if (signal.aborted) return 0
    const inChat = new Set(this.chatAgents(meta))
    const said = corrections.map((c) => ({ agent: c.agent, text: collapse(c.message), rated: c.rated }))
    // In a room the model may credit one message to every member: only the agent it corrected may take it.
    const found: CoachProposal[] = []
    for (const l of lessons) {
      const agent = list.find((a) => a.name === l.agent)
      if (!agent || !inChat.has(agent.name) || !coachable(agent) || !coachOn(agent)) continue
      const quote = collapse(l.quote)
      const match = quote === '' ? undefined : said.find((m) => m.agent === agent.name && m.text.includes(quote))
      if (!match) continue
      if (ruleProblem(l.rule) !== null) continue
      const target = validTargets(agent, project).includes(l.target) ? l.target : 'agent'
      const at = this.d.now()
      found.push({
        id: randomUUID(),
        chatId: meta.id,
        chatTitle: meta.title,
        agent: agent.name,
        quote: capQuote(quote),
        rule: l.rule.trim(),
        target,
        scope: scopeOf(target, agent.name, project),
        ...(project !== null ? { projectPath: project } : {}),
        ...(await this.replaceable(agent, target, project, l.replace)),
        ...(match.rated ? { rated: match.rated } : {}),
        createdAt: at,
        status: 'pending',
        updatedAt: at
      })
    }
    if (found.length === 0 || signal.aborted) return 0
    let added = 0
    await this.d.store.mutate((f) => {
      if (signal.aborted) return null // a close() during the awaits above
      const since = this.d.now() - COACH_DEDUPE_MS
      const seen = new Set(f.proposals.filter((p) => p.createdAt >= since).map((p) => `${p.scope}\n${normalizeRule(p.rule)}`))
      let room = COACH_PENDING_MAX - pendingCount(f)
      const fresh: CoachProposal[] = []
      for (const p of found) {
        const key = `${p.scope}\n${normalizeRule(p.rule)}`
        if (room <= 0 || seen.has(key)) continue
        seen.add(key)
        fresh.push(p)
        room--
      }
      added = fresh.length
      return added === 0 ? null : { ...f, proposals: [...f.proposals, ...fresh] }
    })
    if (added > 0) this.d.changed()
    return added
  }

  /** `{ replace }` when the line is one whole line of the target's file, else nothing: the lesson becomes an add. */
  private async replaceable(agent: AgentSummary, target: CoachTarget, project: string | null, line: string): Promise<{ replace?: string }> {
    if (line.trim() === '' || target === 'memory') return {}
    try {
      const kind = target === 'agent' ? 'agent' : 'file'
      const text =
        target === 'agent'
          ? await this.d.readAgent(agent.filePath)
          : target === 'project'
            ? project === null
              ? null
              : await readText(project)
            : await readText(userClaudeMd(this.d.claudeDir))
      return text !== null && replaceableLine(text, line, kind) ? { replace: line } : {}
    } catch {
      return {}
    }
  }
}

const pendingCount = (f: CoachFile): number => f.proposals.filter((p) => p.status === 'pending').length

function scopeOf(target: CoachTarget, agent: string, project: string | null): string {
  if (target === 'everyone') return 'everyone'
  if (target === 'project' && project !== null) return project
  return agent
}

/** Normalized rules of the scopes in play, from the dedupe window, newest first. */
function proposedLines(f: CoachFile, agents: string[], project: string | null, now: number): string[] {
  const scopes = new Set<string>([...agents, 'everyone', ...(project !== null ? [project] : [])])
  return f.proposals
    .filter((p) => scopes.has(p.scope) && now - p.createdAt <= COACH_DEDUPE_MS)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, COACH_PROPOSED_MAX)
    .map((p) => normalizeRule(p.rule))
}
