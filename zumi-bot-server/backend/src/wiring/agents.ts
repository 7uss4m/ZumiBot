import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { RoutineDef, WorkflowDef } from '@zumibot/shared/definitionHistory'
import type { SidebarLayout } from '@zumibot/shared/sidebarLayout'
import type { LaunchTrust } from '../core/acp/launchTrust'
import type { AgentStore } from '../core/agents/agentStore'
import { createAgentsSync } from '../core/agents/agentsSync'
import { ensureZumiBot } from '../core/agents/zumiBot'
import type { createBrowserApplication } from '../core/browser/browserApplication'
import type { RecordingStore, recordingHooks } from '../core/browser/recordingStore'
import type { SideQuestions } from '../core/btw/sideQuestions'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { ChannelStore } from '../core/channels/channelStore'
import type { ChatService } from '../core/chat/chatService'
import type { CouncilService } from '../core/chat/councilService'
import type { GroupService } from '../core/chat/groupService'
import type { AgentCoach } from '../core/coach/agentCoach'
import type { CoachStore } from '../core/coach/coachStore'
import type { ConnectorStore } from '../core/connectors/connectorStore'
import type { DesktopApplication } from '../core/desktop/desktopApplication'
import type { DispatchService } from '../core/dispatch/dispatchService'
import { HistoryStore } from '../core/history/historyStore'
import { logHistoryError } from '../core/history/keepHistory'
import { renameRoutineDef, renameWorkflowDef } from '../core/history/renameAgent'
import type { MemoryTurns } from '../core/memory/memoryTurns'
import type { ProcessService } from '../core/processes/processService'
import type { RatingStore } from '../core/ratings/ratingStore'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ApprovalStore } from '../core/store/approvalStore'
import type { PeerStore } from '../core/peers/peerStore'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { SidebarStore } from '../core/store/sidebarStore'
import type { UsageService } from '../core/usage/usageService'
import type { VaultStore } from '../core/vault/vaultStore'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'
import type { EmbedAgentHooks } from './embeds'

export interface AgentsNeeds {
  agents: AgentStore
  chats: ChatStore
  approvals: ApprovalStore
  launchTrust: LaunchTrust
  connectorStore: ConnectorStore
  vault: VaultStore
  recordings: RecordingStore
  recordingFollows: ReturnType<typeof recordingHooks>
  channelStore: ChannelStore
  miniAppStore?: { renameAgent(from: string, to: string): Promise<void> }
  peers: Pick<PeerStore, 'renameAgent' | 'dropAgent' | 'exposedAgents'>
  memoryTurns: MemoryTurns
  side: SideQuestions
  groupService: GroupService
  council: CouncilService
  chatService: ChatService
  dispatch: DispatchService
  browsers: Awaited<ReturnType<typeof createBrowserApplication>>
  desktops: DesktopApplication
  processes: ProcessService
  usage: UsageService
  spendCaps: SpendCaps
  feed: ItemsFeed
  settings: SettingsStore
  coachStore: CoachStore
  coachChanged(): void
  agentCoach: AgentCoach
  turnTimes: { renameAgent(from: string, to: string): Promise<void> }
  ratingStore: Pick<RatingStore, 'renameAgent'>
  twin: { renameAgent(from: string, to: string): Promise<void> }
  sidebar: SidebarStore
  sidebarChanged(layout: SidebarLayout): void
  routineStore: RoutineStore
  routinesChanged(): void
  workflowStore: WorkflowStore
  workflowsChanged(): void
  // Scoped invites: one that names an agent that is renamed away or removed ends with it.
  invites: { agentGone(name: string): Promise<void>; agents(): string[] }
  // Website embeds follow their agent's file (docs/architecture/website-embed.md).
  embeds: EmbedAgentHooks
}

/**
 * Agents (docs/architecture/agents.md): the saved-history stores, renameAgent (every store and running service that names
 * an agent, in an order that matters) and the agents-folder sync that calls it.
 */
