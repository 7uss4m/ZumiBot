import type { AgentSummary, ChatMeta, ChatPush, ChatWorktree } from '@zumibot/shared/types'
import type { HubState } from '@zumibot/shared/hub'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import { hubAssignees } from '../core/hub/hubBoard'
import { HubClient } from '../core/hub/hubClient'
import { HubOwner, PeerChatLinks } from '../core/hub/hubOwner'
import { HubWorker } from '../core/hub/hubWorker'
import { HubRoutines } from '../core/hub/hubRoutines'
import { HubRuns } from '../core/hub/hubRoutinesLocal'
import { HubWorkflows } from '../core/hub/hubWorkflows'
import { HubMiniApps } from '../core/hub/hubMiniApps'
import { HubNightShift } from '../core/hub/hubNightShift'
import type { NightShift } from '../core/nightShift/nightShift'
import { HubAppCalls, HubAppCopier, HubAppEvents } from '../core/hub/hubMiniAppsLocal'
import type { MiniAppBridge } from '../core/miniapps/miniAppBridge'
import type { MiniAppStore, MiniAppStoreLike } from '../core/miniapps/miniAppStore'
import { HubSteps } from '../core/hub/hubWorkflowsLocal'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { PeerStore } from '../core/peers/peerStore'
import type { ChatStore } from '../core/store/chatStore'
import type { TodoService } from '../core/todos/todoService'
import type { WiringContext } from './context'

/**
 * The hub (docs/architecture/hub.md), in two steps. `wireHubEarly`, before the board: the client this server's board
 * calls go through (its peer store is bound once the peers are wired, and reads as "no hub" until then) and the links
 * of paired servers' chats the board's rules read. `wireHubLate`, once the handlers exist: the owner side the peer
 * routes answer with, and the worker that pulls cards given to this server's agents.
 */
export function wireHubEarly() {
  let peers: PeerStore | null = null
  const stateFns = new Set<(s: HubState) => void>()
  const client = new HubClient({
    store: {
      hub: () => peers?.hub() ?? null,
      outbound: () => (peers ? peers.outbound() : Promise.resolve([])),
      tokenOf: (id) => (peers ? peers.tokenOf(id) : Promise.resolve(null)),
      updateOutbound: (id, patch) => (peers ? peers.updateOutbound(id, patch) : Promise.resolve(false))
    },
    onState: (s) => stateFns.forEach((f) => f(s))
  })
  const links = new PeerChatLinks()
  // Filled late: the board changes long before the owner exists (at the start's migration, say).
  let owner: HubOwner | null = null
  return {
    client,
    links,
    bindPeers: (p: PeerStore) => {
      peers = p
    },
    onState: (f: (s: HubState) => void) => stateFns.add(f),
    boardChanged: () => owner?.changed(),
    setOwner: (o: HubOwner) => {
      owner = o
    }
  }
}

export interface HubLateNeeds {
  early: ReturnType<typeof wireHubEarly>
  peers: PeerStore
  todos: TodoService
  /** The server's own RPC handlers, unrouted: a paired server's call runs on this server's board. */
  handlers: Record<string, (...args: unknown[]) => Promise<unknown>>
  agents(): Promise<AgentSummary[]>
  folderOf(agent: string): Promise<string | null>
  isFolder(path: string): Promise<boolean>
  place(agent: string, dir: string): Promise<{ cwd: string; worktree?: ChatWorktree }>
  chats: Pick<ChatStore, 'get' | 'create' | 'update' | 'loadItems'>
  files: Pick<AttachmentStore, 'stageBytes'>
  submit(chatId: string, text: string, staged: string[]): Promise<unknown>
  running(chatId: string): boolean
  stop(chatId: string): void
  push(p: ChatPush): void
  bootId: string
  routineStore: RoutineStore
  runner: Pick<RoutineRunner, 'run'>
  /** The Routines view refetches (from the hub or here). */
  routinesChanged(): void
  workflowStore: Pick<WorkflowStore, 'get'>
  workflowRunner: Pick<WorkflowRunner, 'peerSlots' | 'takePeerSlot' | 'reportPeerSlot'>
  /** The Workflows view refetches (from the hub or here). */
  workflowsChanged(): void
  /** A hub step's message, sent under messageId; resolves once its turn has ended. */
  submitStep(chatId: string, text: string, messageId: string): Promise<unknown>
  freshFolder(): Promise<string>
  newId(): string
  /** This server's own apps store (the hub's side answers from it). */
  /** This server's own apps store (the hub's apps when this server is the hub). */
  miniAppStore: MiniAppStoreLike & Pick<MiniAppStore, 'hubCopied' | 'markHubCopied'>
  /** The apps store and bridge everything here uses (the hub's apps while the Apps module is on). */
  appStore: Pick<MiniAppStoreLike, 'get'>
  appBridge: Pick<MiniAppBridge, 'readFile' | 'confirmAsk' | 'ask'>
  /** The hub's Night Shift (late: built after the hub). */
  nightShift(): NightShift | null
  inboxChanged(): void
  miniAppsChanged(): void
  miniAppDataChanged(p: { id: string; updatedAt: number | null }): void
}

