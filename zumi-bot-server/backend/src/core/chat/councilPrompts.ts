import { displayName } from '@zumibot/shared/agentName'
import { ENGINE_LABEL, type Engine } from '@zumibot/shared/engine'

export interface SynthesisEntry {
  name: string
  engine: Engine
  answer: string | null
  critique: string | null
}

// Closing tags inside quoted text are escaped so an answer cannot end its own block early.
const escapeClose = (text: string, tag: string): string => text.replace(new RegExp(`</${tag}>`, 'gi'), `<\\/${tag}>`)

// Text inside a <member> block: its own tag and the member's, so it can end neither block early.
const inMember = (text: string, tag: string): string => escapeClose(escapeClose(text, tag), 'member')

export const SYNTHESIS_SYSTEM = [
  'You write the final answer of a council. Several members answered the same question separately, then critiqued each other anonymously. You see every answer and critique.',
  'Write one answer for the user: the best-supported recommendation with its reasoning and trade-offs. Say where members agreed and where they disagreed, and which side you took and why.',
  'Do not hand the question back to the members and do not mention tools. A member with no answer or critique simply did not take part: work with the rest.'
].join('\n')

/** System prompt of a council member: it answers alone, so it must not address the others. */
export function councilBriefing(role: string): string {
  return [
    'You are an independent adviser in a council. Other advisers answer the same question separately and you cannot see them. They are anonymous.',
    'Give your best answer with your reasoning and the trade-offs. Do not @mention anyone: nobody will act on a mention.',
    'Do not name yourself, your model, its vendor or your engine in your answer: the others critique it without knowing who wrote it.',
    'Only your final message is read, so put the whole answer in it.',
    ...(role.trim() ? [`The user set this role for you:\n${role.trim()}`] : [])
  ].join('\n\n')
}

export function answerMessage(question: string, previousFinal: string | null): string {
  if (previousFinal === null) return question
  return [
    'The council gave this answer to the previous question. Treat it as background: the new question wins over it.',
    `<previous-council-answer>\n${escapeClose(previousFinal, 'previous-council-answer')}\n</previous-council-answer>`,
    question
  ].join('\n\n')
}

/** Others' answers in a random order under labels, so a member cannot tell who wrote what. */
export function critiqueMessage(question: string, others: readonly string[], random: () => number = Math.random): string {
  const shuffled = [...others]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  const blocks = shuffled.map((text, i) => `<answer label="${String.fromCharCode(65 + i)}">\n${escapeClose(text, 'answer')}\n</answer>`)
  return [
    `The question was:\n${question}`,
    'Other advisers answered it separately. Their answers, in no particular order:',
    ...blocks,
    'Critique each answer: what is right, what is wrong or missing, and its risks. Then say whether your own view changed. End with your updated recommendation in one short paragraph. Do not guess who wrote which answer.'
  ].join('\n\n')
}

export function synthesisArgs(): string[] {
  return [
    '-p',
    '--model',
    'opus',
    '--tools',
    '',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--output-format',
    'json',
    '--system-prompt',
    SYNTHESIS_SYSTEM
  ]
}

export function synthesisPrompt(question: string, entries: readonly SynthesisEntry[]): string {
  const members = entries.map((e) =>
    [
      `<member name="${displayName(e.name)}" engine="${ENGINE_LABEL[e.engine]}">`,
      `<answer>\n${e.answer === null ? '(no answer)' : inMember(e.answer, 'answer')}\n</answer>`,
      `<critique>\n${e.critique === null ? '(no critique)' : inMember(e.critique, 'critique')}\n</critique>`,
      '</member>'
    ].join('\n')
  )
  return [`Question:\n${question}`, ...members, "Write the council's final answer."].join('\n\n')
}

export function parseSynthesis(stdout: string): string | null {
  let root: { is_error?: unknown; result?: unknown } | null
  try {
    root = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!root || typeof root !== 'object' || root.is_error) return null
  return typeof root.result === 'string' && root.result.trim() ? root.result : null
}
