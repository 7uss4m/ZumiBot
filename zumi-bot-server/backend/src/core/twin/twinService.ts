import { chatSource, isPrivateChat } from '@zumibot/shared/privateChat'
import {
  exampleGuarded,
  rankExamples,
  twinDecide,
  twinGuarded,
  twinStatusOf,
  twinThreshold,
  TWIN_ANSWER_MAX,
  TWIN_DEFAULTS,
  TWIN_OPTION_MAX,
  TWIN_TEXT_MAX,
  TWIN_WHY_MAX,
  type TwinDecision,
  type TwinEntry,
  type TwinExample,
  type TwinPromptInput,
  type TwinQuestion,
  type TwinSettings,
  type TwinSettingsPatch,
  type TwinStatus,
  type TwinVerdict,
  type TwinWhere
} from '@zumibot/shared/twin'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { cardExamples, harvestsChat, harvestChat } from './twinHarvest'
import type { TwinStore } from './twinStore'

/** Rating notes the twin reads with each question: the newest, so recent taste wins. */
export const TWIN_RATINGS_SHOWN = 10

export interface TwinServiceDeps {
  store: TwinStore
  chats: { list(): Promise<ChatMeta[]>; loadItems(id: string): Promise<ChatItem[]> }
  /** The newest rating notes, newest first. */
  ratingNotes(): Promise<{ agent: string; rating: 'up' | 'down'; note: string }[]>
  /** One model call; null when it could not decide (no claude, timeout, a bad answer). */
  call(chatId: string, input: TwinPromptInput, signal: AbortSignal): Promise<TwinVerdict | null>
  now(): number
  newId(): string
  /** No payload: the settings page reloads what it shows. */
  changed(): void
  /** The report's schedule was saved. */
  reportChanged(): void
}

export interface TwinAsk {
  chatId: string
  agent: string
  where: TwinWhere
  todoId?: string
  context: string
  questions: TwinQuestion[]
}

export type TwinResult = TwinDecision & { entry: string }

const cut = (s: string, max: number): string => {
  const chars = [...s.trim()]
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('')
}

const exampleKey = (e: Pick<TwinExample, 'agent' | 'question' | 'answer'>) => `${e.agent}\u0000${e.question}\u0000${e.answer}`

/** The user's twin (twin.md): answers the questions agents ask when it is sure enough, and learns from every answer the user gives. */
export class TwinService {
  // Read synchronously when a card is placed, so a card is held only while the twin is on.
  private settings: TwinSettings = { ...TWIN_DEFAULTS }
  private learning: Promise<number> | null = null

  constructor(private readonly d: TwinServiceDeps) {}

  async init(): Promise<void> {
    this.settings = (await this.d.store.read()).settings
  }

  enabled(): boolean {
    return this.settings.enabled
  }

  async status(): Promise<TwinStatus> {
    return twinStatusOf(await this.d.store.read())
  }

  async setSettings(patch: TwinSettingsPatch): Promise<TwinStatus> {
    const f = await this.d.store.mutate((f) => {
      const threshold = patch.threshold === undefined ? f.settings.threshold : (twinThreshold(patch.threshold) ?? f.settings.threshold)
      return { ...f, settings: { enabled: patch.enabled ?? f.settings.enabled, threshold, report: patch.report ?? f.settings.report } }
    })
    this.settings = f.settings
    this.d.changed()
    if (patch.report) this.d.reportChanged()
    return twinStatusOf(f)
  }

  /** The newest decisions first. */
  async entries(limit = 50): Promise<TwinEntry[]> {
    const f = await this.d.store.read()
    return f.entries.slice(-limit).reverse()
  }

