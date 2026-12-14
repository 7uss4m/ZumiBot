import { engineOfAgent, withChatEngine } from '@zumibot/shared/engine'
import type { MiniAppDataFeed, MiniAppRefreshEvery, PinnedMiniApp } from '@zumibot/shared/miniApps'
import { isGroup, type AgentSummary, type ChatMeta } from '@zumibot/shared/types'
import { isMiniAppCodeOversized } from './miniApps'
import { canConfigureRefresh, computeMenuPosition, formatUpdatedAgo, normalizeRenameTitle, refreshButtonLabel } from './miniAppView'

export const MINIAPP_MENU_WIDTH = 196
export const MINIAPP_REFRESH_MENU_WIDTH = 168
const DATA_TICK_MS = 30_000

export interface MiniAppMenuPosition {
  left: number
  top: number
  above: number
}

export interface MiniAppViewState {
  showSource: boolean
  reloadToken: number
  renaming: boolean
  permissionsOpen: boolean
  confirmDelete: boolean
  menuPos: MiniAppMenuPosition | null
  refreshMenuPos: MiniAppMenuPosition | null
  dataUpdatedAt: number | null
  nowTick: number
  refreshBusy: boolean
}

export function initialMiniAppViewState(now: number = Date.now()): MiniAppViewState {
  return {
    showSource: false,
    reloadToken: 0,
    renaming: false,
    permissionsOpen: false,
    confirmDelete: false,
    menuPos: null,
    refreshMenuPos: null,
    dataUpdatedAt: null,
    nowTick: now,
    refreshBusy: false
  }
}

export interface MiniAppViewApi {
  getData(id: string): Promise<MiniAppDataFeed | null>
  onDataChanged(cb: (e: { id: string; updatedAt: number | null }) => void): () => void
  update(id: string, patch: { title: string }): Promise<PinnedMiniApp>
  setState(id: string, state: Record<string, unknown>): Promise<void>
  setData(id: string, value: null): Promise<MiniAppDataFeed | null>
  setRefresh(id: string, every: MiniAppRefreshEvery | null, timeZone?: string): Promise<PinnedMiniApp>
  refreshNow(id: string): Promise<{ runId: string }>
}

export interface MiniAppViewControllerDeps {
  api: MiniAppViewApi
  getState(): MiniAppViewState
  setState(patch: Partial<MiniAppViewState> | ((prev: MiniAppViewState) => MiniAppViewState)): void
  onAppUpdated(app: PinnedMiniApp): void
  onError(err: unknown): void
  now?: () => number
  getTimeZone?: () => string
}

export interface MiniAppViewModel {
  sourceChatExists: boolean
  refreshAllowed: boolean
  oversized: boolean
  updatedLabel: string | null
  refreshLabel: string
  refreshTip: string
  sourceChatTip: string
  askUpdateTip: string
}

/** Pure derived labels, capability flags, and tooltips for `<MiniAppView>`. */
export function deriveMiniAppViewModel(
  app: PinnedMiniApp,
  chats: readonly ChatMeta[],
  dataUpdatedAt: number | null,
  nowTick: number,
  agents: readonly Pick<AgentSummary, 'name' | 'provider'>[] = []
): MiniAppViewModel {
  const sourceChat = app.chatId !== null ? (chats.find((c) => c.id === app.chatId) ?? null) : null
  const sourceChatExists = sourceChat !== null
  // An app whose chat is another server's (hub apps): that server checks a refresh when it runs it.
  const refreshAllowed = app.peer !== undefined || canConfigureRefresh(app.chatId, chats, agents)
  const missingSourceTip = app.peer ? `Its chat is on ${app.peer}` : app.chatId ? 'Source chat was deleted' : 'No source chat'
  const nonClaudeSource =
    sourceChat !== null &&
    !isGroup(sourceChat) &&
    withChatEngine(sourceChat, engineOfAgent(agents.find((a) => a.name === sourceChat.agentName))) !== 'claude'
  return {
    sourceChatExists,
    refreshAllowed,
    oversized: isMiniAppCodeOversized(app.code),
    updatedLabel: formatUpdatedAgo(dataUpdatedAt, nowTick),
    refreshLabel: refreshButtonLabel(app.refresh),
    refreshTip:
      refreshAllowed || app.refresh
        ? 'Schedule automatic data refresh'
        : nonClaudeSource
          ? 'Automatic refresh requires a Claude agent'
          : 'Requires an active single-agent source chat',
    sourceChatTip: sourceChatExists ? 'Open originating chat' : missingSourceTip,
    askUpdateTip: sourceChatExists ? 'Open source chat to ask for changes' : missingSourceTip
  }
}

