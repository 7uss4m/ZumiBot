import { chatSource, isPrivateChat } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { parseQuestions } from '@zumibot/shared/questions'
import type { RatingsFile } from '@zumibot/shared/ratings'
import type { TodoItem, TodoQuestion } from '@zumibot/shared/todos'
import type { TwinAnswerMark, TwinMark, TwinQuestion } from '@zumibot/shared/twin'
import type { QuestionAnswers } from '@zumibot/shared/types'
import type { ChatTwin } from '../core/chat/chatService'
import type { NotifyService } from '../core/notify/notifyService'
import type { ChatStore } from '../core/store/chatStore'
import { runTwin } from '../core/twin/twinCall'
import { TwinReporter } from '../core/twin/twinReporter'
import { twinQuestionsOf } from '../core/twin/twinHarvest'
import { TwinService, type TwinResult } from '../core/twin/twinService'
import { TwinStore } from '../core/twin/twinStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface TwinNeeds {
  chats: Pick<ChatStore, 'get' | 'list' | 'loadItems'>
  ratings: { read(): Promise<RatingsFile> }
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
  notify: Pick<NotifyService, 'twinReport'>
  // Late: the zone is caps', built after the twin; the reporter starts once the server is up.
  timeZone: () => Promise<string>
}

const markOf = (r: TwinResult): TwinMark =>
  r.answer ? { state: 'answered', entry: r.entry, confidence: r.verdict.confidence, why: r.verdict.why } : { state: 'passed', why: r.why }

const failed = (what: string) => (err: unknown) => console.error(`${what} failed:`, (err as { code?: unknown } | null)?.code ?? 'error')

/** The user's twin (docs/architecture/twin.md): twin.json, its decisions on question cards and task cards, and what it learns from. */
export async function wireTwin(ctx: Pick<WiringContext, 'dataDir' | 'home' | 'broadcast'>, needs: TwinNeeds) {
  const store = new TwinStore(join(ctx.dataDir, 'twin.json'))
  const twin = new TwinService({
    store,
    chats: needs.chats,
    ratingNotes: async () => {
      const privateIds = new Set((await needs.chats.list()).filter(isPrivateChat).map((m) => m.id))
      return (await needs.ratings.read()).ratings
        .filter((r) => !r.private && !privateIds.has(r.chatId))
        .filter((r) => r.rating !== null && (r.note ?? '').trim() !== '')
        .sort((a, b) => (b.ratedAt ?? b.updatedAt) - (a.ratedAt ?? a.updatedAt))
        .map((r) => ({ agent: r.agent, rating: r.rating!, note: r.note! }))
    },
    call: async (chatId, input, signal) => {
      const bin = await needs.claude.locate()
      if (!bin) return null
      await needs.runEnv.ready()
      return runTwin({
        source: chatSource(await needs.chats.get(chatId)),
        bin,
        cwd: ctx.home,
        env: needs.runEnv.env(),
        input,
        signal,
        onCost: (c, id) => needs.usage.recordModerator(chatId, c, id, Date.now())
      })
    },
    now: () => Date.now(),
    newId: () => randomUUID(),
    // No payload: a decision's text never rides an event.
    changed: () => ctx.broadcast({ event: 'twin:changed', payload: {} }),
    reportChanged: () => void reporter.changed()
  })
  // Started by app.ts once the channels run, so a report missed while the server was off reaches them too.
  const reporter = new TwinReporter({
    store,
    timeZone: () => needs.timeZone(),
    now: () => Date.now(),
    send: (r) => needs.notify.twinReport(r),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    log: (line) => console.error(line)
  })
  await twin.init().catch(failed('reading twin.json'))

  const chatTwin: ChatTwin = {
    holds: () => twin.enabled(),
    decide: async ({ chatId, agent, input, context }, signal) => {
      const parsed = parseQuestions(input)
      const questions = twinQuestionsOf(input)
      if (!parsed || !questions) return { mark: { state: 'passed', why: 'Could not read the questions, so they are yours.' } }
      const r = await twin.consider({ chatId, agent, where: 'card', context, questions }, signal)
      if (!r) return null
      if (!r.answer) return { mark: markOf(r) }
      // Keyed by each question's full text, as the CLI asked it (the twin read a cut copy).
      const answers: QuestionAnswers = {}
      parsed.questions.forEach((q, n) => {
        const picks = r.verdict.answers[n]
        answers[q.text] = q.multiSelect ? picks : picks[0]
      })
      return { answers, mark: markOf(r) }
    },
    learn: (agent, input, answers) => void twin.learnCard(agent, input, answers).catch(failed('twin learning')),
    dropped: (entry, why) => void twin.dropped(entry, why).catch(failed('twin drop'))
  }

  /** A task agent's questions, weighed before they go on its card: answers in order, or null to ask the user. */
  const boardAnswer = async (o: {
    chatId: string
    agent: string
    todoId: string
    context: string
    questions: { text: string; options: string[] }[]
  }): Promise<{ answers: string[]; mark: TwinAnswerMark } | null> => {
    if (!twin.enabled()) return null
    const questions: TwinQuestion[] = o.questions.map((q) => ({
      text: q.text,
      options: q.options,
      multi: false,
      kind: q.options.length > 0 ? 'choice' : 'text'
    }))
    const r = await twin.consider(
      { chatId: o.chatId, agent: o.agent, where: 'board', todoId: o.todoId, context: o.context, questions },
      new AbortController().signal
    )
    if (!r?.answer) return null
    return {
      answers: r.verdict.answers.map((picks) => picks.join(', ')),
      mark: { entry: r.entry, confidence: r.verdict.confidence, why: r.verdict.why }
    }
  }

  /** The user's own answers on a task card teach the twin; its own never do. */
  const boardAnswered = (item: TodoItem, answered: TodoQuestion[]): void => {
    const mine = answered.filter((q) => q.answer !== null && q.answer.twin === undefined)
    if (mine.length === 0 || !item.task) return
    void twin
      .learnBoard(
        item.task.agent,
        mine.map((q) => ({ text: q.text, options: q.options, answer: q.answer!.text }))
      )
      .catch(failed('twin learning'))
  }

  return { twin, reporter, chatTwin, twinBoard: { twinAnswer: boardAnswer, onAnswered: boardAnswered } }
}