export function wireAgents(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'broadcast'>, needs: AgentsNeeds) {
  const { config, dataDir } = ctx
  const {
    agents,
    chats,
    approvals,
    launchTrust,
    connectorStore,
    vault,
    recordings,
    recordingFollows,
    channelStore,
    peers,
    memoryTurns,
    side,
    groupService,
    council,
    chatService,
    dispatch,
    browsers,
    desktops,
    processes,
    usage,
    spendCaps,
    feed,
    settings,
    coachStore,
    coachChanged,
    agentCoach,
    ratingStore,
    twin,
    sidebar,
    sidebarChanged,
    routineStore,
    routinesChanged,
    workflowStore,
    workflowsChanged,
    invites,
    embeds
  } = needs
  // Caught and logged by message only (never an item): a vault or connector-switch write failure must not stop the renames after it.
  const writeFailed =
    (what: string) =>
    (err: unknown): void =>
      console.error(`${what} failed:`, err instanceof Error ? err.message : 'unknown error')
  const routineHistory = new HistoryStore<RoutineDef>(join(dataDir, 'history', 'routines'), {
    newId: randomUUID,
    now: Date.now,
    label: 'routines'
  })
  const workflowHistory = new HistoryStore<WorkflowDef>(join(dataDir, 'history', 'workflows'), {
    newId: randomUUID,
    now: Date.now,
    label: 'workflows'
  })
  const renameAgent = async (from: string, to: string): Promise<void> => {
    // The names exposed to peers move in memory at once too, so the removal pass finds them moved; the write is queued.
    peers.renameAgent(from, to)
    // First: memory moves synchronously, so a reply asking meanwhile sees the new name.
    await approvals.renameAgent(from, to)
    await needs.turnTimes.renameAgent(from, to).catch(writeFailed('moving turn times'))
    // Caught like the stores below: an embeds.json failure must not skip the renames after it.
    await embeds.rename(from, to).catch(writeFailed('moving website embeds'))
    // The confirmed launch follows the agent; caught, and by code only (the file holds commands and arguments).
    await launchTrust.rename(from, to).catch(() => console.error('moving the agent launch failed'))
    // Also synchronous in memory; caught, so a failed write never stops the renames after it.
    await connectorStore.renameAgent(from, to).catch(writeFailed('moving connector switches'))
    await vault.renameAgent(from, to).catch(writeFailed('moving vault grants'))
    await recordingFollows.renamed(from, to).catch(writeFailed('moving browser recordings'))
    await channelStore.renameAgent(from, to).catch(writeFailed('moving channel switches'))
    memoryTurns.renamed(from, to)
    // Running group rooms first, so none of them saves the old name back over the rewritten chats.
    side.renameAgent(from, to)
    groupService.renameAgent(from, to)
    council.renameAgent(from, to)
    chatService.renameAgent(from, to)
    dispatch.renameAgent(from, to)
    // Both start together; the sync job awaits them before its removal pass.
    await Promise.all([browsers.renameAgent(from, to), desktops.renameAgent(from, to)])
    await chats.renameAgent(from, to)
    await needs.miniAppStore?.renameAgent(from, to).catch(() => console.error('renaming mini-app creators failed'))
    // The "started by" label of each process, after stored chats; caught, since a process list is no reason to fail a rename.
    await processes.renameAgent(from, to).catch(() => console.error('renaming process owners failed'))
    await usage.renameAgent(from, to)
    await spendCaps
      .renameAgent(from, to)
      .catch((err) => console.error('renaming spend caps failed:', err instanceof Error ? err.message : err))
    feed.reset()
    await settings.renameAgent(from, to)
    // Caught like the stores below: a coach.json failure must not skip the renames after it.
    await coachStore.renameAgent(from, to).then(coachChanged, writeFailed('renaming coach agents'))
    await ratingStore.renameAgent(from, to).catch(writeFailed('renaming reply ratings'))
    await twin.renameAgent(from, to).catch(writeFailed('renaming twin examples'))
    const layout = await sidebar.renameAgent(from, to)
    if (layout) sidebarChanged(layout)
    // Last and caught: a routines-store failure must not skip the renames above.
    await routineStore
      .renameAgent(from, to)
      .then(routinesChanged, (err) => console.error('renaming routine agents failed:', err instanceof Error ? err.message : err))
    await workflowStore
      .renameAgent(from, to)
      .then(workflowsChanged, (err) => console.error('renaming workflow agents failed:', err instanceof Error ? err.message : err))
    // An invite for the old name would reach nothing, or later a different agent of that name. Caught inside.
    await invites.agentGone(from)
    // So a restored version names the agent as it is called now.
    await routineHistory.rewrite((def) => renameRoutineDef(def, from, to)).catch(logHistoryError)
    await workflowHistory.rewrite((def) => renameWorkflowDef(def, from, to)).catch(logHistoryError)
  }
  const sync = createAgentsSync({
    ensureBuiltIn: () => ensureZumiBot(config.agentsDir),
    list: () => agents.list(),
    rename: renameAgent,
    removed: async (names) => {
      await Promise.all([browsers.removeAgents(names), desktops.removeAgents(names)])
      await approvals.forgetAgents(names)
      await vault.forgetAgents(names).catch(writeFailed('dropping vault grants'))
      await recordingFollows.removed(names).catch(writeFailed('dropping browser recordings'))
      await connectorStore.forgetAgents(names).catch(writeFailed('dropping connector switches'))
      await channelStore.forgetAgents(names).catch(writeFailed('dropping channel switches'))
      // Off, never deleted: the owner picks another agent to turn them on again.
      await embeds.removed(names).catch(writeFailed('turning off website embeds'))
      await launchTrust.remove(names).catch(() => console.error('dropping agent launches failed'))
      await coachStore.forgetAgents(names).then(coachChanged, writeFailed('dropping coach suggestions'))
      // A deleted agent leaves every peer's exposed list; one at a time, each caught.
      for (const n of names) await peers.dropAgent(n).catch(writeFailed('dropping exposed peer agents'))
      for (const n of names) await invites.agentGone(n)
    },
    remembered: () => [
      ...new Set([
        ...approvals.agents(),
        ...browsers.agents(),
        ...desktops.agents(),
        ...vault.agents(),
        ...recordings.agents(),
        ...connectorStore.agents(),
        ...launchTrust.agents(),
        ...coachStore.agents(),
        ...embeds.agents(),
        ...peers.exposedAgents(),
        ...invites.agents()
      ])
    ],
    notify: (renamed) => {
      ctx.broadcast({ event: 'agents:changed', payload: renamed })
      // Any agent file change, an agents:save included: a switch turned off aborts a running check.
      agentCoach.agentsChanged().catch(() => console.error('agent coach switch check failed'))
    },
    onError: (err) => console.error('agents sync failed:', err)
  })
  return { routineHistory, workflowHistory, renameAgent, sync }
}
