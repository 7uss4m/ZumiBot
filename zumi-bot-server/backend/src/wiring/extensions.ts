import { CONNECTOR_IDS } from '@zumibot/shared/connectors'
import { NO_EXTENSIONS } from '@zumibot/shared/extensions'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentStore } from '../core/agents/agentStore'
import { keyVarInUse } from '../core/claudeStatus'
import type { ConnectorStore } from '../core/connectors/connectorStore'
import { ConnectorsService } from '../core/connectors/connectorsService'
import {
  buildAgentRunConfig,
  buildOwnMcpSpecs,
  NO_OWN_MCP,
  NO_RUN_CONFIG,
  type AgentRunConfig,
  type OwnMcpSpecs
} from '../core/extensions/agentRunConfig'
import { ExtensionsService } from '../core/extensions/extensionsService'
import { trashPath } from '../core/trash'
import { vaultEnvOf } from '../core/vault/vaultEnv'
import type { VaultStore } from '../core/vault/vaultStore'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface ExtensionsNeeds {
  agents: AgentStore
  connectorStore: ConnectorStore
  vault: VaultStore
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  codexLocate(): Promise<string | null>
}

/**
 * Servers, plugins, skills and hooks (docs/architecture/extensions.md), the claude.ai connectors' switches
 * (connectors.md), and agentRunConfig: what each agent run adds from both. The three need each other; closures order them.
 */
export function wireExtensions(ctx: Pick<WiringContext, 'home' | 'broadcast'>, needs: ExtensionsNeeds) {
  const { agents, connectorStore, vault, claude, runEnv } = needs
  const { home } = ctx
  // What a run of an agent adds for its file's servers, plugins, skills and hooks, read fresh each time (a Save applies from the
  // next run). Zumi Bot has none. A Vault that cannot be opened leaves out every own server naming a key. The probe passes
  // serversOff: false and skillsOff: false, so a server or a skill the agent turned off still shows and can be switched back on.
  // Every agent run also denies the catalog connectors the agent has not switched on (Zumi Bot: all of them, never any), even
  // an agent without a readable file. The probe's serversOff: false leaves that deny out too, so a switched-off connector still shows.
  const agentRunConfig = async (agent: string, opts?: { serversOff?: boolean; skillsOff?: boolean }): Promise<AgentRunConfig> => {
    if (agent === ZUMI_BOT_NAME)
      return opts?.serversOff === false ? NO_RUN_CONFIG : buildAgentRunConfig(NO_EXTENSIONS, [], { connectorsOff: CONNECTOR_IDS })
    const ext = await agents.extensionsOf(agent)
    // A run that needs catalog names (GitHub has none of its own, a renamed or "(2)" connector another) waits a bounded time for the
    // start-up read, or retries a failed one; the probe passes serversOff: false, uses no rules, and must not wait on a home read.
    const on = connectorStore.onFor(agent)
    if (opts?.serversOff !== false && (on === null || on.length > 0)) await connectors.ready(10_000)
    const connectorsOff = connectorStore.offFor(agent)
    if (ext === null) return buildAgentRunConfig(NO_EXTENSIONS, [], { ...opts, connectorsOff, connectorServers: connectors.serverNames() })
    const status = vault.status()
    return buildAgentRunConfig(ext, status === 'keyMissing' || status === 'keyMismatch' ? 'locked' : vault.grantedTo(agent), {
      ...opts,
      connectorsOff,
      connectorServers: connectors.serverNames()
    })
  }
  const agentOwnMcp = async (agent: string): Promise<OwnMcpSpecs> => {
    if (agent === ZUMI_BOT_NAME) return NO_OWN_MCP
    const ext = await agents.extensionsOf(agent)
    if (ext === null) return NO_OWN_MCP
    const status = vault.status()
    return buildOwnMcpSpecs(ext, status === 'keyMissing' || status === 'keyMismatch' ? 'locked' : vault.grantedTo(agent))
  }
  // What a folder or an agent loads (asked of the CLI, only when a page asks), and the page's writes to the user's Claude Code config.
  const extensions = new ExtensionsService({
    locate: async () => {
      const bin = await claude.locate()
      if (bin) await runEnv.ready()
      return bin
    },
    locateCodex: needs.codexLocate,
    env: async () => {
      await runEnv.ready()
      return runEnv.env()
    },
    // The user's settings.json, skills and .claude.json follow CLAUDE_CONFIG_DIR of env(), the env every CLI run gets.
    home,
    agents: () => agents.list(),
    extensionsOf: (agent) => agents.extensionsOf(agent),
    // The same source as a main run's API key env (`keyEnv` in ChatService), so the probe's servers see what a run's do.
    agentKeys: async (agent) => vaultEnvOf(vault.grantedTo(agent)).env,
    runConfig: (agent, opts) => agentRunConfig(agent, opts),
    trash: (p) => trashPath(p, home, () => new Date()),
    now: () => Date.now(),
    // A Claude Code page write can add or remove a catalog server, so the connectors page refetches too.
    onChanged: () => {
      ctx.broadcast({ event: 'extensions:changed', payload: null })
      ctx.broadcast({ event: 'connectors:changed', payload: null })
    },
    log: (line) => console.error(line)
  })
  // The claude.ai connectors' switches: the catalog is read from the home loadout, the switch-over runs once after listen.
  const connectors = new ConnectorsService({
    store: connectorStore,
    loadout: (refresh, keep = true) => (keep ? extensions.loadout(home, null, refresh) : extensions.peek(home)),
    agents: () => agents.list(),
    extensionsOf: (agent) => agents.extensionsOf(agent),
    // The variable's name only, never its value.
    keyVar: async () => {
      await runEnv.ready()
      return keyVarInUse(runEnv.env())
    },
    now: Date.now,
    onChanged: () => ctx.broadcast({ event: 'connectors:changed', payload: null }),
    log: (line) => console.error(line)
  })
  // A grant or a locked Vault changes which of an agent's own servers a run starts, so a cached card would be wrong.
  vault.onChange(() => extensions.forget())
  return { agentRunConfig, agentOwnMcp, extensions, connectors }
}