export function wireHubLate(ctx: Pick<WiringContext, 'broadcast' | 'undo' | 'now'>, needs: HubLateNeeds) {
  const { early, peers } = needs
  const owner = new HubOwner(
    {
      todos: needs.todos,
      call: (method, args) => {
        const fn = needs.handlers[method]
        if (!fn) return Promise.reject(new Error('Unknown method'))
        return fn(...args)
      },
      agents: needs.agents,
      folderOf: needs.folderOf,
      links: early.links
    },
    needs.bootId
  )
  early.setOwner(owner)
  // The hub's routines for paired servers (their `routines:*` calls run on this server's own handlers).
  const routines = new HubRoutines({
    store: needs.routineStore,
    call: (method, args) => {
      const fn = needs.handlers[method]
      if (!fn) return Promise.reject(new Error('Unknown method'))
      return fn(...args)
    },
    peerAgentError: (peer, agent) => {
      const r = owner.peerAgent([peer], agent)
      return r && 'error' in r ? r.error : null
    },
    changed: needs.routinesChanged
  })
  // This server's side: the hub's runs for its agents and chats.
  const runs = new HubRuns({ client: early.client, store: needs.routineStore, runner: needs.runner })
  // The hub's workflows for paired servers, and this server's side: the hub's step jobs for its agents.
  const workflows = new HubWorkflows({
    store: needs.workflowStore,
    runner: needs.workflowRunner,
    call: (method, args) => {
      const fn = needs.handlers[method]
      if (!fn) return Promise.reject(new Error('Unknown method'))
      return fn(...args)
    },
    peerAgentError: (peer, agent) => {
      const r = owner.peerAgent([peer], agent)
      return r && 'error' in r ? r.error : null
    }
  })
  // The hub's apps for paired servers, and this server's side: the Apps view follows the hub's changes.
  const miniapps = new HubMiniApps({
    store: needs.miniAppStore,
    call: (method, args) => {
      const fn = needs.handlers[method]
      if (!fn) return Promise.reject(new Error('Unknown method'))
      return fn(...args)
    },
    changed: needs.miniAppsChanged,
    online: (label) => owner.online(label),
    wake: () => owner.changed(),
    newId: needs.newId
  })
  const nightshift = new HubNightShift({
    night: () => needs.nightShift(),
    call: (method, args) => {
      const fn = needs.handlers[method]
      if (!fn) return Promise.reject(new Error('Unknown method'))
      return fn(...args)
    },
    inboxChanged: needs.inboxChanged
  })
  const appCalls = new HubAppCalls({ client: early.client, store: needs.appStore, bridge: needs.appBridge })
  const appCopier = new HubAppCopier({ client: early.client, local: needs.miniAppStore, changed: needs.miniAppsChanged })
  const appEvents = new HubAppEvents({
    client: early.client,
    changed: needs.miniAppsChanged,
    dataChanged: needs.miniAppDataChanged
  })
  const steps = new HubSteps({
    client: early.client,
    chats: needs.chats,
    submit: needs.submitStep,
    running: needs.running,
    stop: needs.stop,
    freshFolder: needs.freshFolder,
    newId: needs.newId
  })
  const changed = (): void => ctx.broadcast({ event: 'todos:changed', payload: { rev: -1 } })
  const others = {
    on: () => early.client.routinesOn() || early.client.workflowsOn() || early.client.appsOn() || early.client.missionsOn(),
    changed: () => {
      // The hub's shift and its reports: every tab here refetches the panel and the Inbox.
      if (early.client.missionsOn()) {
        ctx.broadcast({ event: 'nightShift:changed', payload: {} })
        ctx.broadcast({ event: 'inbox:changed', payload: {} })
      }
      if (early.client.routinesOn()) needs.routinesChanged()
      if (early.client.workflowsOn()) needs.workflowsChanged()
      void appEvents.changed().catch(() => undefined)
      void appCopier.run().catch(() => undefined)
    },
    pull: async () => {
      await Promise.all([runs.pull().catch(() => undefined), steps.pull().catch(() => undefined), appCalls.pull().catch(() => undefined)])
    }
  }
  const worker = new HubWorker({
    client: early.client,
    chats: needs.chats,
    agents: needs.agents,
    folderOf: needs.folderOf,
    isFolder: needs.isFolder,
    place: needs.place,
    submit: needs.submit,
    running: needs.running,
    stop: needs.stop,
    push: needs.push,
    files: needs.files,
    changed,
    others,
    now: ctx.now
  })
  worker.start()
  /** The hub answers again: what failed to load while it was away loads now, here and in every tab. */
  const reload = (): void => {
    if (early.client.boardOn()) {
      changed()
      void worker.pull().catch(() => undefined)
    }
    if (!others.on()) return
    others.changed()
    void others.pull().catch(() => undefined)
  }
  early.onState((s) => {
    if (s === 'ok') reload()
  })
  ctx.undo.push('hubWorker', async () => worker.close())
  // The hub's state at start, so Settings and the board show it before the first call.
  void early.client.check().catch(() => undefined)
  return {
    owner,
    worker,
    routines,
    runs,
    workflows,
    steps,
    miniapps,
    nightshift,
    /** Agents of other servers a card here may go to: the hub's, and those that servers using this one as theirs offer. */
    assignees: async () => [...(await hubAssignees(early.client).catch(() => [])), ...owner.offeredBy(await peers.inboundList())],
    /** On this hub: the agents paired servers marked mine offer, as `name@label`. */
    offered: async (): Promise<string[]> => owner.offeredBy(await peers.inboundList()).map((a) => a.name),
    /** On this hub: `name@label` is an agent a paired server offered. */
    peerAgent: async (assignee: string) => owner.peerAgent(await peers.inboundList(), assignee),
    reload,
    /** A board switch moved: the board refetches (from the hub or back here) and the worker wakes. */
    hubMoved: () => {
      changed()
      worker.wake()
    },
    cardFile: (id: string) => (early.client.boardOn() ? early.client.file(id) : null),
    chatOf: (id: string): Promise<ChatMeta | null> => needs.chats.get(id)
  }
}
