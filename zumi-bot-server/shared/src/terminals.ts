/** Interactive shells a user opens for a chat or room (see docs/architecture/terminals.md). Pure wire types, limits and rules; no node: imports, the frontend uses it too. */

export type TerminalState = 'running' | 'ended'
export type TerminalEndedBy = 'user' | 'exit' | 'archive' | 'remove' | 'idle' | 'shutdown' | 'off'

/** A terminal as clients see it: never its pid or the machine facts the server keeps beside it. */
export interface TerminalInfo {
  id: string
  chatId: string
  title: string
  cwd: string
  startedAt: number
  endedAt: number | null
  state: TerminalState
  exitCode: number | null
  endedBy: TerminalEndedBy | null
  cols: number
  rows: number
  /** Set on a tab a Run button opened: the block's message and command, and the command's exit code once it ended (docs/architecture/run-blocks.md). */
  run?: TerminalRun
}

export interface TerminalRun {
  messageId: string
  command: string
  /** False while the command runs; the shell stays open after it. */
  done: boolean
  /** The command's exit code once done; null while it runs or when the tab ended first. */
  exitCode: number | null
}

/** What attaching returns: the record plus the screen so far, as terminal output to replay. */
export interface TerminalAttach {
  info: TerminalInfo
  snapshot: string
}

export interface TerminalsAvailability {
  available: boolean
  enabled: boolean
  reason: string | null
}

export const TERMINAL_MAX_RUNNING = 6
export const TERMINAL_IDLE_MS = 12 * 60 * 60 * 1000
export const TERMINAL_ENDED_KEEP_MS = 24 * 60 * 60 * 1000
export const TERMINAL_SCROLLBACK = 5000
/** Characters per terminal:input call. */
export const TERMINAL_INPUT_MAX = 64 * 1024
export const TERMINAL_COLS = { min: 2, max: 500 }
export const TERMINAL_ROWS = { min: 1, max: 300 }
const TITLE_MAX = 40

export function isTerminalId(v: unknown): v is string {
  return typeof v === 'string' && /^t_[0-9a-f]{10}$/.test(v)
}

function inRange(v: unknown, r: { min: number; max: number }): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= r.min && v <= r.max
}

/** Args come from untyped JSON, so anything but an integer inside the bounds is refused. */
export function terminalSize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  if (!inRange(cols, TERMINAL_COLS)) throw new TypeError(`cols must be an integer from ${TERMINAL_COLS.min} to ${TERMINAL_COLS.max}`)
  if (!inRange(rows, TERMINAL_ROWS)) throw new TypeError(`rows must be an integer from ${TERMINAL_ROWS.min} to ${TERMINAL_ROWS.max}`)
  return { cols, rows }
}

/** Keystrokes keep their control bytes (Ctrl-C, arrows); the message never quotes the value, it may hold a secret. */
export function terminalInput(v: unknown): string {
  if (typeof v !== 'string') throw new TypeError('input must be a string')
  if (v.length > TERMINAL_INPUT_MAX) throw new TypeError('input too long')
  return v
}

/* eslint-disable no-control-regex -- stripping control bytes is the point */
const OSC_PREFIX = /\x1b\]\d*;?/g
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g
const STRING_TERMINATOR = /\x1b\\/g
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g
/* eslint-enable no-control-regex */

/** A tab title from the title a shell sets (with or without its OSC wrapper): printable text only, cut to 40, `shell N` when nothing is left. */
export function terminalTitle(raw: string, index: number): string {
  const clean = raw.replace(OSC_PREFIX, '').replace(CSI, '').replace(STRING_TERMINATOR, '').replace(CONTROLS, '').trim()
  const cut = Array.from(clean).slice(0, TITLE_MAX).join('').trim()
  return cut || `shell ${index}`
}

/** Tab order: oldest first. */
export function sortTerminals(list: TerminalInfo[]): TerminalInfo[] {
  return [...list].sort((a, b) => a.startedAt - b.startedAt)
}
