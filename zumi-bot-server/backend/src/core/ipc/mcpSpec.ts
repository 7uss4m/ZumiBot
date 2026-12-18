/** One bridge, described once: the Claude CLI renders it as `--mcp-config` JSON, other providers render it their own way. */
export interface McpServerSpec {
  name: string
  command: string
  args: string[]
  /** Env names whose values the run's env carries (capability token, IPC path); the token stays out of argv. */
  passEnv: string[]
  /** Literal env values, such as ELECTRON_RUN_AS_NODE. */
  fixedEnv: Record<string, string>
  /** With many MCP tools the CLI defers the rest behind tool search; an agent that never searches would never reach ours. */
  alwaysLoad?: true
  timeoutMs?: number
  /**
   * The same bridge served in the server's own process (bridgeHttp.ts). A Claude run then gets it over the CLI's HTTP transport
   * and starts no bridge process (each was a ~100 MB Node). `tokenEnv` names the env value sent as the bearer: the CLI expands
   * it, so the token stays out of argv. Every other engine, and a contained run, keeps the stdio form above.
   */
  http?: { url: string; tokenEnv: string }
}

/**
 * Key order is part of the argv the CLI gets (and the prompt-cache prefix), so it is fixed: alwaysLoad, then timeout, then env
 * (stdio) or headers (http). `stdio` forces the process form: a contained run's CLI cannot reach the server's loopback.
 */
export function claudeMcpConfig(s: McpServerSpec, o: { stdio?: boolean } = {}): { mcpServers: Record<string, unknown> } {
  if (s.http && !o.stdio)
    return {
      mcpServers: {
        [s.name]: {
          type: 'http',
          url: s.http.url,
          ...(s.alwaysLoad ? { alwaysLoad: true } : {}),
          ...(s.timeoutMs !== undefined ? { timeout: s.timeoutMs } : {}),
          headers: { Authorization: 'Bearer ${' + s.http.tokenEnv + '}' }
        }
      }
    }
  const env: Record<string, string> = {}
  for (const name of s.passEnv) env[name] = '${' + name + '}'
  Object.assign(env, s.fixedEnv)
  return {
    mcpServers: {
      [s.name]: {
        type: 'stdio',
        command: s.command,
        args: s.args,
        ...(s.alwaysLoad ? { alwaysLoad: true } : {}),
        ...(s.timeoutMs !== undefined ? { timeout: s.timeoutMs } : {}),
        env
      }
    }
  }
}

/**
 * A contained run's bridge args: each `--mcp-config` value one of `specs` rendered over HTTP becomes its stdio form, so the
 * bridge runs inside the container as before. Anything else passes unchanged.
 */
export function stdioBridgeArgs(args: readonly string[], specs: readonly McpServerSpec[]): string[] {
  const swap = new Map<string, string>()
  for (const s of specs) if (s.http) swap.set(JSON.stringify(claudeMcpConfig(s)), JSON.stringify(claudeMcpConfig(s, { stdio: true })))
  return args.map((a, i) => (i > 0 && args[i - 1] === '--mcp-config' ? (swap.get(a) ?? a) : a))
}

/**
 * Stand-in for a turn that carries no bridge of its own (an unavailable browser or desktop, a merged side-run turn): its argv,
 * if any, is Claude-only. Codex must never read `.mcp` from a merged side-run turn: it takes each bridge turn's own spec, and
 * skips one with no command (codexServers in chatService.ts).
 */
export const NO_MCP: McpServerSpec = { name: '', command: '', args: [], passEnv: [], fixedEnv: {} }
