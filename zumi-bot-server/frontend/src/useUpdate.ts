import { useSyncExternalStore } from 'react'
import type { DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import type { UpdateStatus } from '@zumibot/shared/update'
import { api } from './api'
import {
  asksBusy,
  desktopErrorKey,
  desktopToastError,
  desktopWorking,
  installTarget,
  ipcErrorText,
  settledDesktop,
  shellBehind,
  toastOffer,
  type ToastOffer
} from './state/desktopUpdate'
import {
  DISMISS_KEY,
  busyPrompt,
  callErrorText,
  clearedText,
  dismissStep,
  installErrorText,
  reloadNotice,
  rollBackPrompt,
  runOutcome
} from './state/update'

/** What a running install remembers, to know when the server's answer means it is over. */
interface Run {
  before: string
  seenAt: number | null
}
type Kind = 'install' | 'rollBack' | 'desktop'

export interface UpdateView {
  status: UpdateStatus | null
  /** The desktop app's own update; null in a browser and in a shell that cannot update itself. */
  desktop: DesktopUpdateStatus | null
  run: Run | null
  /** A confirm waiting for the user: 'ask' before every roll back, 'busy' when replies are running. */
  confirm: { kind: Kind; stage: 'ask' | 'busy'; prompt: string } | null
  message: string | null
  /** An Update or Roll back call is in flight (its buttons wait). */
  pending: boolean
  /** The release the toast offers, null for none. */
  toast: ToastOffer | null
  /** Why the last desktop install did not happen: the toast's alone, About has it in its row. */
  desktopError: string | null
  /** The server runs a newer build than this tab loaded: the toast offers a reload (never forced). */
  reload: string | null
}

const POLL_MS = 2000

// One store for the toast, the overlay and About: they all read the same status, and the server pushes it once.
let view: UpdateView = {
  status: null,
  desktop: null,
  run: null,
  confirm: null,
  message: null,
  pending: false,
  toast: null,
  desktopError: null,
  reload: null
}
let dismissed: string | null = null
let settled: DesktopUpdateStatus | null = null // `desktop` without the checks, so an hourly one does not blink the toast
// The desktop error the user closed. For the session, since the shell loads the Local page again after a cancel.
const ERROR_CLOSED_KEY = 'zumibot.update.desktopErrorClosed'
let errorClosed: string | null = null
let shellAskedFor: string | null = null // the server's release the shell was told to check for: once each, whatever it answers
const listeners = new Set<() => void>()
let stop: (() => void) | null = null
let poll: ReturnType<typeof setInterval> | null = null

try {
  dismissed = localStorage.getItem(DISMISS_KEY)
} catch {
  // Storage can be blocked; the toast then shows again after a reload.
}
try {
  errorClosed = sessionStorage.getItem(ERROR_CLOSED_KEY)
} catch {
  // The same.
}

function set(patch: Partial<UpdateView>): void {
  const next = { ...view, ...patch }
  next.toast = toastOffer(next.status, settled, dismissed)
  next.desktopError = desktopToastError(settled, errorClosed)
  // While a run waits, receive reloads by itself once the version changes. A desktop install stops the Local server and
  // restarts the app: a reload then would only find no server.
  const leaving = desktopWorking(next.desktop) && next.status?.local === true
  next.reload = next.run || leaving ? null : reloadNotice(next.status?.current, __APP_VERSION__)
  view = next
  for (const l of [...listeners]) l()
}

function receive(s: UpdateStatus): void {
  // Another tab (or the server's own timer) started an install: this tab waits for it too.
  const run = view.run ?? (s.installing ? { before: s.current, seenAt: s.lastResult?.at ?? null } : null)
  const outcome = run ? runOutcome(run, s) : 'wait'
  if (run && outcome === 'reload') return location.reload()
  if (run && outcome === 'clear') {
    // It ended without a restart: drop the overlay and say why, instead of waiting for a restart that will not come.
    stopPolling()
    set({ status: s, run: null, message: clearedText(s, run.seenAt) })
    return askShell()
  }
  set({ status: s, run })
  askShell()
  if (run) startPolling()
}

function closeDesktopError(key: string | null): void {
  errorClosed = key
  try {
    if (key === null) sessionStorage.removeItem(ERROR_CLOSED_KEY)
    else sessionStorage.setItem(ERROR_CLOSED_KEY, key)
  } catch {
    // Not remembered across a reload; fine.
  }
}

// Never a `run`: the overlay waits for a server to come back, and this ends with the app's restart or the shell's reload.
function receiveDesktop(s: DesktopUpdateStatus): void {
  settled = settledDesktop(settled, s)
  // A new try: the same error again is news.
  if (desktopWorking(s) && errorClosed !== null) closeDesktopError(null)
  set({ desktop: s })
  askShell()
}

/** Has a shell that is behind its own server check now, so the toast's Update already finds the app's release. */
function askShell(): void {
  const version = view.status?.latest?.version ?? null
  if (version === shellAskedFor || !shellBehind(view.status, view.desktop)) return
  shellAskedFor = version
  api.desktop?.desktopUpdate?.check().then(receiveDesktop, () => undefined) // refused: a click asks again
}

function refreshDesktop(): void {
  api.desktop?.desktopUpdate?.status().then(receiveDesktop, () => undefined) // refused: no row, as in an older shell
}

function refresh(): void {
  api.update.status().then(receive, () => undefined) // down while the server restarts
}

function startPolling(): void {
  if (poll) return
  // The socket drops and reconnects across the restart, but a poll also covers a tab whose socket was already gone.
  poll = setInterval(() => {
    if (view.run) refresh()
    else stopPolling()
  }, POLL_MS)
}
function stopPolling(): void {
  if (poll) clearInterval(poll)
  poll = null
}

function start(): void {
  const offStatus = api.connection.onStatus((c) => c === 'connected' && refresh())
  const offChanged = api.update.onChanged(receive)
  const offDesktop = api.desktop?.desktopUpdate?.onChanged(receiveDesktop)
  // Coming back to the tab (or the desktop window out of the tray) asks too: the server checks the site again when its
  // last answer is stale, and a newer release then reaches every tab as update:changed, toast and all.
  const onVisible = (): void => {
    if (document.visibilityState !== 'visible') return
    refresh()
    refreshDesktop()
  }
  document.addEventListener('visibilitychange', onVisible)
  refresh() // the first connect may already be over; a refusal while offline passes, the next connect asks again
  refreshDesktop()
  stop = () => {
    offStatus()
    offChanged()
    offDesktop?.()
    document.removeEventListener('visibilitychange', onVisible)
    stopPolling()
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  if (listeners.size === 1) start()
  return () => {
    listeners.delete(l)
    if (listeners.size === 0) {
      stop?.()
      stop = null
    }
  }
}

export function useUpdate(): UpdateView {
  return useSyncExternalStore(subscribe, () => view)
}

// Module-level, not state: a second click lands before React has drawn the disabled button.
let starting = false

/** A new try closes what the last one left. */
function closeMessages(): void {
  if (settled?.error) closeDesktopError(desktopErrorKey(settled))
  set({ message: null })
}

async function begin(kind: Exclude<Kind, 'desktop'>, force: boolean): Promise<void> {
  const s = view.status
  if (!s || starting || view.run || desktopWorking(view.desktop)) return
  starting = true
  closeMessages()
  set({ message: null, pending: true })
  try {
    const r = await (kind === 'install' ? api.update.install({ force }) : api.update.rollBack({ force }))
    if ('busy' in r) return set({ message: null, confirm: { kind, stage: 'busy', prompt: busyPrompt(kind, r.busy) } })
    // A status that arrived meanwhile may already have set the run (the server pushes installing first); keep it.
    set({ confirm: null, run: view.run ?? { before: s.current, seenAt: s.lastResult?.at ?? null } })
    startPolling()
  } catch (e) {
    set({ confirm: null, run: null, message: installErrorText(e) })
  } finally {
    starting = false
    set({ pending: false })
  }
}

async function beginDesktop(force: boolean): Promise<void> {
  const bridge = api.desktop?.desktopUpdate
  if (!bridge || starting || view.run || desktopWorking(view.desktop)) return
  starting = true
  closeMessages()
  set({ pending: true })
  try {
    if (!force && asksBusy(view.status)) {
      const n = await api.update.busy()
      if (n > 0) return set({ confirm: { kind: 'desktop', stage: 'busy', prompt: busyPrompt('install', n) } })
    }
    // Settles when the install is over; how it goes arrives as statuses, so only a refusal is an error here.
    await bridge.install()
  } catch (e) {
    set({ message: ipcErrorText(e) })
  } finally {
    starting = false
    set({ pending: false })
  }
}

/** Updates the desktop app itself, whatever the server offers (About's Desktop app row). */
export const startDesktopUpdate = (): Promise<void> => beginDesktop(false)

/** Update on the Local page before its shell has seen the release: the shell's fresh answer decides what is installed. */
async function checkThenInstall(): Promise<void> {
  if (starting || view.run) return
  starting = true
  closeMessages()
  set({ pending: true })
  try {
    const s = await api.desktop?.desktopUpdate?.check()
    if (s) receiveDesktop(s)
  } catch {
    // The shell cannot tell: the server's update still works.
  }
  // Handed over in one go, with no await between: the install takes the guard again before another click can.
  starting = false
  set({ pending: false })
  return install()
}

const install = (): Promise<void> => (installTarget(view.status, settled) === 'desktop' ? beginDesktop(false) : begin('install', false))

/** Starts an update (of the desktop app when that is what Install means here) or a roll back. A roll back always asks first; with replies running either asks again (the confirm in `view.confirm`). */
export function startUpdate(kind: 'install' | 'rollBack' = 'install'): Promise<void> {
  if (kind === 'install') return shellBehind(view.status, view.desktop) ? checkThenInstall() : install()
  const last = view.status?.lastResult
  if (last) {
    if (!starting && !view.run) set({ message: null, confirm: { kind, stage: 'ask', prompt: rollBackPrompt(last) } })
    return Promise.resolve()
  }
  return begin(kind, false)
}
export const answerConfirm = (yes: boolean): Promise<void> => {
  const c = view.confirm
  set({ confirm: null })
  // 'Yes' to the first ask still lets the server say replies are running; only the busy prompt forces.
  if (!yes || !c) return Promise.resolve()
  return c.kind === 'desktop' ? beginDesktop(true) : begin(c.kind, c.stage === 'busy')
}

/** The toast's x: an error line goes first; the version is hidden (and remembered) only when none shows. */
export function dismissToast(): void {
  const step = dismissStep(view.toast?.version ?? null, view.message ?? view.desktopError)
  if (step === 'message') return dismissMessage()
  if (step === 'none' || view.toast === null) return
  dismissed = view.toast.version
  try {
    localStorage.setItem(DISMISS_KEY, view.toast.version)
  } catch {
    // Not remembered across a reload; fine.
  }
  set({})
}

/** Closes the error line that shows: the page's own first, then the desktop app's. */
export function dismissMessage(): void {
  if (view.message === null && settled) closeDesktopError(desktopErrorKey(settled))
  set({ message: null })
}

/** Runs a status-returning call and publishes what it returns (Check); false when it failed. */
export async function updateCall(call: () => Promise<UpdateStatus>): Promise<boolean> {
  set({ message: null })
  try {
    receive(await call())
    return true
  } catch (e) {
    set({ message: callErrorText(e) })
    return false
  }
}

/** Check for updates: the server's, and the desktop app's when there is one. */
export async function checkUpdates(): Promise<void> {
  const bridge = api.desktop?.desktopUpdate
  // A check that found no answer is in the status; only a refused call throws.
  const [, refused] = await Promise.all([
    updateCall(() => api.update.check()),
    bridge?.check().then(
      (s) => (receiveDesktop(s), null),
      (e: unknown) => ipcErrorText(e)
    )
  ])
  if (refused && view.message === null) set({ message: refused })
}
