import { isAccent, type Accent, type ClaudeAccount, type ConnectionStatus, type ServerMode, type ThemePref } from '@zumibot/shared/types'
import type { AgyInfo, CodexInfo, GrokInfo } from '@zumibot/shared/engine'
import { errorMessage } from '../errors'
import { watchMode } from '../net/modeProbe'
import { accentFromStorage, themeFromStorage } from '../theme'
import { CONNECTION_GRACE_MS } from './connectionBar'
import { isNotConnected } from './resync'
import { isNotInPanel } from './panel'

export const ACCOUNT_REFRESH_MS = 1000

export interface AppStatusState {
  // undefined until the first status check resolves; null means the claude binary was not found
  claudePath: string | null | undefined
  // What Codex reports here: a Codex chat's composer waits on codex, not claude. Undefined until it answers (counted as found).
  codexInfo: CodexInfo | undefined
  agyInfo: AgyInfo | undefined
  grokInfo: GrokInfo | undefined
  error: string | null
  // The error is a list that failed to load by itself (`quiet`), not something the user did: the hub's Retry clears it (hubError.ts).
  errorLoad: boolean
  theme: ThemePref | null
  accent: Accent | null
  account: ClaudeAccount | null
  // Reconnecting disables send; the first connect is a plain load, later ones a resync.
  connection: ConnectionStatus
  everConnected: boolean
  graceElapsed: boolean
  // Sign-out lives on a server that holds a login; unknown until the server answers, so Account stays hidden till then.
  vps: boolean
}

export const initialAppStatusState: AppStatusState = {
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
}

export function applyClaudePath(state: AppStatusState, claudePath: string | null): AppStatusState {
  return state.claudePath === claudePath ? state : { ...state, claudePath }
}

export function applyCodexInfo(state: AppStatusState, codexInfo: CodexInfo | undefined): AppStatusState {
  return state.codexInfo === codexInfo ? state : { ...state, codexInfo }
}

export function applyAgyInfo(state: AppStatusState, agyInfo: AgyInfo | undefined): AppStatusState {
  return state.agyInfo === agyInfo ? state : { ...state, agyInfo }
}

export function applyGrokInfo(state: AppStatusState, grokInfo: GrokInfo | undefined): AppStatusState {
  return state.grokInfo === grokInfo ? state : { ...state, grokInfo }
}

export function applyError(state: AppStatusState, error: string | null, load = false): AppStatusState {
  const errorLoad = error !== null && load
  return state.error === error && state.errorLoad === errorLoad ? state : { ...state, error, errorLoad }
}

export function applyThemePref(state: AppStatusState, theme: ThemePref): AppStatusState {
  return state.theme === theme ? state : { ...state, theme }
}

export function applyAccentPref(state: AppStatusState, accent: Accent): AppStatusState {
  return state.accent === accent ? state : { ...state, accent }
}

/** Applies a cross-window `storage` event (island/popout mirroring the main window's theme or color theme). */
export function applyStorageMirror(state: AppStatusState, key: string | null, value: string | null): AppStatusState {
  const nextTheme = themeFromStorage(key, value)
  const nextAccent = accentFromStorage(key, value)
  const theme = nextTheme ?? state.theme
  const accent = nextAccent ?? state.accent
  if (theme === state.theme && accent === state.accent) return state
  return { ...state, theme, accent }
}

export function applyAccount(state: AppStatusState, account: ClaudeAccount | null): AppStatusState {
  return state.account === account ? state : { ...state, account }
}

/** Updates connection status; once connected, `everConnected` stays true across later drops. */
export function applyConnectionStatus(state: AppStatusState, connection: ConnectionStatus): AppStatusState {
  const everConnected = state.everConnected || connection === 'connected'
  if (state.connection === connection && state.everConnected === everConnected) return state
  return { ...state, connection, everConnected }
}

export function applyGraceElapsed(state: AppStatusState): AppStatusState {
  return state.graceElapsed ? state : { ...state, graceElapsed: true }
}

export function applyServerMode(state: AppStatusState, mode: ServerMode): AppStatusState {
  const vps = mode === 'vps'
  return state.vps === vps ? state : { ...state, vps }
}

export interface AppStatusStoreDeps {
  onStatus(cb: (s: ConnectionStatus) => void): () => void
  getMode(): Promise<ServerMode>
  /** Side effect run once per server mode answer (e.g. `editorTarget.setMode`). */
  onMode?(mode: ServerMode): void
  claudeStatus(): Promise<{ path: string | null }>
  getTheme(): Promise<ThemePref>
  setTheme(theme: ThemePref): Promise<ThemePref>
  getAccent(): Promise<unknown>
  setAccent(accent: Accent): Promise<Accent>
  account(): Promise<ClaudeAccount>
  onUsageChanged(cb: () => void): () => void
  /** Pages that draw none of the app's lists or views (island, Mission Control pop-out): skip account reads. */
  noApp?: boolean
  graceMs?: number
  accountRefreshMs?: number
}

