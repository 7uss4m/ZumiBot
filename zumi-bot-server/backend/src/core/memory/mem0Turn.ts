import { isAbsolute } from 'node:path'
import type { BrowserRuntime } from '../browser/browserRuntime'
import { claudeMcpConfig, type McpServerSpec } from '../ipc/mcpSpec'
import type { SemanticMemoryConfig } from './semanticRecall'

export const MEM0_SERVER = 'mem0'
export const MEM0_TOOL_PREFIX = `mcp__${MEM0_SERVER}__`

export interface Mem0Turn {
  mcp: McpServerSpec
  args: string[]
  env: Record<string, string>
  prompt: string
}

type Runtime = Pick<BrowserRuntime, 'node' | 'mem0BridgeEntry' | 'electronNode'>

/**
 * Builds the optional per-agent Mem0 MCP bridge spec for a chat turn.
 * Returns null whenever Mem0 MCP is disabled or no memory endpoint URL is configured.
 */
export function createMem0Turn(runtime: Runtime, cfg: SemanticMemoryConfig, agentName: string): Mem0Turn | null {
  if (!cfg.mcp || cfg.provider !== 'mem0' || !cfg.url.trim()) return null
  if (!isAbsolute(runtime.mem0BridgeEntry) || !isAbsolute(runtime.node)) return null
  const passEnv = ['ZUMIBOT_MEMORY_URL', 'ZUMIBOT_AGENT_NAME', 'ZUMIBOT_MEMORY_INCLUDE_SHARED']
  const env: Record<string, string> = {
    ZUMIBOT_MEMORY_URL: cfg.url.trim(),
    ZUMIBOT_AGENT_NAME: agentName,
    ZUMIBOT_MEMORY_INCLUDE_SHARED: cfg.includeShared ? '1' : '0'
  }
  if (cfg.token) {
    passEnv.push('ZUMIBOT_MEMORY_TOKEN')
    env['ZUMIBOT_MEMORY_TOKEN'] = cfg.token
  }
  const mcp: McpServerSpec = {
    name: MEM0_SERVER,
    command: runtime.node,
    args: [runtime.mem0BridgeEntry],
    passEnv,
    fixedEnv: runtime.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    alwaysLoad: true
  }
  const prompt = [
    `## Long-Term Memory (Mem0 MCP — agent: ${agentName})`,
    '- Use `mem0_search` to look up stored facts; it searches this agent’s private memories and your shared user profile by default.',
    '- Use `mem0_add` to save durable facts, preferences, or project rules (`scope: "agent"` for this agent only, or `scope: "shared"` for user-wide facts).',
    '- Use `mem0_list` / `mem0_delete` to inspect or remove outdated facts.'
  ].join('\n')
  return {
    mcp,
    args: ['--mcp-config', JSON.stringify(claudeMcpConfig(mcp))],
    env,
    prompt
  }
}
