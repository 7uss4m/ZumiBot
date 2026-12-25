import { runClaude } from '../core/chat/claudeRunner'
import type { AgentStore } from '../core/agents/agentStore'
import type { ChatServiceDeps } from '../core/chat/chatService'
import { createLocalFlagsProbe } from '../core/local/localFlags'
import { startLocalRelay } from '../core/local/localRelay'
import { LocalServer } from '../core/local/localServer'
import { LocalStore } from '../core/local/localStore'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

/** Local models (docs/architecture/local-models.md): the address's store, the model server's client and a Local agent's runs. */
export function wireLocal(
  ctx: Pick<WiringContext, 'dataDir'>,
  needs: { claude: ClaudeLocator; runEnv: RunEnv; agents: Pick<AgentStore, 'localOf'> }
) {
  const { claude, runEnv, agents } = needs
  const localStore = new LocalStore(ctx.dataDir)
  const localServer = new LocalServer({ connection: () => localStore.connection() })
  const local: NonNullable<ChatServiceDeps['local']> = {
    locate: async () => {
      const bin = await claude.locate()
      if (bin) await runEnv.ready()
      return bin
    },
    ready: (model, signal) => localServer.ready(model, signal),
    relay: startLocalRelay,
    supports: createLocalFlagsProbe({ env: () => runEnv.env() }),
    baseEnv: () => runEnv.env(),
    // The env as given: the engine built it without anything that could lead the run to a hosted model.
    run: runClaude,
    definitionOf: (agent) => agents.localOf(agent)
  }
  return { localStore, localServer, local }
}