  /**
   * Decides one set of questions and records the decision. Null while the twin is off. Never throws: a failure is a decision
   * to pass the questions on, so the caller always shows the user the card.
   */
  async consider(ask: TwinAsk, signal: AbortSignal): Promise<TwinResult | null> {
    if (!this.settings.enabled) return null
    const threshold = this.settings.threshold
    let decision: TwinDecision
    try {
      const guarded = twinGuarded(ask.questions)
      const file = await this.d.store.read()
      // Filtered again here: a file written before a guard word was added may still hold one.
      const examples = guarded
        ? []
        : rankExamples(
            file.examples.filter((e) => !exampleGuarded(e)),
            ask.questions,
            ask.agent
          )
      let verdict: TwinVerdict | null = null
      // No close example: nothing to go on, so no call is worth its cost.
      if (!guarded && examples.length > 0) {
        const ratings = (await this.d.ratingNotes().catch(() => [])).slice(0, TWIN_RATINGS_SHOWN)
        verdict = await this.d.call(
          ask.chatId,
          { agent: ask.agent, context: ask.context, questions: ask.questions, examples, ratings },
          signal
        )
      }
      decision = twinDecide(verdict, guarded, threshold, examples.length)
      // The card closed while the call ran: whatever it decided was never used, so it is no answer.
      if (signal.aborted && decision.answer)
        decision = {
          answer: false,
          outcome: 'passed',
          why: 'You answered first, or the reply ended.',
          confidence: decision.verdict.confidence
        }
    } catch (err) {
      console.error('twin decision failed:', (err as { code?: unknown } | null)?.code ?? 'error')
      decision = twinDecide(null, false, threshold, 1)
    }
    const entry: TwinEntry = {
      id: this.d.newId(),
      at: this.d.now(),
      chatId: ask.chatId,
      agent: ask.agent,
      where: ask.where,
      ...(ask.todoId ? { todoId: ask.todoId } : {}),
      questions: ask.questions.map((q) => ({ text: q.text, options: q.options })),
      answers: decision.answer ? decision.verdict.answers : null,
      confidence: decision.answer ? decision.verdict.confidence : decision.confidence,
      why: decision.answer ? decision.verdict.why : decision.why,
      outcome: decision.answer ? 'answered' : decision.outcome
    }
    await this.d.store
      .mutate((f) => ({ ...f, entries: [...f.entries, entry] }))
      .catch((err: unknown) => {
        console.error('saving a twin decision failed:', (err as { code?: unknown } | null)?.code ?? 'error')
      })
    this.d.changed()
    return { ...decision, entry: entry.id }
  }

  /**
   * A decision the caller could not apply (the user answered or skipped first, the turn ended, the answer did not fit the card):
   * it is kept as passed, so it is never counted, reviewed or learned from as an answer.
   */
  async dropped(entryId: string, why: string): Promise<void> {
    await this.d.store.mutate((f) => {
      const e = f.entries.find((x) => x.id === entryId)
      if (!e || e.outcome !== 'answered') return null
      const next: TwinEntry = { ...e, outcome: 'passed', answers: null, why: cut(why, TWIN_WHY_MAX) }
      return { ...f, entries: f.entries.map((x) => (x.id === entryId ? next : x)) }
    })
    this.d.changed()
  }

  /** The user answered a question card: each answer becomes an example. */
  learnCard(agent: string, input: unknown, answers: Record<string, string | string[]>): Promise<void> {
    return this.add(cardExamples(agent, this.d.now(), input, answers, () => this.d.newId()))
  }

  /** The user answered a task card's questions. */
  learnBoard(agent: string, asked: { text: string; options: string[]; answer: string }[]): Promise<void> {
    const at = this.d.now()
    return this.add(
      asked
        .filter((q) => q.answer.trim() !== '')
        .map((q) => ({
          id: this.d.newId(),
          at,
          agent,
          question: cut(q.text, TWIN_TEXT_MAX),
          options: q.options.map((o) => cut(o, TWIN_OPTION_MAX)),
          answer: cut(q.answer, TWIN_ANSWER_MAX),
          source: 'board' as const
        }))
    )
  }