export interface AppStatusStore {
  getState(): AppStatusState
  subscribe(listener: () => void): () => void
  /** First-connect-only loads: claudeStatus, getTheme, getAccent (ungated, matching App's resync). */
  loadFirst(onError?: (e: unknown) => void): void
  /** Loads the Claude account for the rail ring (ungated; skipped when `noApp`). */
  loadAccount(onError?: (e: unknown) => void): void
  changeTheme(theme: ThemePref, onError?: (e: unknown) => void): void
  changeAccent(accent: Accent, onError?: (e: unknown) => void): void
  mirrorStorage(key: string | null, value: string | null): void
  setClaudePath(path: string | null): void
  setCodexInfo(info: CodexInfo | undefined): void
  setAgyInfo(info: AgyInfo | undefined): void
  setGrokInfo(info: GrokInfo | undefined): void
  setError(error: string | null, load?: boolean): void
  report(e: unknown): void
  /** Loads that resync reruns: failing only because the socket is down again is not an error to show. */
  quiet(e: unknown): void
}

const noop = (): void => {}

export function createAppStatusStore(deps: AppStatusStoreDeps): AppStatusStore {
  let state: AppStatusState = initialAppStatusState
  const listeners = new Set<() => void>()
  let stop: (() => void) | null = null
  let themeRequest = 0
  let accentRequest = 0
  let modeResolved = false
  const graceMs = deps.graceMs ?? CONNECTION_GRACE_MS
  const accountRefreshMs = deps.accountRefreshMs ?? ACCOUNT_REFRESH_MS

  const set = (next: AppStatusState): void => {
    if (next === state) return
    state = next
    for (const l of [...listeners]) l()
  }

  const getState = (): AppStatusState => state

  const setError = (error: string | null, load = false): void => set(applyError(state, error, load))
  const report = (e: unknown): void => setError(errorMessage(e))
  // Loads that resync reruns: failing only because the socket is down again is not an error to show.
  const quiet = (e: unknown): void => {
    // The side panel lacks what these ask for: nothing the user did failed.
    if (!isNotConnected(e) && !isNotInPanel(e)) setError(errorMessage(e), true)
  }

  const loadAccount = (onError: (e: unknown) => void = quiet): void => {
    if (deps.noApp) return // the ring is the rail's, and the island and the Mission Control pop-out have no rail
    deps.account().then((account) => set(applyAccount(state, account)), onError)
  }

  const loadFirst = (onError: (e: unknown) => void = quiet): void => {
    deps.claudeStatus().then((s) => set(applyClaudePath(state, s.path)), onError)
    deps.getTheme().then((t) => set(applyThemePref(state, t)), onError)
    deps.getAccent().then((a) => set(applyAccentPref(state, isAccent(a) ? a : 'blue')), onError)
  }

  const changeTheme = (t: ThemePref, onError: (e: unknown) => void = report): void => {
    const request = ++themeRequest
    deps.setTheme(t).then((applied) => {
      if (request === themeRequest) set(applyThemePref(state, applied))
    }, onError)
  }

  const changeAccent = (a: Accent, onError: (e: unknown) => void = report): void => {
    const request = ++accentRequest
    deps.setAccent(a).then((applied) => {
      if (request === accentRequest) set(applyAccentPref(state, applied))
    }, onError)
  }

  const mirrorStorage = (key: string | null, value: string | null): void => set(applyStorageMirror(state, key, value))
  const setClaudePath = (path: string | null): void => set(applyClaudePath(state, path))
  const setCodexInfo = (info: CodexInfo | undefined): void => set(applyCodexInfo(state, info))
  const setAgyInfo = (info: AgyInfo | undefined): void => set(applyAgyInfo(state, info))
  const setGrokInfo = (info: GrokInfo | undefined): void => set(applyGrokInfo(state, info))

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    if (stop === null) {
      // Subscribed while something reads the store (App, for the page's life), ahead of App's resync effect.
      const offStatus = deps.onStatus((s) => set(applyConnectionStatus(state, s)))
      const offMode = modeResolved
        ? noop
        : watchMode(deps.onStatus, deps.getMode, (m) => {
            modeResolved = true
            set(applyServerMode(state, m))
            deps.onMode?.(m)
          })
      // A socket that never opens (proxy drops the WS upgrade) must not look like an empty, working app.
      let graceTimer: ReturnType<typeof setTimeout> | undefined
      if (!state.graceElapsed) {
        graceTimer = setTimeout(() => {
          graceTimer = undefined
          set(applyGraceElapsed(state))
        }, graceMs)
      }
      // The ring shows the session percent, which every reply updates: read the account again after usage changes (trailing,
      // since a turn can record several times).
      let accountTimer: ReturnType<typeof setTimeout> | undefined
      const offUsage = deps.noApp
        ? noop
        : deps.onUsageChanged(() => {
            clearTimeout(accountTimer)
            accountTimer = setTimeout(() => loadAccount(), accountRefreshMs)
          })
      stop = () => {
        offStatus()
        offMode()
        clearTimeout(graceTimer)
        clearTimeout(accountTimer)
        offUsage()
      }
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        stop?.()
        stop = null
      }
    }
  }

  return {
    getState,
    subscribe,
    loadFirst,
    loadAccount,
    changeTheme,
    changeAccent,
    mirrorStorage,
    setClaudePath,
    setCodexInfo,
    setAgyInfo,
    setGrokInfo,
    setError,
    report,
    quiet
  }
}
