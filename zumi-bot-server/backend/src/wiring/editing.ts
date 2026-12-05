import { randomBytes } from 'node:crypto'
import type { AgentStore } from '../core/agents/agentStore'
import { AutomationService } from '../core/automations/automationService'
import type { RecordingStore } from '../core/browser/recordingStore'
import type { capEngines } from '../core/caps/capEngines'
import type { ExtensionsService } from '../core/extensions/extensionsService'
import type { HistoryStore } from '../core/history/historyStore'
import { routineEditing } from '../core/routines/routineEditing'
import type { RoutineStore } from '../core/routines/routineStore'
import type { createScheduler } from '../core/routines/scheduler'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { VaultStore } from '../core/vault/vaultStore'
import { stepRuleSaver } from '../core/workflows/stepRuleSave'
import { workflowEditing } from '../core/workflows/workflowEditing'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { RoutineDef, WorkflowDef } from '@zumibot/shared/definitionHistory'
import type { Workflow } from '@zumibot/shared/workflows'
import type { Routine } from '@zumibot/shared/routines'
import type { WiringContext } from './context'
import type { Late } from './late'

export interface EditingNeeds {
  agents: Pick<AgentStore, 'list'>
  chats: ChatStore
  settings: Pick<SettingsStore, 'get'>
  vault: Pick<VaultStore, 'itemNameFor'>
  extensions: ExtensionsService
  recordings: RecordingStore
  routineStore: RoutineStore
  workflowStore: WorkflowStore
  workflowRunner: WorkflowRunner
  scheduler: ReturnType<typeof createScheduler<Routine>>
  workflowScheduler: ReturnType<typeof createScheduler<Workflow>>
  routinesChanged(): void
  workflowsChanged(): void
  routineHistory: HistoryStore<RoutineDef>
  workflowHistory: HistoryStore<WorkflowDef>
  capEngineCheck: ReturnType<typeof capEngines>
  // Filled here: ChatService (built earlier) saves a Room step's "Allow for this step" through it.
  stepRuleSave: Late<ReturnType<typeof stepRuleSaver>>
  // Hands the service to Zumi Bot's automation socket, served since early in the start.
  setAutomations(a: AutomationService): void
}

/**
 * Saving routines and workflows: built once, so the editors' RPCs, Zumi Bot's tools and a Room step's rule save all go
 * through the same code (docs/architecture/zumi-bot-automations.md).
 */
export function wireEditing(ctx: Pick<WiringContext, 'home'>, needs: EditingNeeds) {
  const { home } = ctx
  const {
    agents,
    chats,
    settings,
    vault,
    extensions,
    recordings,
    routineStore,
    workflowStore,
    workflowRunner,
    scheduler,
    workflowScheduler,
    routinesChanged,
    workflowsChanged,
    routineHistory,
    workflowHistory,
    capEngineCheck,
    stepRuleSave,
    setAutomations
  } = needs
  // Built once: the handlers use them now, and Zumi Bot's tools save through the same code.
  const newSecret = (): string => randomBytes(32).toString('base64url')
  const routineEdit = routineEditing({
    store: routineStore,
    scheduler,
    changed: routinesChanged,
    newSecret,
    history: routineHistory,
    capEngines: capEngineCheck,
    chats
  })
  const workflowEdit = workflowEditing({
    store: workflowStore,
    runner: workflowRunner,
    scheduler: workflowScheduler,
    changed: workflowsChanged,
    newSecret,
    history: workflowHistory,
    capEngines: capEngineCheck
  })
  stepRuleSave.set(stepRuleSaver({ chats, workflows: workflowStore, save: (input) => workflowEdit.save(input) }))
  const automations = new AutomationService({
    routines: routineStore,
    workflows: workflowStore,
    routineEditing: routineEdit,
    workflowEditing: workflowEdit,
    workflowProblems: (w) => workflowRunner.problems(w),
    chats,
    recordings,
    itemName: (id, agent) => vault.itemNameFor(id, agent),
    agents: () => agents.list(),
    // The user scope only, through the Settings page's own checks and broadcast; a result never names the folder.
    skills: {
      list: () => extensions.userSkills(),
      get: async (name) => {
        const v = await extensions.skill('user', home, name)
        return { name: v.name, description: v.description, body: v.body, stamp: v.stamp }
      },
      save: (input) => extensions.saveSkill('user', home, input)
    },
    // Read per call: the zone the page last reported (else the server's), and the folders the new-chat screen would pick.
    ctx: async () => {
      const s = await settings.get()
      return {
        timeZone: s.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        folders: s.lastFolderByAgent,
        groupFolder: s.lastGroupFolder,
        home
      }
    }
  })
  setAutomations(automations)
  return { routineEdit, workflowEdit, automations }
}