/**
 * Framework-free controller for `<MiniAppView>`: owns data-feed subscription + relative-time ticking,
 * rename/reset/clear/refresh RPCs, menu mutual exclusion, and transient state resets on app switch.
 */
export function createMiniAppViewController(d: MiniAppViewControllerDeps) {
  const now = d.now ?? (() => Date.now())
  const getTimeZone = d.getTimeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')

  const update = (patch: Partial<MiniAppViewState> | ((prev: MiniAppViewState) => MiniAppViewState)): void => {
    d.setState(patch)
  }

  return {
    /** Resets transient modal/menu/source/rename UI state when switching to another pinned app. */
    resetForAppSwitch(): void {
      update({
        showSource: false,
        renaming: false,
        menuPos: null,
        refreshMenuPos: null,
        permissionsOpen: false,
        confirmDelete: false
      })
    },

    /** Binds live `dataUpdatedAt` loading, push subscription, and 30s relative-time ticking for `appId`. */
    bindApp(appId: string | null | undefined): () => void {
      if (!appId) {
        update({ dataUpdatedAt: null })
        return () => undefined
      }
      let live = true
      let timer: ReturnType<typeof setInterval> | null = null

      const syncTicker = (updatedAt: number | null): void => {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
        if (updatedAt !== null) {
          timer = setInterval(() => {
            if (live) update({ nowTick: now() })
          }, DATA_TICK_MS)
        }
      }

      d.api.getData(appId).then(
        (feed) => {
          if (!live) return
          const updatedAt = feed ? feed.updatedAt : null
          update({ dataUpdatedAt: updatedAt })
          syncTicker(updatedAt)
        },
        () => {
          if (!live) return
          update({ dataUpdatedAt: null })
          syncTicker(null)
        }
      )

      const off = d.api.onDataChanged((e) => {
        if (!live || e.id !== appId) return
        update({ dataUpdatedAt: e.updatedAt, nowTick: now() })
        syncTicker(e.updatedAt)
      })

      return () => {
        live = false
        off()
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }
    },

    async commitRename(app: Pick<PinnedMiniApp, 'id' | 'title'>, nextTitle: string): Promise<void> {
      update({ renaming: false })
      const clean = normalizeRenameTitle(nextTitle, app.title)
      if (!clean) return
      try {
        d.onAppUpdated(await d.api.update(app.id, { title: clean }))
      } catch (err) {
        d.onError(err)
      }
    },

    async resetState(appId: string): Promise<void> {
      update({ menuPos: null })
      try {
        await d.api.setState(appId, {})
        update((s) => ({ ...s, reloadToken: s.reloadToken + 1 }))
      } catch (err) {
        d.onError(err)
      }
    },

    async clearData(appId: string): Promise<void> {
      update({ menuPos: null })
      try {
        await d.api.setData(appId, null)
        update({ dataUpdatedAt: null })
      } catch (err) {
        d.onError(err)
      }
    },

    async chooseRefresh(appId: string, every: MiniAppRefreshEvery | null): Promise<void> {
      update({ refreshMenuPos: null, refreshBusy: true })
      try {
        d.onAppUpdated(await d.api.setRefresh(appId, every, getTimeZone()))
      } catch (err) {
        d.onError(err)
      } finally {
        update({ refreshBusy: false })
      }
    },

    async runRefreshNow(appId: string): Promise<void> {
      update({ refreshBusy: true })
      try {
        await d.api.refreshNow(appId)
      } catch (err) {
        d.onError(err)
      } finally {
        update({ refreshBusy: false })
      }
    },

    toggleMenu(rect: { right: number; bottom: number; top: number }, viewportWidth: number): void {
      const open = d.getState().menuPos !== null
      update({
        refreshMenuPos: null,
        menuPos: open ? null : computeMenuPosition(rect, viewportWidth, MINIAPP_MENU_WIDTH)
      })
    },

    toggleRefreshMenu(rect: { right: number; bottom: number; top: number }, viewportWidth: number): void {
      const open = d.getState().refreshMenuPos !== null
      update({
        menuPos: null,
        refreshMenuPos: open ? null : computeMenuPosition(rect, viewportWidth, MINIAPP_REFRESH_MENU_WIDTH)
      })
    }
  }
}
