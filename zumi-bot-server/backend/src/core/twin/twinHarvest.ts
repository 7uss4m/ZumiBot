import { isPrivateChat } from '@zumibot/shared/privateChat'
import { parseQuestions, QUESTION_TOOL } from '@zumibot/shared/questions'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { TWIN_ANSWER_MAX, TWIN_OPTION_MAX, TWIN_TEXT_MAX, type TwinExample, type TwinQuestion } from '@zumibot/shared/twin'
import { asksUser } from '../chat/replyOptions'

/** A user reply longer than this is a new instruction, not an answer to the question before it. */
export const CHAT_ANSWER_MAX = 500

const cut = (s: string, max: number): string => {
  const chars = [...s.trim()]
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('')
}

// Chats where the "user" messages are not the user's own words: another agent's ask, a website visitor, a workflow.
const NOT_THE_USER = ['asked', 'embed', 'workflow', 'workflowTest'] as const

export function harvestsChat(meta: ChatMeta): boolean {
  return !isPrivateChat(meta) && !NOT_THE_USER.some((k) => meta[k] !== undefined)
}

type UserItem = Extract<ChatItem, { type: 'user' }>

/** Only what the user typed: no asking agent, routine, workflow, Run result, support reply, guest or card mention. */
export function typedByUser(i: ChatItem): i is UserItem {
  return (
    i.type === 'user' &&
    i.from === undefined &&
    i.auto === undefined &&
    i.workflowSent === undefined &&
    i.run === undefined &&
    i.by === undefined &&
    i.guest === undefined &&
    i.cardAsk === undefined &&
    i.command === undefined
  )
}

/** A question card as the twin reads it, or null when the card cannot be read. */
export function twinQuestionsOf(input: unknown): TwinQuestion[] | null {
  const parsed = parseQuestions(input)
  if (!parsed) return null
  return parsed.questions.map((q) => ({
    text: cut(q.text, TWIN_TEXT_MAX),
    options: q.options.map((o) => cut(o.label, TWIN_OPTION_MAX)),
    multi: q.multiSelect,
    kind: q.kind
  }))
}

/** The examples one answered question card gives: one per question, the picks joined. */
export function cardExamples(
  agent: string,
  at: number,
  input: unknown,
  answers: Record<string, string | string[]>,
  newId: () => string
): TwinExample[] {
  const parsed = parseQuestions(input)
  if (!parsed) return []
  const out: TwinExample[] = []
  for (const q of parsed.questions) {
    const a = answers[q.text]
    const text = Array.isArray(a) ? a.join(', ') : typeof a === 'string' ? a : ''
    if (text.trim() === '') continue
    out.push({
      id: newId(),
      at,
      agent,
      question: cut(q.text, TWIN_TEXT_MAX),
      options: q.options.map((o) => cut(o.label, TWIN_OPTION_MAX)),
      answer: cut(text, TWIN_ANSWER_MAX),
      source: 'card'
    })
  }
  return out
}

const lastParagraph = (text: string): string => {
  const paras = text.split(/\n\s*\n/).filter((p) => p.trim() !== '')
  // A question followed by its list of choices: keep both.
  const tail = paras.slice(-2).join('\n\n')
  return paras.length > 1 && !/[?؟？]/.test(paras.at(-1)!) ? tail : (paras.at(-1) ?? '')
}

/**
 * Every example a stored chat holds: question cards the user answered (not the twin), and replies that ended by asking, each
 * with the short message the user typed next.
 */
export function harvestChat(meta: ChatMeta, items: readonly ChatItem[], newId: () => string): TwinExample[] {
  if (!harvestsChat(meta)) return []
  const out: TwinExample[] = []
  for (let n = 0; n < items.length; n++) {
    const i = items[n]
    if (i.type === 'approval') {
      if (i.toolName !== QUESTION_TOOL || i.status !== 'answered' || !i.answers || i.twin?.state === 'answered') continue
      out.push(...cardExamples(i.agent ?? meta.agentName, i.answeredTs ?? i.ts, i.input, i.answers, newId))
      continue
    }
    if (i.type !== 'assistant' || i.text.trim() === '' || !asksUser(i.text)) continue
    // The very next item must be the user's own short reply: anything between means the answer may be to something else.
    const next = items[n + 1]
    if (!next || !typedByUser(next)) continue
    const answer = next.text.trim()
    if (answer === '' || answer.startsWith('/') || [...answer].length > CHAT_ANSWER_MAX) continue
    out.push({
      id: newId(),
      at: next.ts,
      agent: i.agent ?? meta.agentName,
      question: cut(lastParagraph(i.text), TWIN_TEXT_MAX),
      options: [],
      answer,
      source: 'chat'
    })
  }
  return out
}
