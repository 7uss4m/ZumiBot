import { hubAppToLocal, localPinToHub } from '@zumibot/shared/hub'
import type { MiniAppDataFeed, MiniAppRefreshEvery, PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatStore } from '../store/chatStore'
import type { MiniAppBridge } from '../miniapps/miniAppBridge'
import { refreshChatProblem, type MiniAppRefreshService } from '../miniapps/miniAppRefresh'
import type { MiniAppStoreLike } from '../miniapps/miniAppStore'
import type { Engine } from '@zumibot/shared/engine'
import type { HubClient } from './hubClient'

// This server's apps while they live on its hub (docs/architecture/hub.md). Everything above the store (the Apps view's
// RPC, the agents' `zumibot_miniapps` tools, the bridge) works unchanged on a store that reads and writes the hub's,
// in this server's names. What needs an app's chat (its files, a side question, a prompt) runs where that chat is.

type Client = Pick<HubClient, 'appsOn' | 'miniapps' | 'youAre' | 'routinesOn' | 'workflowsOn'>

export const REFRESH_NEEDS_ROUTINES = 'Turn on Routines for your hub too: an app whose chat is here refreshes through a hub routine.'

/** The store this server's apps code uses: the hub's while the Apps module is on, else its own. */
export function hubAppStore(local: MiniAppStoreLike, client: Client): MiniAppStoreLike {
  const toLocal = async (a: unknown): Promise<PinnedMiniApp | null> => {
    if (!a) return null
    const { label, you } = await client.youAre()
    return hubAppToLocal(a as PinnedMiniApp, label, you)
  }
  const hub = <T>(method: string, args: unknown[]): Promise<T> => client.miniapps(method, args) as Promise<T>
  return {
    list: async () => {
      if (!client.appsOn()) return local.list()
      const { label, you } = await client.youAre()
      return (await hub<PinnedMiniApp[]>('list', [])).map((a) => hubAppToLocal(a, label, you))
    },
    get: async (id) => (client.appsOn() ? toLocal(await hub('get', [id])) : local.get(id)),
    pin: async (input) => {
      if (!client.appsOn()) return local.pin(input)
      const { label, you } = await client.youAre()
      return (await toLocal(await hub('pin', [localPinToHub(input, label, you)])))!
    },
    update: async (id, patch) => (client.appsOn() ? toLocal(await hub('update', [id, patch])) : local.update(id, patch)),
    remove: async (id) => {
      if (!client.appsOn()) return local.remove(id)
      await hub('remove', [id])
      return true
    },
    setError: async (id, message) => (client.appsOn() ? hub<boolean>('setError', [id, message]) : local.setError(id, message)),
    clearRefresh: async (id) => (client.appsOn() ? toLocal(await hub('clearRefresh', [id])) : local.clearRefresh(id)),
    // The hub keeps its own names; a rename here moves this server's own apps only.
    renameAgent: (from, to) => local.renameAgent(from, to),
    getState: async (id) => (client.appsOn() ? hub('getState', [id]) : local.getState(id)),
    setState: async (id, state) => {
      if (!client.appsOn()) return local.setState(id, state)
      await hub('setState', [id, state])
    },
    getData: async (id) => (client.appsOn() ? hub<MiniAppDataFeed | null>('getData', [id]) : local.getData(id)),
    setData: async (id, value) => (client.appsOn() ? hub<MiniAppDataFeed | null>('setData', [id, value]) : local.setData(id, value))
  }
}

type Refresh = Pick<MiniAppRefreshService, 'setRefresh' | 'refreshNow' | 'cleanupForRemovedApp' | 'reconcileList'>

/**
 * The refresh schedule: the hub keeps it (its routine runs on the server whose chat the app has). An app whose chat is
 * here is checked here first, and needs the Routines module on too, since only then does this server run hub routines.
 */
