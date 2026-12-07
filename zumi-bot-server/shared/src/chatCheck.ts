/** A chat's check command (see docs/architecture/chat-check.md). Pure rules and wire types. */
import { commandError } from './processes'
import { runResultText, type RunEnd } from './runBlocks'

export const CHECK_ROUNDS_MIN = 1
export const CHECK_ROUNDS_MAX = 10
export const CHECK_ROUNDS_DEFAULT = 3
/** How long one check may run before the server ends it (a hung test watcher must not hold the loop for 12 hours). */
export const CHECK_TIMEOUT_MIN = 30

/** What the user attached: run `command` after each turn, and send a failure back at most `rounds` times in a row. */
export interface ChatCheck {
  command: string
  rounds: number
}

/**
 * Where the loop stands. `round`: failures sent back since the user's last message. running: the check runs now;
 * passed: its last run exited 0; failing: it failed and the agent has it; gaveUp: it failed after the last round, so it
 * waits for the user; stopped: the user's Stop or a restart ended it, nothing was sent.
 */
export interface ChatCheckState {
  status: 'running' | 'passed' | 'failing' | 'gaveUp' | 'stopped'
  round: number
  processId: string | null
  at: number
}

export const CHECK_REFUSALS = {
  rounds: `Rounds must be a whole number from ${CHECK_ROUNDS_MIN} to ${CHECK_ROUNDS_MAX}.`,
  room: 'A check command is for single chats only.'
}

/** The refusal for a check the user typed, or null when it is fine. */
export function checkError(c: ChatCheck): string | null {
  const bad = commandError(c.command)
  if (bad) return bad
  if (c.command.includes('\n')) return 'The check command must be one line.'
  if (!Number.isInteger(c.rounds) || c.rounds < CHECK_ROUNDS_MIN || c.rounds > CHECK_ROUNDS_MAX) return CHECK_REFUSALS.rounds
  return null
}

/** Whether a failure in this state goes back to the agent: only while rounds are left. */
export const roundsLeft = (check: ChatCheck, state: ChatCheckState | undefined): boolean => (state?.round ?? 0) < check.rounds

/**
 * The hidden message that hands a failed check to the agent: one fixed line on what it is and which round, then the
 * CLI's own `!command` format (as a Run result), so the agent reads the output as a command it knows.
 */
export function checkResultText(r: { command: string; output: string; cut: boolean; end: RunEnd; round: number; rounds: number }): string {
  const last = r.round >= r.rounds
  const head =
    `The chat's check command failed after your last reply (round ${r.round} of ${r.rounds}). Fix what it reports; ` +
    (last ? 'this is the last round: if it still fails, the user takes over.' : 'it runs again after your reply.')
  return `${head}\n${runResultText({ command: r.command, output: r.output, cut: r.cut, end: r.end })}`
}

/** The chip's text for a state, e.g. "Check failing · 2/3". */
export function checkLabel(check: ChatCheck, state: ChatCheckState | undefined): { text: string; tone: 'idle' | 'busy' | 'ok' | 'bad' } {
  switch (state?.status) {
    case 'running':
      return { text: state.round > 0 ? `Checking · ${state.round}/${check.rounds}` : 'Checking', tone: 'busy' }
    case 'passed':
      return { text: 'Check passed', tone: 'ok' }
    case 'failing':
      return { text: `Check failing · ${state.round}/${check.rounds}`, tone: 'bad' }
    case 'gaveUp':
      return { text: `Check still failing after ${check.rounds}`, tone: 'bad' }
    default:
      return { text: 'Check', tone: 'idle' }
  }
}
