import { parseTwinOutput, TWIN_SCHEMA, TWIN_SYSTEM_PROMPT, twinPrompt, type TwinPromptInput, type TwinVerdict } from '@zumibot/shared/twin'
import { runJsonCall } from '../chat/moderator'
import type { RunCost } from '../usage/runCost'

/** The agent waits on the card meanwhile; past this the user is told instead. */
export const TWIN_TIMEOUT_MS = 60_000

export function twinArgs(): string[] {
  return [
    '-p',
    '--model',
    'sonnet',
    '--tools',
    '',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--output-format',
    'json',
    '--json-schema',
    TWIN_SCHEMA,
    '--system-prompt',
    TWIN_SYSTEM_PROMPT
  ]
}

/** One twin decision: no tools, no session; the home folder is only where the call starts. */
export function runTwin(o: {
  source: 'private' | 'open'
  bin: string
  cwd: string
  env?: NodeJS.ProcessEnv
  input: TwinPromptInput
  signal: AbortSignal
  onCost?(cost: RunCost, id: string | null): void
}): Promise<TwinVerdict | null> {
  if (o.source === 'private') return Promise.resolve(null)
  return runJsonCall({
    source: o.source,
    bin: o.bin,
    cwd: o.cwd,
    env: o.env,
    signal: o.signal,
    onCost: o.onCost,
    args: twinArgs(),
    stdin: twinPrompt(o.input),
    timeoutMs: TWIN_TIMEOUT_MS,
    parse: (stdout) => parseTwinOutput(stdout, o.input.questions)
  })
}