export function hubAppRefresh(
  local: Refresh,
  d: { client: Client; store: Pick<MiniAppStoreLike, 'get'>; chats: Pick<ChatStore, 'get'>; engineOf?: (a: string) => Promise<Engine> }
): Refresh {
  const { client } = d
  const toLocal = async (a: unknown): Promise<PinnedMiniApp> => {
    const { label, you } = await client.youAre()
    return hubAppToLocal(a as PinnedMiniApp, label, you)
  }
  return {
    setRefresh: async (id: string, every: MiniAppRefreshEvery | null, timeZone?: string) => {
      if (!client.appsOn()) return local.setRefresh(id, every, timeZone)
      const app = await d.store.get(id)
      if (!app) throw new Error('Mini-app not found')
      if (every !== null && app.chatId && !app.peer) {
        await refreshChatProblem(await d.chats.get(app.chatId), d.engineOf)
        if (!client.routinesOn()) throw new Error(REFRESH_NEEDS_ROUTINES)
      }
      return toLocal(await client.miniapps('setRefresh', [id, every, timeZone ?? null]))
    },
    refreshNow: async (id: string) =>
      client.appsOn() ? ((await client.miniapps('refreshNow', [id])) as { runId: string }) : local.refreshNow(id),
    // The hub's list is already reconciled, and its remove cleans up the routine.
    cleanupForRemovedApp: async (app) => (client.appsOn() ? undefined : local.cleanupForRemovedApp(app)),
    reconcileList: async (apps) => (client.appsOn() ? apps : local.reconcileList(apps))
  }
}

type Bridge = Pick<MiniAppBridge, 'readFile' | 'sendPrompt' | 'runWorkflow' | 'ask' | 'confirmAsk'>

/**
 * The app bridge: a call for an app whose chat is here runs here (on the hub's app), one whose chat is the hub's on the
 * hub. A prompt goes to the server that has the chat; a workflow to the hub while it holds the workflows.
 */
export function hubAppBridge(
  local: Bridge,
  d: { client: Client; store: Pick<MiniAppStoreLike, 'get'>; chats: Pick<ChatStore, 'get'> }
): Bridge {
  const { client } = d
  // Whether an app call goes to the hub: the app's chat is not here (the hub's, or a third server's, which it refuses).
  const remote = async (appId: string | undefined): Promise<boolean> => {
    if (!client.appsOn() || !appId) return false
    return !!(await d.store.get(appId))?.peer
  }
  return {
    readFile: async (o) => ((await remote(o.appId)) ? (client.miniapps('readFile', [o]) as never) : local.readFile(o)),
    confirmAsk: async (o) => ((await remote(o.appId)) ? (client.miniapps('confirmAsk', [o]) as never) : local.confirmAsk(o)),
    ask: async (o) => ((await remote(o.appId)) ? (client.miniapps('ask', [o]) as never) : local.ask(o)),
    sendPrompt: async (o) => {
      if (client.appsOn() && !(await d.chats.get(o.chatId))) return client.miniapps('sendPrompt', [o]) as never
      return local.sendPrompt(o)
    },
    runWorkflow: async (o) =>
      client.appsOn() && client.workflowsOn() ? (client.miniapps('runWorkflow', [o]) as never) : local.runWorkflow(o)
  }
}

/**
 * At each change on the hub: every tab refetches the apps, and each app whose feed changed gets its data pushed, as
 * when it changes here. The first pass after a start pushes every feed once.
 */
export class HubAppEvents {
  private readonly seen = new Map<string, number | null>()

  constructor(
    private readonly d: {
      client: Client
      changed(): void
      dataChanged(p: { id: string; updatedAt: number | null }): void
    }
  ) {}

  async changed(): Promise<void> {
    if (!this.d.client.appsOn()) return
    this.d.changed()
    const times = (await this.d.client.miniapps('dataTimes', [])) as Record<string, number | null>
    for (const [id, at] of Object.entries(times)) {
      if (this.seen.has(id) && this.seen.get(id) === at) continue
      this.seen.set(id, at)
      this.d.dataChanged({ id, updatedAt: at })
    }
    for (const id of [...this.seen.keys()]) if (!(id in times)) this.seen.delete(id)
  }
}
