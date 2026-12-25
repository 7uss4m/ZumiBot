import { isAbsolute } from 'node:path'
import type { BrowserRuntime } from '../browser/browserRuntime'
import { claudeMcpConfig, type McpServerSpec } from '../ipc/mcpSpec'
import { MEM0_CAPABILITY_ENV, type Mem0Http } from './mem0Http'
import { resolveUserId } from './mem0Tools'
import type { SemanticMemoryConfig } from './semanticRecall'

export const MEM0_SERVER = 'mem0'
export const MEM0_TOOL_PREFIX = `mcp__${MEM0_SERVER}__`

export interface Mem0Turn {
  mcp: McpServerSpec
  args: string[]
  env: Record<string, string>
  prompt: string
  /** Ends the turn's HTTP capability (none without `http`). */
  dispose(): void
}

type Runtime = Pick<BrowserRuntime, 'node' | 'mem0BridgeEntry' | 'electronNode'>

/**
 * Builds the optional per-agent Mem0 MCP bridge spec for a chat turn.
 * Returns null whenever Mem0 MCP is disabled or no memory endpoint URL is configured.
 */
export function createMem0Turn(runtime: Runtime, cfg: SemanticMemoryConfig, agentName: string, http?: Mem0Http): Mem0Turn | null {
  if (!cfg.mcp || cfg.provider !== 'mem0' || !cfg.url.trim()) return null
  if (!isAbsolute(runtime.mem0BridgeEntry) || !isAbsolute(runtime.node)) return null
  const passEnv = ['ZUMIBOT_MEMORY_URL', 'ZUMIBOT_AGENT_NAME', 'ZUMIBOT_MEMORY_INCLUDE_SHARED']
  const env: Record<string, string> = {
    ZUMIBOT_MEMORY_URL: cfg.url.trim(),
    ZUMIBOT_AGENT_NAME: agentName,
    ZUMIBOT_MEMORY_INCLUDE_SHARED: cfg.includeShared ? '1' : '0',
    // Mem0 replaces Claude Code's file memory in ZumiBot runs: that one is keyed by folder, so agents in different folders never
    // share it, and its long built-in instructions win over the Mem0 block below. Set only on ZumiBot's own runs, so plain Claude
    // Code sessions keep their file memory. Not in passEnv: the bridge itself does not need it.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
  }
  if (cfg.token) {
    passEnv.push('ZUMIBOT_MEMORY_TOKEN')
    env['ZUMIBOT_MEMORY_TOKEN'] = cfg.token
  }
  const memUserId = cfg.userId?.trim() || process.env['ZUMIBOT_MEMORY_USER_ID']?.trim()
  if (memUserId) {
    passEnv.push('ZUMIBOT_MEMORY_USER_ID')
    env['ZUMIBOT_MEMORY_USER_ID'] = memUserId
  }
  const cfId = process.env['ZUMIBOT_MEMORY_CF_CLIENT_ID']?.trim()
  const cfSecret = process.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET']?.trim()
  if (cfId && cfSecret) {
    passEnv.push('ZUMIBOT_MEMORY_CF_CLIENT_ID', 'ZUMIBOT_MEMORY_CF_CLIENT_SECRET')
    env['ZUMIBOT_MEMORY_CF_CLIENT_ID'] = cfId
    env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET'] = cfSecret
  }
  // Served in this process for Claude runs: the token names this turn's config, read as the bridge process reads its env.
  const grant = http?.issue({
    baseUrl: env['ZUMIBOT_MEMORY_URL']!,
    token: (cfg.token ?? '').trim(),
    cfClientId: cfId && cfSecret ? cfId : '',
    cfClientSecret: cfId && cfSecret ? cfSecret : '',
    userId: resolveUserId(memUserId),
    defaultAgent: agentName.trim(),
    defaultIncludeShared: cfg.includeShared
  })
  if (grant) env[MEM0_CAPABILITY_ENV] = grant.token
  const mcp: McpServerSpec = {
    name: MEM0_SERVER,
    command: runtime.node,
    args: [runtime.mem0BridgeEntry],
    passEnv,
    fixedEnv: runtime.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    alwaysLoad: true,
    ...(grant && http ? { http: { url: http.url, tokenEnv: MEM0_CAPABILITY_ENV } } : {})
  }
  const prompt = [
    `## Long-Term Memory (Mem0 — agent: ${agentName})`,
    'Mem0 is your only long-term memory, shared with the user’s other ZumiBot agents. Claude Code’s file memory is off in this chat: never write `MEMORY.md` or memory files, even if other instructions describe them.',
    '- Facts relevant to the message may be added before each turn. Before work that depends on earlier decisions, preferences or project facts, also search with `mem0_search`.',
    '- Save with `mem0_add`, without being asked, when the user states a preference, corrects how you work, makes or confirms a decision, or you learn a durable fact that the repo, its docs or git history do not already hold. One standalone fact per call; name the project it is about (for example “Nora: …”), and give absolute dates.',
    '- Use `scope: "shared"` for what any agent could need (who the user is, their machines and accounts, a project’s decisions and conventions), and `scope: "agent"` only for what concerns your own role and way of working.',
    '- When a saved fact changes or proves wrong, find it with `mem0_search` or `mem0_list`, delete it with `mem0_delete`, then save the new one.',
    '- Never save a password, token or key (save where it is kept instead), what only matters to this chat, or anything the user asked to keep private.'
  ].join('\n')
  return {
    mcp,
    args: ['--mcp-config', JSON.stringify(claudeMcpConfig(mcp))],
    env,
    prompt,
    dispose: () => grant?.revoke()
  }
}
