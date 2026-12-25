import { chatSource, isPrivateChat } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import {
  AUTOSKILL_EXAMPLE_MAX,
  AUTOSKILL_MIN_CHATS,
  AUTOSKILL_PENDING_MAX,
  AUTOSKILL_STEP_MAX,
  AUTOSKILL_STEPS_MAX,
  AUTOSKILL_SUMMARY_MAX,
  AUTOSKILL_WINDOW_MS,
  autoskillKey,
  autoskillName,
  type AutoskillSuggestion
} from '@zumibot/shared/autoskill'
import { isGroup, type ChatItem, type ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { typedByUser } from '../coach/coachGate'
import type { ChatStore } from '../store/chatStore'
import type { AutoskillInput, AutoskillPattern, AutoskillRequest } from './autoskillCall'
import type { AutoskillStore } from './autoskillStore'

export const AUTOSKILL_SWEEP_MS = 6 * 3_600_000
export const AUTOSKILL_FIRST_SWEEP_MS = 180_000
/** Newest chats read per sweep, and requests kept from each. */
export const AUTOSKILL_CHATS_PER_SWEEP = 80
export const AUTOSKILL_REQUESTS_PER_CHAT = 2
export const AUTOSKILL_REQUESTS_MAX = 120

// Chats whose "user" messages are not the user's: another agent's ask, a workflow's, a card attempt's, a website visitor's.
const SKIPPED = ['asked', 'workflow', 'workflowTest', 'attempt', 'embed'] as const

// Words and marks that join steps: "check X, then run Y and post Z".
const STEP_MARKS =
  /(\bthen\b|\bafter that\b|\bafterwards\b|\bnext\b|\bfinally\b|\bonce (?:done|that)\b|\band (?:then )?(?:post|send|run|open|push|create|update|check|commit|deploy|merge|tell|notify|share|write|make|add)\b|->|→|=>|&&|;|\n\s*(?:\d+[.)]|[-*•])\s|ثم|بعدين|بعد ذلك)/giu

/** A cheap guess that a request asks for more than one step; no call is made when too few pass. */
export function multiStep(text: string): boolean {
  const t = text.trim()
  if (t.length < 25 || t.length > 4000 || t.startsWith('/')) return false
  const marks = t.match(STEP_MARKS)?.length ?? 0
  const commas = (t.match(/,/g) ?? []).length
  return marks >= 1 || commas >= 2
}

/** The typed requests worth reading from one chat's items, newest first. */
export function requestsOf(items: readonly ChatItem[], max = AUTOSKILL_REQUESTS_PER_CHAT): string[] {
  const out: string[] = []
  for (let i = items.length - 1; i >= 0 && out.length < max; i--) {
    const it = items[i]
    // A message sent through a command or a card is already repeatable.
    if (!typedByUser(it) || it.command || it.todo || it.cardAsk) continue
    if (multiStep(it.text)) out.push(it.text.trim())
  }
  return out
}

const cut = (s: string, max: number): string => {
  const chars = [...s.replace(/\s+/g, ' ').trim()]
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('')
}

export interface AutoskillDeps {
  store: AutoskillStore
  chats: Pick<ChatStore, 'get' | 'list' | 'loadItems'>
  /** The app-wide switch (Settings › Replies › Autoskill). */
  enabled(): Promise<boolean>
  /** Existing user skill names: never offered again. */
  skillNames(): Promise<string[]>
  /** Null: no answer (claude missing, a failure, the timeout, an abort); nothing is stored then. */
  read(input: AutoskillInput, signal: AbortSignal): Promise<AutoskillPattern[] | null>
  changed(): void
  now(): number
}

/** Autoskill (docs/architecture/autoskill.md): finds multi-step requests typed in several chats and offers each once. */
export class AutoskillService {
  private timer: ReturnType<typeof setTimeout> | null = null
  private abort: AbortController | null = null
  private running: Promise<void> | null = null
  private closed = false

  constructor(private readonly d: AutoskillDeps) {}

  start(): void {
    if (this.closed || this.timer) return
    const tick = (delay: number): void => {
      this.timer = setTimeout(() => {
        void this.sweep()
          .catch((e: unknown) => console.error('autoskill sweep failed:', (e as NodeJS.ErrnoException)?.code ?? 'error'))
          .finally(() => {
            if (!this.closed) tick(AUTOSKILL_SWEEP_MS)
          })
      }, delay)
      this.timer.unref?.()
    }
    tick(AUTOSKILL_FIRST_SWEEP_MS)
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.abort?.abort()
  }

  /** One pass; a second call while one runs waits for it instead of starting another. */
  sweep(): Promise<void> {
    if (!this.running) this.running = this.pass().finally(() => (this.running = null))
    return this.running
  }

  async list(): Promise<AutoskillSuggestion[]> {
    return (await this.d.store.read()).suggestions.filter((s) => s.status === 'pending')
  }

  accept(id: string): Promise<void> {
    return this.decide(id, 'accepted')
  }

  dismiss(id: string): Promise<void> {
    return this.decide(id, 'dismissed')
  }

  private async decide(id: string, status: 'accepted' | 'dismissed'): Promise<void> {
    let found = false
    await this.d.store.mutate((f) => {
      const s = f.suggestions.find((x) => x.id === id && x.status === 'pending')
      if (!s) return null
      found = true
      s.status = status
      s.decidedAt = this.d.now()
      return f
    })
    if (!found) throw new Error('That suggestion is gone.')
    this.d.changed()
  }

