import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiniAppDataFeed, MiniAppRefreshEvery, PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import {
  createMiniAppViewController,
  deriveMiniAppViewModel,
  initialMiniAppViewState,
  type MiniAppViewApi,
  type MiniAppViewState
} from '../src/state/miniAppViewController'

function makeApp(overrides: Partial<PinnedMiniApp> = {}): PinnedMiniApp {
  return {
    id: 'app-1',
    title: 'Sales Board',
    format: 'html',
    code: '<div>ok</div>',
    chatId: 'c1',
    messageId: 'm1',
    cwd: '/work',
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    trust: {},
    ...overrides
  }
}

function makeChat(overrides: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id: 'c1',
    agentName: 'alice',
    sessionId: null,
    cwd: '/work',
    title: 'Alice Chat',
    createdAt: 1000,
    updatedAt: 1000,
    inFlight: false,
    ...overrides
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('miniAppViewController', () => {
  it('loads data feed, ignores stale getData responses after app switch, handles live pushes, and ticks every 30s', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000_000)

    let resolveApp1!: (feed: MiniAppDataFeed | null) => void
    const listeners = new Set<(e: { id: string; updatedAt: number | null }) => void>()
    const api: MiniAppViewApi = {
      getData: vi.fn((id: string) =>
        id === 'app-1'
          ? new Promise<MiniAppDataFeed | null>((resolve) => {
              resolveApp1 = resolve
            })
          : Promise.resolve({ value: { ok: true }, updatedAt: 9_999_000 })
      ),
      onDataChanged: vi.fn((cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      }),
      update: vi.fn(),
      setState: vi.fn(),
      setData: vi.fn(),
      setRefresh: vi.fn(),
      refreshNow: vi.fn()
    }

    let state: MiniAppViewState = initialMiniAppViewState(Date.now())
    const ctrl = createMiniAppViewController({
      api,
      getState: () => state,
      setState: (patch) => {
        state = typeof patch === 'function' ? patch(state) : { ...state, ...patch }
      },
      onAppUpdated: vi.fn(),
      onError: vi.fn(),
      now: () => Date.now(),
      getTimeZone: () => 'UTC'
    })

    const stop1 = ctrl.bindApp('app-1')
    // Switch to app-2 before app-1's getData resolves.
    stop1()
    const stop2 = ctrl.bindApp('app-2')
    await Promise.resolve()
    expect(state.dataUpdatedAt).toBe(9_999_000)

    // Stale app-1 response must not overwrite app-2's dataUpdatedAt.
    resolveApp1({ value: { stale: true }, updatedAt: 1_000 })
    await Promise.resolve()
    expect(state.dataUpdatedAt).toBe(9_999_000)

    // Events for other apps are ignored; events for app-2 update dataUpdatedAt and nowTick.
    for (const cb of listeners) cb({ id: 'app-1', updatedAt: 5_000 })
    expect(state.dataUpdatedAt).toBe(9_999_000)

    vi.advanceTimersByTime(5_000)
    for (const cb of listeners) cb({ id: 'app-2', updatedAt: 10_005_000 })
    expect(state.dataUpdatedAt).toBe(10_005_000)
    expect(state.nowTick).toBe(10_005_000)

    // 30s ticker advances nowTick while dataUpdatedAt is non-null.
    vi.advanceTimersByTime(30_000)
    expect(state.nowTick).toBe(10_035_000)

    // Unbinding clears subscription and timer.
    stop2()
    expect(listeners.size).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(state.nowTick).toBe(10_035_000)
  })

  it('handles rename, reset state, clear data, refresh schedule, refreshNow, menu toggles, and reset-on-switch', async () => {
    const app = makeApp()
    const updatedApp = makeApp({ title: 'Renamed Board' })
    const refreshedApp = makeApp({ refresh: { routineId: 'r-1', every: '1h' } })
    const api: MiniAppViewApi = {
      getData: vi.fn(async () => null),
      onDataChanged: vi.fn(() => () => undefined),
      update: vi.fn(async () => updatedApp),
      setState: vi.fn(async () => undefined),
      setData: vi.fn(async () => null),
      setRefresh: vi.fn(async (_id: string, _every: MiniAppRefreshEvery | null) => refreshedApp),
      refreshNow: vi.fn(async () => ({ runId: 'run-1' }))
    }
    const onAppUpdated = vi.fn()
    const onError = vi.fn()

    let state: MiniAppViewState = initialMiniAppViewState(1000)
    const ctrl = createMiniAppViewController({
      api,
      getState: () => state,
      setState: (patch) => {
        state = typeof patch === 'function' ? patch(state) : { ...state, ...patch }
      },
      onAppUpdated,
      onError,
      now: () => 2000,
      getTimeZone: () => 'America/New_York'
    })

    // Menu mutual exclusion
    ctrl.toggleMenu({ right: 300, bottom: 40, top: 10 }, 1000)
    expect(state.menuPos).toEqual({ left: 104, top: 44, above: 6 })
    expect(state.refreshMenuPos).toBeNull()

    ctrl.toggleRefreshMenu({ right: 300, bottom: 40, top: 10 }, 1000)
    expect(state.menuPos).toBeNull()
    expect(state.refreshMenuPos).toEqual({ left: 132, top: 44, above: 6 })

    ctrl.toggleRefreshMenu({ right: 300, bottom: 40, top: 10 }, 1000)
    expect(state.refreshMenuPos).toBeNull()

    // Rename ignores no-op and submits trimmed new title
    state = { ...state, renaming: true }
    await ctrl.commitRename(app, '   Sales Board  ')
    expect(state.renaming).toBe(false)
    expect(api.update).not.toHaveBeenCalled()

    state = { ...state, renaming: true }
    await ctrl.commitRename(app, '  Renamed Board ')
    expect(state.renaming).toBe(false)
    expect(api.update).toHaveBeenCalledWith('app-1', { title: 'Renamed Board' })
    expect(onAppUpdated).toHaveBeenCalledWith(updatedApp)

    // Reset state closes menu and bumps reloadToken
    state = { ...state, menuPos: { left: 10, top: 20, above: 5 } }
    await ctrl.resetState('app-1')
    expect(state.menuPos).toBeNull()
    expect(api.setState).toHaveBeenCalledWith('app-1', {})
    expect(state.reloadToken).toBe(1)

    // Clear data closes menu and clears dataUpdatedAt
    state = { ...state, menuPos: { left: 10, top: 20, above: 5 }, dataUpdatedAt: 5000 }
    await ctrl.clearData('app-1')
    expect(state.menuPos).toBeNull()
    expect(api.setData).toHaveBeenCalledWith('app-1', null)
    expect(state.dataUpdatedAt).toBeNull()

    // Choose refresh passes resolved timezone, toggles busy, updates app
    state = { ...state, refreshMenuPos: { left: 10, top: 20, above: 5 } }
    await ctrl.chooseRefresh('app-1', '1h')
    expect(state.refreshMenuPos).toBeNull()
    expect(state.refreshBusy).toBe(false)
    expect(api.setRefresh).toHaveBeenCalledWith('app-1', '1h', 'America/New_York')
    expect(onAppUpdated).toHaveBeenLastCalledWith(refreshedApp)

    // Refresh now toggles busy and forwards errors
    const err = new Error('routine missing')
    vi.mocked(api.refreshNow).mockRejectedValueOnce(err)
    await ctrl.runRefreshNow('app-1')
    expect(state.refreshBusy).toBe(false)
    expect(onError).toHaveBeenCalledWith(err)

    // Reset transient UI state on app switch
    state = {
      ...state,
      showSource: true,
      renaming: true,
      permissionsOpen: true,
      confirmDelete: true,
      menuPos: { left: 1, top: 2, above: 3 },
      refreshMenuPos: { left: 1, top: 2, above: 3 }
    }
    ctrl.resetForAppSwitch()
    expect(state.showSource).toBe(false)
    expect(state.renaming).toBe(false)
    expect(state.permissionsOpen).toBe(false)
    expect(state.confirmDelete).toBe(false)
    expect(state.menuPos).toBeNull()
    expect(state.refreshMenuPos).toBeNull()
  })

  it('derives view-model flags and tooltips consistently', () => {
    const app = makeApp({ chatId: 'c1', refresh: { routineId: 'r-1', every: '15m' } })
    const vm = deriveMiniAppViewModel(app, [makeChat({ id: 'c1' })], 10_000, 70_000)
    expect(vm).toEqual({
      sourceChatExists: true,
      refreshAllowed: true,
      oversized: false,
      updatedLabel: 'Updated 1 min ago',
      refreshLabel: 'Refresh: 15 min',
      refreshTip: 'Schedule automatic data refresh',
      sourceChatTip: 'Open originating chat',
      askUpdateTip: 'Open source chat to ask for changes'
    })

    const deletedSource = deriveMiniAppViewModel(makeApp({ chatId: 'gone' }), [], null, 70_000)
    expect(deletedSource.sourceChatExists).toBe(false)
    expect(deletedSource.refreshAllowed).toBe(false)
    expect(deletedSource.sourceChatTip).toBe('Source chat was deleted')
    expect(deletedSource.askUpdateTip).toBe('Source chat was deleted')
    expect(deletedSource.refreshTip).toBe('Requires an active single-agent source chat')

    // A hub app whose chat is another server's: no chat to open here, but that server runs its refresh.
    const elsewhere = deriveMiniAppViewModel(makeApp({ chatId: 'c-l', peer: 'laptop' }), [], null, 70_000)
    expect(elsewhere.sourceChatExists).toBe(false)
    expect(elsewhere.refreshAllowed).toBe(true)
    expect(elsewhere.sourceChatTip).toBe('Its chat is on laptop')

    const codexSource = deriveMiniAppViewModel(
      makeApp({ chatId: 'c-codex' }),
      [makeChat({ id: 'c-codex', agentName: 'codex-bot' })],
      null,
      70_000,
      [{ name: 'codex-bot', provider: 'codex' }]
    )
    expect(codexSource.sourceChatExists).toBe(true)
    expect(codexSource.refreshAllowed).toBe(false)
    expect(codexSource.refreshTip).toMatch(/claude/i)
  })
})
