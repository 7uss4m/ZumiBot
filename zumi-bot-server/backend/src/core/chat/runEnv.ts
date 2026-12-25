// Bash's own timeout is 2 min (max 10). With background tasks off, a build longer than that had no way through but a
// background process, whose start always asks: one-shot builds and test runs showed up as process cards. A value the
// server's own env already sets wins.
export const BASH_TIMEOUTS: Record<string, string> = { BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '1800000' }

const PROXY_ENV = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']
const LOOPBACK = '127.0.0.1'

/**
 * ZumiBot's bridges are served on this machine's loopback (core/ipc/bridgeHttp.ts). With a proxy in the env the CLI sends its
 * MCP requests through it unless NO_PROXY names the host (checked on CLI 2.1.352: the bridge failed to connect), and a proxy
 * cannot reach this loopback. Each spelling keeps its own list, else the other's.
 */
export function withLoopbackNoProxy<T extends Record<string, string | undefined>>(env: T): T {
  if (!PROXY_ENV.some((name) => env[name])) return env
  const add = (list: string | undefined) => {
    const hosts = (list ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
    return hosts.includes(LOOPBACK) ? (list as string) : [...hosts, LOOPBACK].join(',')
  }
  return { ...env, NO_PROXY: add(env.NO_PROXY ?? env.no_proxy), no_proxy: add(env.no_proxy ?? env.NO_PROXY) }
}

// Background tasks (async subagents, run_in_background, Monitor) keep the CLI alive past its result and start turns of
// their own that stdin, closed at the result, cannot answer: the chat stayed running after the reply.
export function claudeRunEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined>): Record<string, string | undefined> {
  return withLoopbackNoProxy({ ...BASH_TIMEOUTS, ...env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' })
}
