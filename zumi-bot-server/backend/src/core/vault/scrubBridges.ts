import type { BrowserHandoff } from '@zumibot/shared/browser'
import type { AskIpcService } from '../asks/askIpc'
import type { TodoWatches, WatchCall } from '../routines/watchService'
import type { TodoIpcService } from '../todos/todoIpc'
import type { TodoReminders } from '../reminders/agentReminders'
import { scrubText } from './scrub'

type ScrubOf = (agent: string) => ReadonlyMap<string, string>

/** The to-do bridge with every text an agent adds scrubbed with that agent's vault values before it is stored. */
export function scrubbedTodos(service: TodoIpcService, scrubOf: ScrubOf): TodoIpcService {
  return {
    agentList: (chatId, agent) => service.agentList(chatId, agent),
    agentAdd: (chatId, agent, turn, label, items) => {
      const scrub = scrubOf(agent)
      return service.agentAdd(
        chatId,
        agent,
        turn,
        label,
        items.map((i) => ({
          ...i,
          text: scrubText(i.text, scrub),
          ...(typeof i.group === 'string' ? { group: scrubText(i.group, scrub) } : {}),
          ...(typeof i.description === 'string' ? { description: scrubText(i.description, scrub) } : {})
        }))
      )
    },
    agentCheck: (chatId, agent, turn, ids, done) => service.agentCheck(chatId, agent, turn, ids, done),
    agentRemove: (chatId, agent, turn, ids) => service.agentRemove(chatId, agent, turn, ids),
    agentEdit: (chatId, agent, turn, items) => {
      const scrub = scrubOf(agent)
      return service.agentEdit(
        chatId,
        agent,
        turn,
        // Spread first, as add does: a field without text (priority) must reach the board unchanged.
        items.map((i) => ({
          ...i,
          ...(typeof i.text === 'string' ? { text: scrubText(i.text, scrub) } : {}),
          ...(typeof i.description === 'string' ? { description: scrubText(i.description, scrub) } : {})
        }))
      )
    },
    // A card's questions and review are the agent's text on a page the user reads, as an item's text is.
    agentAskUser: (chatId, agent, turn, questions, id) => {
      const scrub = scrubOf(agent)
      return service.agentAskUser(
        chatId,
        agent,
        turn,
        questions.map((q) => ({ text: scrubText(q.text, scrub), options: (q.options ?? []).map((o) => scrubText(o, scrub)) })),
        id
      )
    },
    agentReview: (chatId, agent, turn, summary, id) => service.agentReview(chatId, agent, turn, scrubText(summary, scrubOf(agent)), id),
    agentComment: (chatId, agent, turn, id, text) => service.agentComment(chatId, agent, turn, id, scrubText(text, scrubOf(agent))),
    agentGetFiles: (chatId, id, fileId) => service.agentGetFiles(chatId, id, fileId),
    noteReminder: (turn, r) => service.noteReminder(turn, r)
  }
}

/** The agent's `remind` with its text scrubbed with that agent's vault values: it is stored and sent as a notification. */
export function scrubbedReminders(service: TodoReminders, scrubOf: ScrubOf): TodoReminders {
  return { add: (chatId, agent, call) => service.add(chatId, agent, { ...call, text: scrubText(call.text, scrubOf(agent)) }) }
}

/** The watch tools with a watch's name, prompt and follow-up steps scrubbed with the owner agent's vault values: they are stored. */
export function scrubbedWatches(service: TodoWatches, scrubOf: ScrubOf): TodoWatches {
  const clean = (agent: string, call: WatchCall): WatchCall => {
    const scrub = scrubOf(agent)
    const t = (text: string): string => scrubText(text, scrub)
    return {
      ...call,
      name: t(call.name),
      prompt: t(call.prompt),
      ...(call.then
        ? {
            then: call.then.map((s) =>
              s.kind === 'agent' ? { ...s, prompt: t(s.prompt) } : { ...s, title: t(s.title), ...(s.body ? { body: t(s.body) } : {}) }
            )
          }
        : {})
    }
  }
  return {
    create: (chatId, agent, call) => service.create(chatId, agent, clean(agent, call)),
    edit: (chatId, agent, id, call) => service.edit(chatId, agent, id, clean(agent, call)),
    list: (chatId) => service.list(chatId),
    stop: (chatId, id) => service.stop(chatId, id)
  }
}

/** The ask bridge with each message and side question scrubbed with the owner agent's vault values: they become another chat's text. */
export function scrubbedAsks(service: AskIpcService, scrubOf: ScrubOf): AskIpcService {
  return {
    ask: (owner, call, signal) => service.ask(owner, { ...call, message: scrubText(call.message, scrubOf(owner.agent())) }, signal),
    sideAsk: (owner, call, signal) =>
      service.sideAsk(owner, { ...call, question: scrubText(call.question, scrubOf(owner.agent())) }, signal)
  }
}

type HandoffCreate<O, X extends unknown[], R> = (owner: O, onHandoff: (handoff: BrowserHandoff) => Promise<void>, ...rest: X) => Promise<R>

/**
 * Browser or desktop turns whose handoff cards get their reason scrubbed with the owner agent's vault values before they are
 * stored: the reason is the agent's text from `request_user_action`, over a bridge, never through the stream's scrub.
 */
export function scrubbedHandoffs<O, X extends unknown[], R, T extends { create: HandoffCreate<O, X, R> }>(
  turns: T & { create: HandoffCreate<O, X, R> },
  scrubOf: ScrubOf
): T {
  const create: HandoffCreate<O, X, R> = (owner, onHandoff, ...rest) =>
    turns.create(owner, (h) => onHandoff({ ...h, reason: scrubText(h.reason, scrubOf(h.agent)) }), ...rest)
  return { ...turns, create }
}
