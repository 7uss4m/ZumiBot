import { randomUUID } from 'node:crypto'
import { displayName } from '@zumibot/shared/agentName'
import {
  COACH_DEDUPE_MS,
  COACH_PENDING_MAX,
  coachOn,
  normalizeRule,
  replaceableLine,
  ruleProblem,
  type CoachFile,
  type CoachProposal,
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
import { projectClaudeMd, readText, userClaudeMd, validTargets } from './coachTargets'
import type { CoachStore } from './coachStore'

export const COACH_SWEEP_MS = 300_000
export const COACH_FIRST_SWEEP_MS = 60_000
export const COACH_QUIET_MS = 900_000
export const COACH_CHATS_PER_SWEEP = 5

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

  private corrections(meta: ChatMeta, items: ChatItem[], snap: Snapshot, now: number): CoachCorrection[] {
    const chatRatings = snap.ratings.get(meta.id) ?? []
    const downIds = new Set(chatRatings.filter((r) => r.rating === 'down').map((r) => r.itemId))
    const marker = meta.coach ? items.findIndex((i) => i.id === meta.coach!.after) : -1
    // The marker item is hidden (Edit, Resend, regenerate): only what came after the last check is new, or it would be paid for twice.
    const since = meta.coach && marker === -1 ? meta.coach.at : -Infinity
    const out: { at: number; c: CoachCorrection }[] = []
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
      const isDown = downIds.has(reply.id)
      if (!correctionGate(item.text) && !isDown) continue
      out.push({
        at: item.ts,
        c: {
          agent: speaker,
          speaker: displayName(speaker),
          reply: reply.text,
          message: item.text,
          ...(isDown ? { rated: 'down' as const } : {})
        }
      })
      used.add(item.id)
    }

    const inChat = new Set(this.chatAgents(meta))
    const ratedSince = meta.coach?.ratedAt ?? -Infinity
    for (const r of chatRatings) {
      if (r.rating === null) continue
      const t = ratedTime(r)
      if (t <= ratedSince || now - t < COACH_QUIET_MS) continue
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
          }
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
            }
          })
          used.add(next.id)
        }
      }
    }

    return out
      .sort((a, b) => a.at - b.at)
      .slice(-COACH_CORRECTIONS_MAX)
      .map((x) => x.c)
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
    const corrections = this.corrections(meta, items, snap, now)
    if (corrections.length === 0) return this.mark(chatId, last.id, meta.updatedAt, seen.ratedAt, ctl.signal)

    const names = [...new Set(this.chatAgents(meta).filter((n) => snap.coached.has(n)))]
    const contexts: CoachAgentContext[] = []
    for (const name of names) {
      const a = snap.coached.get(name)!
      const parsed = parseAgent(await this.d.readAgent(a.filePath))
      if (!parsed.ok) continue
      const claude = a.provider === undefined
      const hasMemory = claude && a.memory?.trim().toLowerCase() === 'user'
      contexts.push({
        name,
        display: displayName(name),
        instructions: parsed.body,
        memoryIndex: hasMemory ? ((await this.d.memoryIndex(name)) ?? '') : null,
        claude
      })
    }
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
    if (lessons !== null && lessons.length > 0) await this.propose(meta, lessons, corrections, project, ctl.signal)
    await this.mark(chatId, last.id, meta.updatedAt, seen.ratedAt, ctl.signal)
  }

  private async propose(
    meta: ChatMeta,
    lessons: CoachLesson[],
    corrections: CoachCorrection[],
    project: string | null,
    signal: AbortSignal
  ): Promise<void> {
    // Agents and their switches as they are now: either may have changed during the call.
    const list = await this.d.agents()
    if (signal.aborted) return
    const inChat = new Set(this.chatAgents(meta))
    const said = corrections.map((c) => ({ agent: c.agent, text: collapse(c.message) }))
    // In a room the model may credit one message to every member: only the agent it corrected may take it.
    const found: CoachProposal[] = []
    for (const l of lessons) {
      const agent = list.find((a) => a.name === l.agent)
      if (!agent || !inChat.has(agent.name) || !coachable(agent) || !coachOn(agent)) continue
      const quote = collapse(l.quote)
      if (quote === '' || !said.some((m) => m.agent === agent.name && m.text.includes(quote))) continue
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
        createdAt: at,
        status: 'pending',
        updatedAt: at
      })
    }
    if (found.length === 0 || signal.aborted) return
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