  private async pass(): Promise<void> {
    if (this.closed || !(await this.d.enabled())) return
    const file = await this.d.store.read()
    if (file.suggestions.filter((s) => s.status === 'pending').length >= AUTOSKILL_PENDING_MAX) return
    const now = this.d.now()
    const metas = (await this.d.chats.list())
      .filter((m) => !isPrivateChat(m))
      .filter((m) => now - m.updatedAt <= AUTOSKILL_WINDOW_MS && !m.inFlight && m.agentName !== ZUMI_BOT_NAME)
      .filter((m) => !SKIPPED.some((k) => m[k as keyof ChatMeta] !== undefined))
    // Nothing typed since the last read: the same requests would give the same answer.
    if (file.scannedAt !== null && !metas.some((m) => m.updatedAt > file.scannedAt!)) return
    const chats = [...metas].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, AUTOSKILL_CHATS_PER_SWEEP)
    const requests: AutoskillRequest[] = []
    const chatOf = new Map<string, ChatMeta>()
    const textOf = new Map<string, string>()
    for (const meta of chats) {
      if (this.closed || requests.length >= AUTOSKILL_REQUESTS_MAX) break
      if (chatSource(await this.d.chats.get(meta.id)) === 'private') continue
      let items: ChatItem[]
      try {
        items = await this.d.chats.loadItems(meta.id)
      } catch {
        continue // a chat deleted or unreadable since the list
      }
      if (chatSource(await this.d.chats.get(meta.id)) === 'private') continue
      for (const text of requestsOf(items)) {
        if (requests.length >= AUTOSKILL_REQUESTS_MAX) break
        const label = `R${requests.length + 1}`
        requests.push({ label, text })
        chatOf.set(label, meta)
        textOf.set(label, text)
      }
    }
    const markScanned = (): Promise<unknown> => this.d.store.mutate((f) => ({ ...f, scannedAt: now }))
    if (new Set([...chatOf.values()].map((m) => m.id)).size < AUTOSKILL_MIN_CHATS) {
      await markScanned()
      return
    }
    const taken = new Set([
      ...file.suggestions.map((s) => autoskillKey(s.name)),
      ...(await this.d.skillNames().catch(() => [] as string[])).map(autoskillKey)
    ])
    const current = new Map((await this.d.chats.list()).map((m) => [m.id, m]))
    for (let i = requests.length - 1; i >= 0; i--) {
      const label = requests[i].label
      if (chatSource(current.get(chatOf.get(label)!.id)) === 'open') continue
      requests.splice(i, 1)
      chatOf.delete(label)
      textOf.delete(label)
    }
    if (new Set([...chatOf.values()].map((m) => m.id)).size < AUTOSKILL_MIN_CHATS) {
      await markScanned()
      return
    }
    this.abort = new AbortController()
    const signal = this.abort.signal
    const patterns = await this.d.read({ requests, taken: [...taken] }, signal)
    this.abort = null
    if (signal.aborted) return // the server is closing: read again next start
    if (patterns === null) {
      // A failure is not retried until something new is typed, so a broken call never costs every sweep.
      await markScanned()
      return
    }
    const fresh = this.validate(patterns, chatOf, textOf, taken, now)
    await this.d.store.mutate((f) => {
      const room = AUTOSKILL_PENDING_MAX - f.suggestions.filter((s) => s.status === 'pending').length
      const keys = new Set(f.suggestions.map((s) => autoskillKey(s.name)))
      const add = fresh.filter((s) => !keys.has(autoskillKey(s.name))).slice(0, Math.max(0, room))
      return { ...f, scannedAt: now, suggestions: [...f.suggestions, ...add] }
    })
    if (fresh.length > 0) this.d.changed()
  }

  /** Only what the requests prove survives: labels shown, the job in enough chats, a usable name not taken. */
  private validate(
    patterns: AutoskillPattern[],
    chatOf: Map<string, ChatMeta>,
    textOf: Map<string, string>,
    taken: Set<string>,
    now: number
  ): AutoskillSuggestion[] {
    const out: AutoskillSuggestion[] = []
    for (const p of patterns) {
      const name = autoskillName(p.name)
      if (name === null || taken.has(name)) continue
      const labels = [...new Set(p.requests)].filter((l) => chatOf.has(l))
      // Newest chat first; one example per chat.
      const byChat = new Map<string, { meta: ChatMeta; text: string }>()
      for (const l of labels) {
        const meta = chatOf.get(l)!
        if (!byChat.has(meta.id)) byChat.set(meta.id, { meta, text: textOf.get(l)! })
      }
      const found = [...byChat.values()].sort((a, b) => b.meta.updatedAt - a.meta.updatedAt)
      if (found.length < AUTOSKILL_MIN_CHATS) continue
      const steps = p.steps
        .map((s) => cut(s, AUTOSKILL_STEP_MAX))
        .filter((s) => s !== '')
        .slice(0, AUTOSKILL_STEPS_MAX)
      const summary = cut(p.summary, AUTOSKILL_SUMMARY_MAX)
      if (steps.length < 2 || summary === '') continue
      // A command lives on one agent: only when every example chat is a single chat of the same agent.
      const agents = new Set(found.map((f) => (isGroup(f.meta) ? '' : f.meta.agentName)))
      const agent = agents.size === 1 && !agents.has('') ? [...agents][0] : null
      taken.add(name)
      out.push({
        id: randomUUID(),
        name,
        summary,
        steps,
        kind: p.kind === 'command' && agent !== null ? 'command' : 'skill',
        agent,
        chatIds: found.map((f) => f.meta.id),
        examples: found.slice(0, 3).map((f) => cut(f.text, AUTOSKILL_EXAMPLE_MAX)),
        createdAt: now,
        status: 'pending'
      })
    }
    return out
  }
}
