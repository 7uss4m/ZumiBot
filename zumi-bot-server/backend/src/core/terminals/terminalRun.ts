import { cleanOutput, cutLines } from '@zumibot/shared/processes'
import { RUN_OUTPUT_MAX, type RunEnd } from '@zumibot/shared/runBlocks'
import type { RunEndEvent } from '../processes/processService'
import { scrubText } from '../vault/scrub'

/**
 * A Run in a terminal tab (docs/architecture/run-blocks.md): `/bin/sh` shows the command, runs it in the user's login shell,
 * prints an end marker with its exit code, then becomes an interactive login shell, so the tab stays open after it.
 * $1 the user's shell, $2 the command, $3 the terminal id. The markers are OSC 777 sequences: xterm draws nothing for them.
 * `trap :` (a handler, not an ignore, which children would inherit) keeps the wrapper alive when Ctrl-C stops the command.
 */
const SCRIPT = [
  'trap : INT QUIT',
  'printf \'\\033[2m$ %s\\033[0m\\n\' "$2"',
  'printf \'\\033]777;zumibot-run;%s;start\\007\' "$3"',
  '"$1" -lc "$2"',
  's=$?',
  'printf \'\\033]777;zumibot-run;%s;end;%d\\007\' "$3" "$s"',
  'trap - INT QUIT',
  'exec "$1" -l'
].join('\n')

export function runShell(shell: string, command: string, id: string): { file: string; args: string[] } {
  return { file: '/bin/sh', args: ['-c', SCRIPT, 'zumibot-run', shell, command, id] }
}

/** Enough raw text for RUN_OUTPUT_MAX once escapes are stripped. */
const KEEP_CHARS = RUN_OUTPUT_MAX * 4

/** Reads a Run tab's output: what the command printed between the two markers, and its exit code. */
export class RunCapture {
  private started = false
  private text = ''
  private cut = false
  private code: number | null = null
  private readonly start: string
  private readonly end: string

  constructor(id: string) {
    this.start = `\x1b]777;zumibot-run;${id};start\x07`
    this.end = `\x1b]777;zumibot-run;${id};end;`
  }

  get done(): boolean {
    return this.code !== null
  }

  /** Returns the exit code once the end marker arrived (once only), else null. */
  feed(data: string): number | null {
    if (this.code !== null) return null
    this.text += data
    if (!this.started) {
      const at = this.text.indexOf(this.start)
      if (at < 0) {
        // The shown command line only; a marker split across chunks stays in the kept tail.
        if (this.text.length > KEEP_CHARS) this.text = this.text.slice(-this.start.length)
        return null
      }
      this.started = true
      this.text = this.text.slice(at + this.start.length)
    }
    const at = this.text.indexOf(this.end)
    if (at >= 0) {
      const m = /^(\d+)\x07/.exec(this.text.slice(at + this.end.length))
      if (m) {
        this.text = this.text.slice(0, at)
        this.code = Number(m[1])
        return this.code
      }
    }
    if (this.text.length > KEEP_CHARS) {
      this.text = this.text.slice(-KEEP_CHARS)
      this.cut = true
    }
    return null
  }

  output(): { text: string; cut: boolean } {
    return { text: this.started ? this.text : '', cut: this.cut }
  }
}

/** What the terminal service reports when a Run tab's command ends, before the output is cleaned and scrubbed. */
export type TerminalRunEnd = Omit<RunEndEvent, 'output' | 'cut'> & { raw: string; rawCut: boolean }

/** The run's end as the Run results and the audit take it: output cleaned, scrubbed before long lines are cut, at most RUN_OUTPUT_MAX. */
export function terminalRunEvent(e: TerminalRunEnd, scrub: ReadonlyMap<string, string>): RunEndEvent {
  const { raw, rawCut, ...rest } = e
  let cut = rawCut
  let text = e.end === null ? '' : cutLines(scrubText(cleanOutput(raw), scrub), 2000)
  if (cut) text = text.replace(/^[^\n]*\n/, '')
  if (Buffer.byteLength(text) > RUN_OUTPUT_MAX) {
    text = Buffer.from(text)
      .subarray(-RUN_OUTPUT_MAX)
      .toString('utf8')
      .replace(/^[^\n]*\n/, '')
    cut = true
  }
  return { ...rest, command: scrubText(e.command, scrub), output: text, cut: e.end === null ? false : cut }
}

/** How a Run tab's command ended, for the event. `end` null: no message (archive, shutdown, idle and the like). */
export function terminalRunEnding(
  how: { kind: 'marker'; code: number } | { kind: 'closed' } | { kind: 'exit'; code: number } | { kind: 'other'; by: string }
): { end: RunEnd | null; outcome: RunEndEvent['outcome']; error: string | null } {
  switch (how.kind) {
    case 'marker':
    case 'exit':
      return {
        end: { kind: 'exit', code: how.code },
        outcome: how.code === 0 ? 'ok' : 'error',
        error: how.code === 0 ? null : `exit code ${how.code}`
      }
    case 'closed':
      return { end: { kind: 'stopped', by: 'user' }, outcome: 'interrupted', error: 'stopped by the user' }
    case 'other':
      return { end: null, outcome: 'interrupted', error: how.by === 'idle' ? 'stopped when idle' : `stopped at ${how.by}` }
  }
}