  /** The user marks a twin answer right or wrong; a wrong one with the user's own answer becomes a correction, weighed double. */
  async review(entryId: string, verdict: 'right' | 'wrong', correction: string | null): Promise<TwinEntry> {
    let found: TwinEntry | null = null
    const fix = correction === null ? '' : cut(correction, TWIN_ANSWER_MAX)
    await this.d.store.mutate((f) => {
      const e = f.entries.find((x) => x.id === entryId)
      if (!e || e.outcome !== 'answered') return null
      const next: TwinEntry = { ...e, review: verdict }
      if (verdict === 'wrong' && fix !== '') next.correction = fix
      else delete next.correction
      found = next
      const entries = f.entries.map((x) => (x.id === entryId ? next : x))
      // One correction per entry: marking it again replaces the old one.
      const examples = f.examples.filter((x) => x.id !== `fix-${entryId}`)
      const correction: TwinExample = {
        id: `fix-${entryId}`,
        at: this.d.now(),
        agent: e.agent,
        question: cut(e.questions.map((q) => q.text).join('\n'), TWIN_TEXT_MAX),
        options: e.questions.length === 1 ? e.questions[0].options : [],
        answer: fix,
        source: 'correction'
      }
      // Kept on the entry for the user to read, but a guarded one is never learned.
      if (verdict === 'wrong' && fix !== '' && !exampleGuarded(correction)) examples.push(correction)
      return { ...f, entries, examples }
    })
    if (!found) throw new Error('No such twin answer')
    this.d.changed()
    return found
  }

  /** Reads every stored chat once for answers the user gave before the twin existed. One run at a time; resolves with the count added. */
  learnFromHistory(): Promise<number> {
    if (this.learning) return this.learning
    const run = (async () => {
      const found: TwinExample[] = []
      for (const meta of await this.d.chats.list()) {
        try {
          if (isPrivateChat(meta) || !harvestsChat(meta)) continue
          if (chatSource((await this.d.chats.list()).find((m) => m.id === meta.id)) === 'private') continue
          const items = await this.d.chats.loadItems(meta.id)
          if (chatSource((await this.d.chats.list()).find((m) => m.id === meta.id)) === 'private') continue
          found.push(...harvestChat(meta, items, () => this.d.newId()))
        } catch {
          // A chat that cannot be read is skipped: the rest still teach.
        }
      }
      found.sort((a, b) => a.at - b.at)
      const kept = found.filter((e) => !exampleGuarded(e))
      let added = 0
      await this.d.store.mutate((f) => {
        const seen = new Set(f.examples.map(exampleKey))
        const fresh = kept.filter((e) => {
          const k = exampleKey(e)
          if (seen.has(k)) return false
          seen.add(k)
          return true
        })
        added = fresh.length
        const examples = [...f.examples, ...fresh].sort((a, b) => a.at - b.at)
        return { ...f, examples, learnedAt: this.d.now() }
      })
      this.d.changed()
      return added
    })()
    this.learning = run.finally(() => {
      this.learning = null
    })
    return this.learning
  }

  /** An agent renamed: its examples and decisions follow it. */
  async renameAgent(from: string, to: string): Promise<void> {
    if (from === to) return
    await this.d.store.mutate((f) => {
      if (!f.examples.some((e) => e.agent === from) && !f.entries.some((e) => e.agent === from)) return null
      return {
        ...f,
        examples: f.examples.map((e) => (e.agent === from ? { ...e, agent: to } : e)),
        entries: f.entries.map((e) => (e.agent === from ? { ...e, agent: to } : e))
      }
    })
  }

  private async add(all: TwinExample[]): Promise<void> {
    // Secrets, deletes and shipping are never learned: the twin could otherwise replay a typed token or a past "yes".
    const examples = all.filter((e) => !exampleGuarded(e))
    if (examples.length === 0) return
    await this.d.store.mutate((f) => {
      const seen = new Set(f.examples.map(exampleKey))
      const fresh = examples.filter((e) => !seen.has(exampleKey(e)))
      return fresh.length === 0 ? null : { ...f, examples: [...f.examples, ...fresh] }
    })
    this.d.changed()
  }
}
