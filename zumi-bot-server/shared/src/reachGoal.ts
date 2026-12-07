/** `/reach-goal`: the agent keeps working until it says the goal is met (see docs/architecture/reach-goal.md). Pure rules and wire types. */

export const REACH_GOAL_NAME = 'reach-goal'
export const REACH_GOAL_DESCRIPTION = 'Keep the agent working until a goal is met, e.g. all tests pass'
/** How many turns the agent gets, the first one included, before it stops and waits for the user. */
export const GOAL_TRIES = 15
export const GOAL_ROOM = 'Use /reach-goal in a chat with one agent'
export const GOAL_EMPTY = 'Say what the goal is, for example: /reach-goal all tests pass'
export const GOAL_TEXT_MAX = 2000

/**
 * A chat's goal. `tries`: the agent's turns on it so far. working: the agent is on it; reached: the agent said so;
 * gaveUp: no tries left; stopped: the user stopped it, or a turn was stopped or failed.
 */
export interface ChatGoal {
  id: string // the user item that set it
  text: string
  tries: number
  max: number
  status: 'working' | 'reached' | 'gaveUp' | 'stopped'
  left?: string // what the agent last said is left; absent = it said nothing
  at: number
}

const REACHED_LINE = 'Goal reached.'
const NOT_YET_LINE = 'Goal not reached yet:'

/** The refusal for `/reach-goal <args>`, or null. */
export function goalError(args: string): string | null {
  const t = args.trim()
  if (t === '') return GOAL_EMPTY
  if (t.length > GOAL_TEXT_MAX) return `Keep the goal under ${GOAL_TEXT_MAX} characters`
  return null
}

const verdictRule = [
  'End every reply with one last line, exactly one of:',
  REACHED_LINE,
  `${NOT_YET_LINE} <what is left, in a few words>`,
  `Write "${REACHED_LINE}" only when you checked it just now and it holds.`
].join('\n')

/** What the agent reads for `/reach-goal <goal>`: the goal, how to work on it, and how to end each reply. */
export function goalPrompt(goal: string, max = GOAL_TRIES): string {
  return [
    `Goal: ${goal.trim()}`,
    '',
    `Keep working until this goal is met. Make the changes, then check the result yourself (for example run the tests and read the output). You have up to ${max} replies; after each one that does not meet the goal you are asked to go on. Don't stop to ask me unless you are truly blocked.`,
    '',
    verdictRule
  ].join('\n')
}

/** What a failed check command says when it opens a reached goal again (chat-check.md): the goal holds only once the check passes. */
export const GOAL_CHECK_LEFT = 'the check command still fails'

/** Added to a failed check's hidden message when it opened the goal again: the goal and how to end the reply. */
export function goalReopenNote(goal: ChatGoal): string {
  return [
    `The goal is open again until the check passes: ${goal.text}`,
    `This is try ${goal.tries + 1} of ${goal.max}.`,
    '',
    verdictRule
  ].join('\n')
}

/** The hidden message that sends the agent back to work after a reply that did not meet the goal. */
export function goalNudge(goal: ChatGoal): string {
  const next = goal.tries + 1
  const last = next >= goal.max
  return [
    `Keep going toward the goal: ${goal.text}`,
    `This is try ${next} of ${goal.max}${last ? ', the last one' : ''}. Pick up where you left off and check the result again.`,
    '',
    verdictRule
  ].join('\n')
}

/** What the reply's last line says: reached, or not yet with what is left (also when it says nothing). */
export function goalVerdict(reply: string): { reached: boolean; left?: string } {
  const lines = reply.split('\n').map((l) => l.replace(/[*_`>#]/g, '').trim())
  const last = [...lines].reverse().find((l) => l !== '') ?? ''
  if (/^goal reached\b/i.test(last)) return { reached: true }
  const m = /^goal not reached yet\s*:?\s*(.*)$/i.exec(last)
  const left = m?.[1]?.replace(/\.$/, '').trim()
  return left ? { reached: false, left: left.slice(0, 200) } : { reached: false }
}

/** The chip's text for a goal. */
export function goalLabel(goal: ChatGoal): { text: string; tone: 'busy' | 'ok' | 'bad' | 'idle' } {
  switch (goal.status) {
    case 'working':
      // While working, the agent is on the try after the ones done.
      return { text: `Working on goal · try ${Math.min(goal.tries + 1, goal.max)}/${goal.max}`, tone: 'busy' }
    case 'reached':
      return { text: 'Goal reached', tone: 'ok' }
    case 'gaveUp':
      return { text: `Goal not reached after ${goal.max} tries`, tone: 'bad' }
    default:
      return { text: 'Goal stopped', tone: 'idle' }
  }
}
