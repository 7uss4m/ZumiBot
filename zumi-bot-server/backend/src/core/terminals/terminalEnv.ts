import { processEnv } from '../processes/processService'

/** Set by the terminal or multiplexer the server itself runs in; a shell here would believe it sits inside that one. */
const OWN_TERMINAL = new Set(['TMUX', 'TMUX_PANE', 'STY', 'COLUMNS', 'LINES'])

/**
 * The env of a terminal shell: the filter of a background process (no vault key, capability, temp folder or CLI switch), less the
 * server's own terminal markers. The user's own CLAUDE_CODE_OAUTH_TOKEN stays: it is their sign-in, not a per-turn capability, and
 * without it `claude` has no login in a terminal on Docker or a VPS. A server with no locale gets UTF-8, or the shell mangles text.
 */
export function terminalEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = processEnv(base)
  for (const k of OWN_TERMINAL) delete env[k]
  if (base.CLAUDE_CODE_OAUTH_TOKEN) env.CLAUDE_CODE_OAUTH_TOKEN = base.CLAUDE_CODE_OAUTH_TOKEN
  if (!env.LANG && !env.LC_ALL) env.LANG = 'C.UTF-8'
  return env
}
