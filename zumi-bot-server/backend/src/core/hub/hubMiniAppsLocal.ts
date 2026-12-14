import { HUB_RELAYED_APP_CALLS, hubAppToLocal, localPinToHub, type HubAppCall, type HubRelayedAppCall } from '@zumibot/shared/hub'
import { MINIAPP_ASK_TIMEOUT_MS, type MiniAppDataFeed, type MiniAppRefreshEvery, type PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatStore } from '../store/chatStore'
import type { MiniAppBridge } from '../miniapps/miniAppBridge'
import { refreshChatProblem, type MiniAppRefreshService } from '../miniapps/miniAppRefresh'
import type { MiniAppStore, MiniAppStoreLike } from '../miniapps/miniAppStore'
import type { Engine } from '@zumibot/shared/engine'
import type { HubClient } from './hubClient'
import { hubErrorText } from './hubOwner'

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
    // Both copies: this server's own apps, and its apps on the hub (the hub renames `from@<you>` only).
    renameAgent: async (from, to) => {
      await local.renameAgent(from, to)
      if (client.appsOn()) await hub('renameAgent', [from, to]).catch(() => undefined)
    },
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
  d: {
    client: Client
    store: Pick<MiniAppStoreLike, 'get'>
    chats: Pick<ChatStore, 'get'>
    /** On a hub (late): a call for an app whose chat is a paired server's, run there (`HubMiniApps.relay`). */
    relay?: () => ((peer: string, method: HubRelayedAppCall, arg: Record<string, unknown>) => Promise<unknown>) | null
  }
): Bridge {
  const { client } = d
  // Whether an app call goes to the hub: the app's chat is not here (the hub's, or a third server's, which it refuses).
  const remote = async (appId: string | undefined): Promise<boolean> => {
    if (!client.appsOn() || !appId) return false
    return !!(await d.store.get(appId))?.peer
  }
  // On the hub: the paired server whose chat the app has, and the relay to it.
  const relayTo = async (appId: string | undefined) => {
    const relay = d.relay?.()
    if (client.appsOn() || !appId || !relay) return null
    const peer = (await d.store.get(appId))?.peer
    return peer ? { peer, relay } : null
  }
  return {
    readFile: async (o) => {
      if (await remote(o.appId)) return client.miniapps('readFile', [o]) as never
      const r = await relayTo(o.appId)
      if (!r) return local.readFile(o)
      try {
        return (await r.relay(r.peer, 'readFile', o)) as never
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    },
    confirmAsk: async (o) => {
      if (await remote(o.appId)) return client.miniapps('confirmAsk', [o]) as never
      const r = await relayTo(o.appId)
      return r ? (r.relay(r.peer, 'confirmAsk', o) as never) : local.confirmAsk(o)
    },
    ask: async (o) => {
      // A side question runs a turn: the hub's answer may take as long as one.
      if (await remote(o.appId)) return client.miniapps('ask', [o], MINIAPP_ASK_TIMEOUT_MS + 30_000) as never
      const r = await relayTo(o.appId)
      return r ? (r.relay(r.peer, 'ask', o) as never) : local.ask(o)
    },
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

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The bridge calls the hub relays here, for its apps whose chat is this server's (their files, a side question): taken
 * at each pull, run on this server's bridge, answered. Only for such an app, and on its own chat, whatever the call says.
 */
export class HubAppCalls {
  constructor(
    private readonly d: {
      client: Pick<HubClient, 'appsOn' | 'miniapps'>
      store: Pick<MiniAppStoreLike, 'get'>
      bridge: Pick<Bridge, 'readFile' | 'confirmAsk' | 'ask'>
    }
  ) {}

  async pull(): Promise<void> {
    if (!this.d.client.appsOn()) return
    const calls = await this.d.client.miniapps('calls', [])
    // Each runs on its own: a side question must not hold up the next pull.
    for (const c of Array.isArray(calls) ? (calls as HubAppCall[]) : []) void this.run(c).catch(() => undefined)
  }

  private async run(c: HubAppCall): Promise<void> {
    let answer: { result?: unknown; error?: string }
    try {
      answer = { result: await this.one(c) }
    } catch (e) {
      answer = { error: hubErrorText(e) }
    }
    await this.d.client.miniapps('answer', [c.id, answer])
  }

  private async one(c: HubAppCall): Promise<unknown> {
    if (!(HUB_RELAYED_APP_CALLS as readonly string[]).includes(c.method) || !isObj(c.arg) || typeof c.arg.appId !== 'string')
      throw new Error('That app call is not known here.')
    const app = await this.d.store.get(c.arg.appId)
    if (!app || app.peer || !app.chatId) throw new Error('Mini-app not found')
    const arg = { ...c.arg, appId: app.id, chatId: app.chatId }
    if (c.method === 'readFile') return this.d.bridge.readFile(arg as Parameters<Bridge['readFile']>[0])
    if (c.method === 'confirmAsk') return this.d.bridge.confirmAsk(arg as Parameters<Bridge['confirmAsk']>[0])
    return this.d.bridge.ask(arg as Parameters<Bridge['ask']>[0])
  }
}

/**
 * This server's own apps from before its Apps moved to the hub: each is copied there once, under its own id, with its
 * permissions, saved state and data feed (a refresh run here still finds it). The originals stay here, untouched, and
 * come back when the Apps module is off. A refresh schedule is not copied: it is set again on the hub.
 */
export class HubAppCopier {
  private running: Promise<void> | null = null

  constructor(
    private readonly d: {
      client: Pick<HubClient, 'appsOn' | 'miniapps' | 'youAre'>
      local: Pick<MiniAppStore, 'list' | 'getState' | 'getData' | 'hubCopied' | 'markHubCopied'>
      changed(): void
    }
  ) {}

  /** One pass, never two at once; an app that fails is tried again at the next. */
  run(): Promise<void> {
    if (!this.running)
      this.running = this.pass().finally(() => {
        this.running = null
      })
    return this.running
  }

  private async pass(): Promise<void> {
    if (!this.d.client.appsOn()) return
    const { label, you } = await this.d.client.youAre()
    const done = new Set(await this.d.local.hubCopied(label))
    let copied = 0
    for (const a of await this.d.local.list()) {
      if (done.has(a.id) || a.peer) continue
      try {
        await this.copy(a, label, you)
        await this.d.local.markHubCopied(label, a.id)
        copied++
      } catch {
        // Tried again at the next pass.
      }
    }
    if (copied > 0) this.d.changed()
  }

  private async copy(a: PinnedMiniApp, label: string, you: string): Promise<void> {
    const m = this.d.client.miniapps.bind(this.d.client)
    const input = localPinToHub(
      {
        title: a.title,
        format: a.format,
        code: a.code,
        chatId: a.chatId,
        messageId: a.messageId,
        cwd: a.cwd,
        // A creator is kept only with its chat: the hub ties both to the same server.
        ...(a.createdBy && a.chatId ? { createdBy: a.createdBy } : {})
      },
      label,
      you
    )
    await m('adopt', [input, a.id])
    await m('update', [a.id, { trust: a.trust, lastOpenedAt: a.lastOpenedAt, ...(a.refreshHow ? { refreshHow: a.refreshHow } : {}) }])
    const state = await this.d.local.getState(a.id)
    if (isObj(state)) await m('setState', [a.id, state])
    const feed = await this.d.local.getData(a.id)
    if (feed) await m('setData', [a.id, feed.value])
  }
}
