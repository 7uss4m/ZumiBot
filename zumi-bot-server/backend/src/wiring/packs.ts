import { userInfo } from 'node:os'
import { join } from 'node:path'
import { engineCaps } from '@zumibot/shared/engine'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { agentSaveChecks } from '../core/agents/agentSaveChecks'
import type { AgentStore } from '../core/agents/agentStore'
import { OLD_BUILT_IN_NAMES } from '../core/agents/oldBuiltIn'
import { PackService } from '../core/packs/packService'
import type { routineEditing } from '../core/routines/routineEditing'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ChatStore } from '../core/store/chatStore'
import { trashPath } from '../core/trash'
import type { VaultStore } from '../core/vault/vaultStore'
import type { workflowEditing } from '../core/workflows/workflowEditing'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import { aguiAllowLocal } from '../devEnv'
import type { WiringContext } from './context'

export interface PacksNeeds {
  agents: AgentStore
  chats: ChatStore
  vault: VaultStore
  routineStore: RoutineStore
  workflowStore: WorkflowStore
  routineEdit: ReturnType<typeof routineEditing>
  workflowEdit: ReturnType<typeof workflowEditing>
}

/** Agent packs (docs/architecture/agent-packs.md): export reads the real stores, import writes through the editors' code. */
export function wirePacks(ctx: Pick<WiringContext, 'dataDir' | 'home' | 'claudeDir'>, needs: PacksNeeds) {
  const { dataDir, home, claudeDir } = ctx
  const { agents, chats, vault, routineStore, workflowStore, routineEdit, workflowEdit } = needs
  // Agent packs (docs/architecture/agent-packs.md): export reads the real stores; the user skills folder follows CLAUDE_CONFIG_DIR as the CLI does.
  const skillsRoot = join(claudeDir, 'skills')
  const packs = new PackService(
    {
      agents,
      workflows: workflowStore,
      routines: routineStore,
      chats,
      vault,
      skillsRoot,
      home: home,
      user: userInfo().username,
      version: __SERVER_VERSION__,
      now: () => Date.now()
    },
    {
      // Import writes through the same editing code the editors use, and agents through the store (never `agents:save`, which
      // records launch trust: a pack's launch stays unconfirmed).
      agents,
      workflows: workflowEdit,
      routines: routineEdit,
      vault,
      chats,
      skillsRoot,
      stashRoot: join(dataDir, 'pack-stash'),
      trash: (p) => trashPath(p, home, () => new Date()),
      reservedNames: () => [ZUMI_BOT_NAME, ...OLD_BUILT_IN_NAMES],
      saveChecks: (fields, o) => agentSaveChecks(fields, { caps: engineCaps, aguiEndpoint: { allowLocal: aguiAllowLocal() } }, o),
      // Codes only: an error message may hold a path or a value of the pack.
      log: (step, code) => console.error(`pack import failed at ${step}: ${code}`)
    }
  )
  return { packs }
}
