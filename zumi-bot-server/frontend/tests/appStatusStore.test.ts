import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Accent, ClaudeAccount, ConnectionStatus, ServerMode, ThemePref } from '@zumibot/shared/types'
import { NOT_CONNECTED } from '../src/net/rpc'
import { CONNECTION_GRACE_MS } from '../src/state/connectionBar'
import {
  ACCOUNT_REFRESH_MS,
  applyAccentPref,
  applyAccount,
  applyAgyInfo,
  applyClaudePath,
  applyCodexInfo,
  applyConnectionStatus,
  applyError,
  applyGraceElapsed,
  applyGrokInfo,
  applyServerMode,
  applyStorageMirror,
  applyThemePref,
  createAppStatusStore,
  initialAppStatusState,
  type AppStatusStoreDeps
} from '../src/state/appStatusStore'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(err: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

const makeAccount = (over: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  name: 'Alice',
  email: 'alice@example.com',
  plan: 'Max',
  usage: { session: { percent: 25, resetsAt: 1000 }, weekly: { percent: 10, resetsAt: 2000 }, updatedAt: 500 },
  ...over
})

function fakeDeps(over: Partial<Pick<AppStatusStoreDeps, 'noApp' | 'graceMs' | 'accountRefreshMs'>> = {}) {
  const statusSubs = new Set<(s: ConnectionStatus) => void>()
  let currentStatus: ConnectionStatus = 'reconnecting'
  let usageCb: (() => void) | null = null
  const callOrder: string[] = []

  const modePending: Deferred<ServerMode>[] = []
  const claudePending: Deferred<{ path: string | null }>[] = []
  const getThemePending: Deferred<ThemePref>[] = []
  const setThemePending: Deferred<ThemePref>[] = []
  const getAccentPending: Deferred<unknown>[] = []
  const setAccentPending: Deferred<Accent>[] = []
  const accountPending: Deferred<ClaudeAccount>[] = []

  const onStatusOff = vi.fn()
  const onStatus = vi.fn((cb: (s: ConnectionStatus) => void) => {
    statusSubs.add(cb)
    cb(currentStatus)
    return () => {
      statusSubs.delete(cb)
      onStatusOff()
    }
  })
  const getMode = vi.fn(() => {
    callOrder.push('getMode')
    const d = deferred<ServerMode>()
    modePending.push(d)
    return d.promise
  })
  const onMode = vi.fn()
  const claudeStatus = vi.fn(() => {
    callOrder.push('claudeStatus')
    const d = deferred<{ path: string | null }>()
    claudePending.push(d)
    return d.promise
  })
  const getTheme = vi.fn(() => {
    callOrder.push('getTheme')
    const d = deferred<ThemePref>()
    getThemePending.push(d)
    return d.promise
  })
  const setTheme = vi.fn((_theme: ThemePref) => {
    callOrder.push('setTheme')
    const d = deferred<ThemePref>()
    setThemePending.push(d)
    return d.promise
  })
  const getAccent = vi.fn(() => {
    callOrder.push('getAccent')
    const d = deferred<unknown>()
    getAccentPending.push(d)
    return d.promise
  })
  const setAccent = vi.fn((_accent: Accent) => {
    callOrder.push('setAccent')
    const d = deferred<Accent>()
    setAccentPending.push(d)
    return d.promise
  })
  const account = vi.fn(() => {
    callOrder.push('account')
    const d = deferred<ClaudeAccount>()
    accountPending.push(d)
    return d.promise
  })
  const onUsageOff = vi.fn(() => {
    usageCb = null
  })
  const onUsageChanged = vi.fn((cb: () => void) => {
    usageCb = cb
    return onUsageOff
  })

  const deps: AppStatusStoreDeps = {
    onStatus,
    getMode,
    onMode,
    claudeStatus,
    getTheme,
    setTheme,
    getAccent,
    setAccent,
    account,
    onUsageChanged,
    ...over
  }

  return {
    deps,
    callOrder,
    onStatus,
    onStatusOff,
    getMode,
    onMode,
    claudeStatus,
    getTheme,
    setTheme,
    getAccent,
    setAccent,
    account,
    onUsageChanged,
    onUsageOff,
    modePending,
    claudePending,
    getThemePending,
    setThemePending,
    getAccentPending,
    setAccentPending,
    accountPending,
    emitStatus(s: ConnectionStatus) {
      currentStatus = s
      for (const cb of [...statusSubs]) cb(s)
    },
    emitUsageChanged() {
      if (!usageCb) throw new Error('onUsageChanged not subscribed')
      usageCb()
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('appStatusStore pure transitions', () => {
  it('applyConnectionStatus keeps everConnected true after a drop and preserves identity when unchanged', () => {
    expect(applyConnectionStatus(initialAppStatusState, 'reconnecting')).toBe(initialAppStatusState)

    const up = applyConnectionStatus(initialAppStatusState, 'connected')
    expect(up.connection).toBe('connected')
    expect(up.everConnected).toBe(true)
    expect(applyConnectionStatus(up, 'connected')).toBe(up)

    const dropped = applyConnectionStatus(up, 'reconnecting')
    expect(dropped.connection).toBe('reconnecting')
    expect(dropped.everConnected).toBe(true)
    expect(applyConnectionStatus(dropped, 'reconnecting')).toBe(dropped)

    const back = applyConnectionStatus(dropped, 'connected')
    expect(back.connection).toBe('connected')
    expect(back.everConnected).toBe(true)
  })

  it('applyStorageMirror applies valid theme/accent keys and ignores unrelated or invalid entries', () => {
    const dark = applyStorageMirror(initialAppStatusState, 'zumibot-theme', 'dark')
    expect(dark.theme).toBe('dark')
    expect(dark.accent).toBeNull()
    expect(applyStorageMirror(dark, 'zumibot-theme', 'dark')).toBe(dark)

    const teal = applyStorageMirror(dark, 'zumibot-accent', 'teal')
    expect(teal.theme).toBe('dark')
    expect(teal.accent).toBe('teal')
    expect(applyStorageMirror(teal, 'zumibot-accent', 'teal')).toBe(teal)

    // Invalid values and unrelated keys leave state identity intact.
    expect(applyStorageMirror(teal, 'zumibot-theme', 'sepia')).toBe(teal)
    expect(applyStorageMirror(teal, 'zumibot-accent', 'purple')).toBe(teal)
    expect(applyStorageMirror(teal, 'other-key', 'dark')).toBe(teal)
    expect(applyStorageMirror(teal, null, null)).toBe(teal)
  })

  it('scalar apply functions replace snapshots only when values change', () => {
    const s1 = applyClaudePath(initialAppStatusState, '/usr/bin/claude')
    expect(s1.claudePath).toBe('/usr/bin/claude')
    expect(applyClaudePath(s1, '/usr/bin/claude')).toBe(s1)

    const codex = { found: true, models: ['o3'] }
    const s2 = applyCodexInfo(s1, codex)
    expect(s2.codexInfo).toBe(codex)
    expect(applyCodexInfo(s2, codex)).toBe(s2)

    const agy = { found: false, models: [] }
    const s3 = applyAgyInfo(s2, agy)
    expect(s3.agyInfo).toBe(agy)
    expect(applyAgyInfo(s3, agy)).toBe(s3)

    const grok = { found: true, models: ['grok-3'] }
    const s4 = applyGrokInfo(s3, grok)
    expect(s4.grokInfo).toBe(grok)
    expect(applyGrokInfo(s4, grok)).toBe(s4)

    const s5 = applyError(s4, 'oops')
    expect(s5.error).toBe('oops')
    expect(applyError(s5, 'oops')).toBe(s5)

    const s6 = applyThemePref(s5, 'light')
    expect(s6.theme).toBe('light')
    expect(applyThemePref(s6, 'light')).toBe(s6)

    const s7 = applyAccentPref(s6, 'coral')
    expect(s7.accent).toBe('coral')
    expect(applyAccentPref(s7, 'coral')).toBe(s7)

    const acc = makeAccount()
    const s8 = applyAccount(s7, acc)
    expect(s8.account).toBe(acc)
    expect(applyAccount(s8, acc)).toBe(s8)

    const s9 = applyGraceElapsed(s8)
    expect(s9.graceElapsed).toBe(true)
    expect(applyGraceElapsed(s9)).toBe(s9)

    expect(applyServerMode(s9, 'local')).toBe(s9)
    const s10 = applyServerMode(s9, 'vps')
    expect(s10.vps).toBe(true)
    expect(applyServerMode(s10, 'vps')).toBe(s10)
  })
})

describe('createAppStatusStore', () => {
  it('starts with initial state and stable getState identity', () => {
    const { deps } = fakeDeps()
    const store = createAppStatusStore(deps)
    const first = store.getState()
    expect(first).toEqual({
      claudePath: undefined,
      codexInfo: undefined,
      agyInfo: undefined,
      grokInfo: undefined,
      error: null,
      errorLoad: false,
      theme: null,
      accent: null,
      account: null,
      connection: 'reconnecting',
      everConnected: false,
      graceElapsed: false,
      vps: false
    })
    expect(store.getState()).toBe(first)
  })

  it('tracks connection status sequence and keeps everConnected true after a drop', () => {
    const { deps, emitStatus } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const initial = store.getState()
    expect(initial.connection).toBe('reconnecting')
    expect(initial.everConnected).toBe(false)
    expect(onChange).not.toHaveBeenCalled()

    emitStatus('connected')
    const connected = store.getState()
    expect(connected.connection).toBe('connected')
    expect(connected.everConnected).toBe(true)
    expect(connected).not.toBe(initial)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Repeat of same status keeps snapshot identity and notifies nobody.
    emitStatus('connected')
    expect(store.getState()).toBe(connected)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Drop: connection returns to reconnecting, everConnected stays true.
    emitStatus('reconnecting')
    const dropped = store.getState()
    expect(dropped.connection).toBe('reconnecting')
    expect(dropped.everConnected).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(2)

    // Reconnect: connection becomes connected again.
    emitStatus('connected')
    expect(store.getState().connection).toBe('connected')
    expect(store.getState().everConnected).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(3)
    unsub()
  })

  it('fires graceElapsed once after CONNECTION_GRACE_MS and cancels cleanly on unsubscribe', () => {
    vi.useFakeTimers()
    const { deps } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()

    // Unsubscribing before grace elapses cancels the timer.
    const unsubEarly = store.subscribe(onChange)
    vi.advanceTimersByTime(CONNECTION_GRACE_MS - 1)
    expect(store.getState().graceElapsed).toBe(false)
    unsubEarly()
    vi.advanceTimersByTime(CONNECTION_GRACE_MS)
    expect(store.getState().graceElapsed).toBe(false)
    expect(onChange).not.toHaveBeenCalled()

    // Re-subscribing starts the timer and sets graceElapsed once it fires.
    const unsub = store.subscribe(onChange)
    vi.advanceTimersByTime(CONNECTION_GRACE_MS)
    expect(store.getState().graceElapsed).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    unsub()
  })

  it('watches server mode, updates vps and runs onMode once per answer (retrying after failure)', async () => {
    const { deps, emitStatus, modePending, onMode } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    emitStatus('connected')
    expect(modePending).toHaveLength(1)
    // First attempt fails (e.g. socket dropped): retried on next connect.
    modePending[0].reject(new Error(NOT_CONNECTED))
    await flush()
    expect(onMode).not.toHaveBeenCalled()
    expect(store.getState().vps).toBe(false)

    emitStatus('reconnecting')
    emitStatus('connected')
    expect(modePending).toHaveLength(2)
    modePending[1].resolve('vps')
    await flush()

    expect(store.getState().vps).toBe(true)
    expect(onMode).toHaveBeenCalledTimes(1)
    expect(onMode).toHaveBeenCalledWith('vps')

    // Subsequent reconnects do not re-query or re-fire onMode.
    emitStatus('reconnecting')
    emitStatus('connected')
    expect(modePending).toHaveLength(2)
    expect(onMode).toHaveBeenCalledTimes(1)
    unsub()

    // Re-subscribing after mode resolved also does not re-query or re-fire onMode.
    const unsub2 = store.subscribe(onChange)
    emitStatus('connected')
    expect(modePending).toHaveLength(2)
    expect(onMode).toHaveBeenCalledTimes(1)
    unsub2()
  })

  it('calls onMode for local mode without unnecessary state replacement', async () => {
    const { deps, emitStatus, modePending, onMode } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    emitStatus('connected')
    const afterConnect = store.getState()
    expect(onChange).toHaveBeenCalledTimes(1)

    modePending[0].resolve('local')
    await flush()

    expect(onMode).toHaveBeenCalledTimes(1)
    expect(onMode).toHaveBeenCalledWith('local')
    expect(store.getState()).toBe(afterConnect)
    expect(onChange).toHaveBeenCalledTimes(1)
    unsub()
  })

  it('loadFirst requests claudeStatus, getTheme, getAccent in order and falls back invalid accent to blue', async () => {
    const { deps, callOrder, claudePending, getThemePending, getAccentPending } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.loadFirst()
    expect(callOrder).toEqual(['claudeStatus', 'getTheme', 'getAccent'])

    claudePending[0].resolve({ path: '/opt/claude' })
    getThemePending[0].resolve('dark')
    getAccentPending[0].resolve('not-an-accent')
    await flush()

    expect(store.getState().claudePath).toBe('/opt/claude')
    expect(store.getState().theme).toBe('dark')
    expect(store.getState().accent).toBe('blue')
    expect(onChange).toHaveBeenCalledTimes(3)

    // Valid accent applies directly.
    store.loadFirst()
    claudePending[1].resolve({ path: null })
    getThemePending[1].resolve('system')
    getAccentPending[1].resolve('graphite')
    await flush()

    expect(store.getState().claudePath).toBeNull()
    expect(store.getState().theme).toBe('system')
    expect(store.getState().accent).toBe('graphite')
    unsub()
  })

  it('loadFirst ignores NOT_CONNECTED via quiet and reports real errors', async () => {
    const { deps, claudePending, getThemePending, getAccentPending } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.loadFirst()
    claudePending[0].reject(new Error(NOT_CONNECTED))
    getThemePending[0].reject(new Error('Theme read failed'))
    getAccentPending[0].resolve('teal')
    await flush()

    expect(store.getState().claudePath).toBeUndefined()
    expect(store.getState().error).toBe('Theme read failed')
    expect(store.getState().accent).toBe('teal')
    unsub()
  })

  it('gates changeTheme and changeAccent so a late older answer is ignored', async () => {
    const { deps, setThemePending, setAccentPending } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.changeTheme('dark')
    store.changeTheme('light')
    setThemePending[1].resolve('light')
    await flush()
    expect(store.getState().theme).toBe('light')
    const afterLight = store.getState()
    expect(onChange).toHaveBeenCalledTimes(1)

    // Late answer from the first request is ignored.
    setThemePending[0].resolve('dark')
    await flush()
    expect(store.getState()).toBe(afterLight)
    expect(onChange).toHaveBeenCalledTimes(1)

    store.changeAccent('teal')
    store.changeAccent('coral')
    setAccentPending[1].resolve('coral')
    await flush()
    expect(store.getState().accent).toBe('coral')
    const afterCoral = store.getState()
    expect(onChange).toHaveBeenCalledTimes(2)

    // Late answer from the first accent request is ignored.
    setAccentPending[0].resolve('teal')
    await flush()
    expect(store.getState()).toBe(afterCoral)
    expect(onChange).toHaveBeenCalledTimes(2)
    unsub()
  })

  it('loadFirst stays ungated relative to changeTheme/changeAccent (pins known race)', async () => {
    const { deps, claudePending, getThemePending, getAccentPending, setThemePending, setAccentPending } = fakeDeps()
    const store = createAppStatusStore(deps)
    const unsub = store.subscribe(vi.fn())

    store.loadFirst()
    store.changeTheme('dark')
    store.changeAccent('coral')
    setThemePending[0].resolve('dark')
    setAccentPending[0].resolve('coral')
    await flush()
    expect(store.getState().theme).toBe('dark')
    expect(store.getState().accent).toBe('coral')

    // Stale initial load settles later and overwrites because loadFirst is ungated today.
    claudePending[0].resolve({ path: '/bin/claude' })
    getThemePending[0].resolve('light')
    getAccentPending[0].resolve('teal')
    await flush()
    expect(store.getState().theme).toBe('light')
    expect(store.getState().accent).toBe('teal')
    unsub()
  })

  it('changeTheme and changeAccent report errors including NOT_CONNECTED', async () => {
    const { deps, setThemePending, setAccentPending } = fakeDeps()
    const store = createAppStatusStore(deps)

    store.changeTheme('dark')
    setThemePending[0].reject(new Error(NOT_CONNECTED))
    await flush()
    expect(store.getState().error).toBe(NOT_CONNECTED)

    store.setError(null)
    store.changeAccent('teal')
    setAccentPending[0].reject(new Error('Disk full'))
    await flush()
    expect(store.getState().error).toBe('Disk full')
  })

  it('refreshes account on loadAccount and trailing-debounced usage:changed, and skips when noApp', async () => {
    vi.useFakeTimers()
    const { deps, account, accountPending, emitUsageChanged } = fakeDeps()
    // The grace timer would notify too within the faked seconds below; keep it out of this count.
    const store = createAppStatusStore({ ...deps, graceMs: 60_000 })
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.loadAccount()
    expect(account).toHaveBeenCalledTimes(1)
    const acc1 = makeAccount({ name: 'First' })
    accountPending[0].resolve(acc1)
    await flush()
    expect(store.getState().account).toBe(acc1)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Multiple usage:changed pushes within ACCOUNT_REFRESH_MS coalesce into one trailing loadAccount.
    emitUsageChanged()
    vi.advanceTimersByTime(ACCOUNT_REFRESH_MS - 100)
    emitUsageChanged()
    vi.advanceTimersByTime(ACCOUNT_REFRESH_MS - 100)
    expect(account).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(100)
    expect(account).toHaveBeenCalledTimes(2)
    const acc2 = makeAccount({ name: 'Second' })
    accountPending[1].resolve(acc2)
    await flush()
    expect(store.getState().account).toBe(acc2)
    expect(onChange).toHaveBeenCalledTimes(2)

    // Ungated: an older account call settling after a newer one overwrites it (pins today's behaviour).
    store.loadAccount()
    store.loadAccount()
    const newer = makeAccount({ name: 'Newer' })
    const older = makeAccount({ name: 'Older' })
    accountPending[3].resolve(newer)
    await flush()
    expect(store.getState().account).toBe(newer)
    accountPending[2].resolve(older)
    await flush()
    expect(store.getState().account).toBe(older)
    unsub()

    // When noApp is true, neither loadAccount nor usage:changed runs.
    const noAppFake = fakeDeps({ noApp: true })
    const noAppStore = createAppStatusStore(noAppFake.deps)
    const unsubNoApp = noAppStore.subscribe(vi.fn())
    expect(noAppFake.onUsageChanged).not.toHaveBeenCalled()
    noAppStore.loadAccount()
    expect(noAppFake.account).not.toHaveBeenCalled()
    unsubNoApp()
  })

  it('report sets stripped errorMessage while quiet ignores NOT_CONNECTED', () => {
    const { deps } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const before = store.getState()
    store.quiet(new Error(NOT_CONNECTED))
    expect(store.getState()).toBe(before)
    expect(onChange).not.toHaveBeenCalled()

    store.quiet(new Error('Something broke'))
    expect(store.getState().error).toBe('Something broke')
    expect(onChange).toHaveBeenCalledTimes(1)

    store.report(new Error("Error invoking remote method 'app:x': Error: Denied"))
    expect(store.getState().error).toBe('Denied')
    expect(onChange).toHaveBeenCalledTimes(2)

    // report does NOT ignore NOT_CONNECTED.
    store.report(new Error(NOT_CONNECTED))
    expect(store.getState().error).toBe(NOT_CONNECTED)
    expect(onChange).toHaveBeenCalledTimes(3)

    store.setError(null)
    expect(store.getState().error).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(4)
    unsub()
  })

  it('updates CLI info, claudePath and storage mirror with subscriber notifications', () => {
    const { deps } = fakeDeps()
    const store = createAppStatusStore(deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.setClaudePath('/usr/local/bin/claude')
    store.setCodexInfo({ found: true, models: ['o3'] })
    store.setAgyInfo({ found: true, models: ['gemini'] })
    store.setGrokInfo({ found: false, models: [] })
    store.mirrorStorage('zumibot-theme', 'dark')
    store.mirrorStorage('zumibot-accent', 'teal')

    const s = store.getState()
    expect(s.claudePath).toBe('/usr/local/bin/claude')
    expect(s.codexInfo).toEqual({ found: true, models: ['o3'] })
    expect(s.agyInfo).toEqual({ found: true, models: ['gemini'] })
    expect(s.grokInfo).toEqual({ found: false, models: [] })
    expect(s.theme).toBe('dark')
    expect(s.accent).toBe('teal')
    expect(onChange).toHaveBeenCalledTimes(6)

    // Unrelated storage key does not change snapshot identity or notify.
    store.mirrorStorage('unrelated', 'dark')
    expect(store.getState()).toBe(s)
    expect(onChange).toHaveBeenCalledTimes(6)
    unsub()
  })

  it('attaches subscriptions on first listener and tears them down when the last leaves', () => {
    const { deps, onStatus, onStatusOff, onUsageChanged, onUsageOff } = fakeDeps()
    const store = createAppStatusStore(deps)
    expect(onStatus).not.toHaveBeenCalled()
    expect(onUsageChanged).not.toHaveBeenCalled()

    const offA = store.subscribe(vi.fn())
    const offB = store.subscribe(vi.fn())
    // One for connection status, one for watchMode.
    expect(onStatus).toHaveBeenCalledTimes(2)
    expect(onUsageChanged).toHaveBeenCalledTimes(1)

    offA()
    expect(onStatusOff).not.toHaveBeenCalled()
    expect(onUsageOff).not.toHaveBeenCalled()

    offB()
    expect(onStatusOff).toHaveBeenCalledTimes(2)
    expect(onUsageOff).toHaveBeenCalledTimes(1)
  })
})
