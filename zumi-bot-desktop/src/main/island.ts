import { execFile } from 'node:child_process'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { BrowserWindow, ipcMain, screen } from 'electron'
import {
  ISLAND_AGENTS_MAX,
  ISLAND_PATH,
  parseIslandOpenTarget,
  type IslandOpenTarget,
  type IslandRect,
  type IslandWakeEvent
} from '@zumibot/shared/island'
import {
  POPUP_WIDTH,
  cleanIslandSize,
  islandBarRect,
  islandPillRect,
  type IslandSize,
  islandBounds,
  stripCentred,
  type IslandBarMode,
  type SlidingLayout
} from '@zumibot/shared/islandLayout'
import { agentsFor, loadIslandPrefs, saveIslandPrefs } from './islandPrefs'
import { isSameOrigin } from './navigation'
import { lockToOrigin } from './window'

export type IslandState = 'none' | 'hidden' | 'shown'

/**
 * No window without a connected server, or without a picked agent unless a voice conversation runs; hidden until the page
 * is ready and reports an icon, or until the page is ready and a voice conversation runs.
 */
export function islandWanted(s: {
  origin: string | null
  picked: number
  ready: boolean
  icons: number
  voice: boolean
  open: boolean
}): IslandState {
  // `open`: the page's popup is up. With no agent picked that is a voice request's chat; the window lives until it closes.
  if (s.origin === null || (s.picked === 0 && !s.voice && !s.open)) return 'none'
  return s.ready && (s.icons > 0 || s.voice || s.open) ? 'shown' : 'hidden'
}

/** A settled island window that is not on its page (a login redirect, a failed load) is sent back when the main window returns. */
export function needsIslandLoad(s: { hasWindow: boolean; loading: boolean; onIsland: boolean; failed: boolean }): boolean {
  return s.hasWindow && !s.loading && (s.failed || !s.onIsland)
}

/** Alt+F4 or the Overview's close on the island must not remove it for good: only a quit may close it. */
export function preventsIslandClose(s: { current: boolean; quitting: boolean }): boolean {
  return s.current && !s.quitting
}

/**
 * The island's own desktop entry (build/zumibot-island.desktop, hidden). Electron names a window's X11 WM_CLASS after
 * CHROME_DESKTOP, read when the window is made, so the island gets WM_CLASS zumibot-island and GNOME Shell files it
 * under that entry, not ZumiBot's. Filed under ZumiBot, the island was the app's only window once the main window
 * was hidden, and Ubuntu Dock's click activated it (it activates an app's first window, skip-taskbar or not) instead of
 * launching the second instance that shows the main window.
 */
export const ISLAND_DESKTOP_NAME = 'zumibot-island.desktop'

/** Runs `make` with CHROME_DESKTOP set to `name`, then puts the old value back (or none), even when it throws. */
export function withDesktopName<T>(env: NodeJS.ProcessEnv, name: string, make: () => T): T {
  const before = env['CHROME_DESKTOP']
  env['CHROME_DESKTOP'] = name
  try {
    return make()
  } finally {
    if (before === undefined) delete env['CHROME_DESKTOP']
    else env['CHROME_DESKTOP'] = before
  }
}

export interface IslandDrag {
  top: number
  screenY: number
  moved: boolean
}

/**
 * One step of a strip drag, tops on screen: the new drag, where to place the strip, and whether to save. The end places the
 * strip where the page slid it (`endTop`) or, from a page that sent moves, where the pointer took it, and saves only if that
 * is not where it began or a move went somewhere, so a plain click saves nothing.
 */
export function dragStep(
  d: IslandDrag | null,
  phase: 'start' | 'move' | 'end',
  screenY: number,
  top: number | null,
  endTop: number | null = null
): { drag: IslandDrag | null; place: number | null; save: boolean } {
  if (phase === 'start') return { drag: top === null ? null : { top, screenY, moved: false }, place: null, save: false }
  if (!d) return { drag: null, place: null, save: false }
  const at = d.top + (screenY - d.screenY)
  if (phase === 'move') return { drag: { ...d, moved: d.moved || at !== d.top }, place: at, save: false }
  const end = endTop ?? at
  return { drag: null, place: end, save: d.moved || end !== d.top }
}

const sameRect = (a: IslandRect, b: IslandRect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * What takes the pointer and is drawn (window coordinates): the strip and popup, or while a drag lasts the columns they slide
 * in. A voice-only island has no strip. A hidden top-docked island (`bar`, no popup) takes clicks only on its dot bar, so the
 * maximized app's title bar and toolbar under the strip stay usable.
 */
export function islandShape(
  l: SlidingLayout,
  dragging: boolean,
  bar: { mode: IslandBarMode; icons: number } | null = null,
  pill: IslandSize | null = null
): IslandRect[] {
  if (bar && !dragging && !l.popup && l.dock === 'top' && l.strip.height > 0) return [islandBarRect(l, bar.icons, bar.mode)]
  // The Dynamic Island: only the pill (and the popup) takes clicks; a drag still gets the whole track.
  if (pill && !dragging && l.dock === 'top' && l.strip.height > 0) {
    const r = islandPillRect(l, pill)
    return l.popup ? [r, l.popup] : [r]
  }
  if (dragging) {
    if (l.dock === 'top') {
      return l.popup ? [l.track, { x: 0, y: l.popup.y, width: l.track.width, height: l.popup.height }] : [l.track]
    }
    return l.popup ? [l.track, { x: 0, y: 0, width: POPUP_WIDTH, height: l.track.height }] : [l.track]
  }
  const strip = l.strip.height > 0 ? [l.strip] : []
  return l.popup ? [...strip, l.popup] : strip
}

/** True when a screen point falls in one of the rects, given in the coordinates of a window at `at`. */
export function inShape(p: { x: number; y: number }, at: { x: number; y: number }, rects: readonly IslandRect[]): boolean {
  return rects.some((r) => p.x >= at.x + r.x && p.x < at.x + r.x + r.width && p.y >= at.y + r.y && p.y < at.y + r.y + r.height)
}

const HOVER_POLL_MS = 50 // how often a Mac island checks whether the pointer is over the strip or popup

export interface IslandDeps {
  /**
   * How the transparent rest of the window lets clicks through. 'shape' (default): `setShape`, which only Windows and
   * Linux have. 'cursor' (macOS): the window ignores the mouse, forwarding moves to the page, except while the pointer is
   * over the shape; without it the island's full-height column took every click on the right of the screen.
   */
  hitTest?: 'shape' | 'cursor'
  /** The pointer in screen coordinates; only 'cursor' asks. */
  cursor?(): { x: number; y: number }
  prefsFile: string
  preload: string
  /** The primary display's work area. */
  area(): IslandRect
  openMain(t: IslandOpenTarget): void
  openAttachment(url: string, name: string, origin: string): Promise<boolean>
  /** True once the app is really quitting: the island window may then close. */
  quitting(): boolean
  /** The kind of the last screen source granted to that page (screen sharing from the island's chat popup). */
  screenSourceKind?(wc: Electron.WebContents): 'window' | 'monitor' | 'unknown'
}

export interface IslandHost {
  /** The desk shortcut: starts a voice conversation on the island, or asks the one that runs to stop. */
  voicePress(): void
  /**
   * The wake word fired: like voicePress but it only starts, never stops. The page gets `island:wake` start once it is ready
   * and has subscribed to wake events; with no origin, or a ready page that never subscribed, `onWakeUnsupported` runs and
   * nothing is sent. There is no fallback to voicePress: a wake never reaches an agent without the wake check.
   */
  wakeStart(): void
  /** Levels are dropped until the page is ready; a clip, no-speech or cancel is held until then. Ignored when no wake runs. */
  wakeEvent(e: IslandWakeEvent): void
  /** A wake that cannot go on (no server, a page without wake support): the caller must cancel its capture. */
  onWakeUnsupported(cb: () => void): void
  /** Every change of the voice flag (a request started or is over), for the wake word to pause on. */
  onVoiceChange(cb: (voice: boolean) => void): void
  /** A maximized or fullscreen window is active under the island (see coverWatch.ts): a top-docked strip hides to its bar. */
  setCovered(covered: boolean): void
  setOrigin(origin: string | null): void
  agentsChanged(): void
  dispose(): void
}

const URL_MAX = 4096
const NAME_MAX = 1000
const WAKE_READY_MS = 15_000 // a wake whose page is not ready by then is dropped, so a clip is never delivered minutes late
const TOP_MAX = 1_000_000 // far past any screen; islandBounds clamps the rest
const MAX_PANEL_INSET = 100 // no real taskbar/menu bar is thicker than this; larger Linux X11 workArea insets are multi-monitor _NET_WORKAREA artifacts
const DISPLAY_SETTLE_DELAYS_MS = [250, 800] as const

const execFileAsync = promisify(execFile)

/**
 * Computes the usable island area from a display's `bounds` and `workArea`.
 * On Linux X11/XWayland, `_NET_WORKAREA` is a single global rectangle across all outputs, so connecting a laptop to a
 * differently sized or vertically offset external monitor can shrink `workArea` by hundreds of pixels on the primary
 * display (pushing a top-docked island inches down from the top edge). Any edge inset larger than a real panel is
 * discarded in favor of `bounds` while keeping normal top/bottom/side panels intact.
 */
export function effectiveIslandArea(display: { bounds: IslandRect; workArea: IslandRect }): IslandRect {
  const { bounds: b, workArea: w } = display
  const leftInset = w.x - b.x
  const topInset = w.y - b.y
  const rightInset = b.x + b.width - (w.x + w.width)
  const bottomInset = b.y + b.height - (w.y + w.height)
  const left = leftInset >= 0 && leftInset <= MAX_PANEL_INSET ? leftInset : 0
  const top = topInset >= 0 && topInset <= MAX_PANEL_INSET ? topInset : 0
  const right = rightInset >= 0 && rightInset <= MAX_PANEL_INSET ? rightInset : 0
  const bottom = bottomInset >= 0 && bottomInset <= MAX_PANEL_INSET ? bottomInset : 0
  const width = b.width - left - right
  const height = b.height - top - bottom
  if (width <= 0 || height <= 0) return { ...b }
  return { x: b.x + left, y: b.y + top, width, height }
}

const KWIN_PIN_SCRIPT = [
  'const list = typeof workspace.windowList === "function" ? workspace.windowList() : (typeof workspace.clientList === "function" ? workspace.clientList() : []);',
  'for (let i = 0; i < list.length; i++) {',
  '  const w = list[i];',
  '  if (w && (w.resourceClass === "zumibot-island" || w.resourceName === "zumibot-island")) {',
  '    w.onAllDesktops = true;',
  '    w.skipTaskbar = true;',
  '    w.skipPager = true;',
  '    if ("skipSwitcher" in w) w.skipSwitcher = true;',
  '    if ("activities" in w) w.activities = [];',
  '  }',
  '}'
].join('\n')

function isKdeSession(): boolean {
  const desk = process.env['XDG_CURRENT_DESKTOP'] ?? ''
  return desk.toLowerCase().includes('kde') || process.env['KDE_FULL_SESSION'] === 'true'
}

let kwinPinInFlight = false

/**
 * On KDE Plasma (especially KWin Wayland + XWayland), KWin ignores Electron's `setVisibleOnAllWorkspaces(true)` and
 * X11 `_NET_WM_DESKTOP` / `_NET_WM_STATE_STICKY` client messages, leaving the island stuck on one virtual desktop.
 * Running a one-shot KWin script via D-Bus sets `onAllDesktops`, `activities`, `skipTaskbar`, `skipPager`, and
 * `skipSwitcher` directly on KWin's window object (Plasma 5 & 6).
 */
async function pinIslandOnKWin(): Promise<void> {
  if (kwinPinInFlight) return
  kwinPinInFlight = true
  const pluginName = 'zumibot-island-pin'
  const scriptPath = join(tmpdir(), `zumibot-island-pin-${process.pid}.js`)
  const dbus = (method: string, ...args: string[]) =>
    execFileAsync('dbus-send', [
      '--session',
      '--type=method_call',
      '--print-reply',
      '--dest=org.kde.KWin',
      '/Scripting',
      `org.kde.kwin.Scripting.${method}`,
      ...args
    ])
  try {
    await writeFile(scriptPath, KWIN_PIN_SCRIPT, { mode: 0o600 })
    await dbus('unloadScript', `string:${pluginName}`).catch(() => {})
    await dbus('loadScript', `string:${scriptPath}`, `string:${pluginName}`)
    await dbus('start')
    await new Promise((r) => {
      const t = setTimeout(r, 250)
      t.unref()
    })
    await dbus('unloadScript', `string:${pluginName}`).catch(() => {})
  } catch {
    // ignore if dbus-send or org.kde.KWin is unavailable
  } finally {
    await unlink(scriptPath).catch(() => {})
    kwinPinInFlight = false
  }
}

/**
 * Applies Linux WM flags once the island window is mapped:
 * - X11 EWMH via `wmctrl` (skip_taskbar, skip_pager, sticky, all desktops) for GNOME/XFCE/i3/X11 WMs.
 * - KWin Scripting via D-Bus on KDE Plasma where `kwin_wayland` ignores XWayland `_NET_WM_DESKTOP` hints.
 */
function applyLinuxWindowFlags(w: BrowserWindow): void {
  if (process.platform !== 'linux') return
  try {
    if (typeof w.getNativeWindowHandle !== 'function') return
    const handle = w.getNativeWindowHandle()
    if (handle.length < 4) return
    const xid = handle.readUInt32LE(0)
    if (!xid) return
    const hexId = `0x${xid.toString(16)}`
    execFile('wmctrl', ['-i', '-r', hexId, '-b', 'add,skip_taskbar,skip_pager,sticky'], () => {
      // ignore if wmctrl is not installed
    })
    execFile('wmctrl', ['-i', '-r', hexId, '-t', '-1'], () => {
      // ignore if wmctrl is not installed
    })
    if (isKdeSession()) void pinIslandOnKWin()
  } catch {
    // ignore
  }
}

export function createIslandHost(d: IslandDeps): IslandHost {
  let origin: string | null = null
  let win: BrowserWindow | null = null
  let ready = false
  let failed = false // the last main-frame load failed: its URL says nothing about whether the page is there
  let icons = 0
  let open = false
  let voice = false // a voice conversation was asked for and its page has not said it is over
  let wakeVoice = false // that conversation was started by the wake word, not the shortcut
  let wakeOpen = false // a wake capture is in progress: no clip, no-speech or cancel has gone out yet
  let wakeListen = false // this page load subscribed to island:wake
  let held: IslandWakeEvent[] = [] // wake events for a page that is not ready yet
  let wakeTimer: ReturnType<typeof setTimeout> | null = null
  let unsupportedCb: () => void = () => {}
  let voiceCb: (v: boolean) => void = () => {}
  let top: number | null = null // the strip's top as last placed (clamped), for a right-dock drag to start from
  let left: number | null = null // the strip's left as last placed (clamped), for a top-dock drag to start from
  let drag: IslandDrag | null = null
  let covered = false // an app is maximized under the island (top dock only)
  let bar: IslandBarMode | null = null // the page hid the strip to its bar: only that takes clicks
  let pill: IslandSize | null = null // the page draws the top dock as a pill this big: only that takes clicks
  let bounds: IslandRect | null = null // as last set: the window moves only with the work area
  let shape: IslandRect[] = [] // 'cursor' hit test: what takes the pointer, window coordinates
  let ignoring: boolean | null = null // 'cursor': the mouse state last set on the window
  let hoverTimer: ReturnType<typeof setInterval> | null = null
  let settleTimers: ReturnType<typeof setTimeout>[] = []

  function clearSettleTimers(): void {
    for (const t of settleTimers) clearTimeout(t)
    settleTimers = []
  }

  function scheduleSettle(delays: readonly number[] = DISPLAY_SETTLE_DELAYS_MS, forceBounds = true): void {
    clearSettleTimers()
    for (const delay of delays) {
      const t = setTimeout(() => {
        if (!win || win.isDestroyed() || !win.isVisible()) return
        if (forceBounds) bounds = null
        place()
        applyLinuxWindowFlags(win)
      }, delay)
      t.unref()
      settleTimers.push(t)
    }
  }

  function setHitArea(w: BrowserWindow, rects: IslandRect[]): void {
    if (d.hitTest !== 'cursor') {
      w.setShape(rects)
      return
    }
    shape = rects
    hover()
  }

  function hover(): void {
    if (!win || win.isDestroyed() || !bounds) return
    const over = drag !== null || inShape((d.cursor ?? (() => screen.getCursorScreenPoint()))(), bounds, shape)
    if (ignoring === !over) return
    ignoring = !over
    win.setIgnoreMouseEvents(!over, { forward: true })
  }

  function setVoice(v: boolean): void {
    if (!v) {
      if (wakeTimer) clearTimeout(wakeTimer)
      wakeTimer = null
      wakeVoice = false
      wakeOpen = false
      held = []
    }
    if (voice === v) return
    voice = v
    voiceCb(v)
  }

  const prefs = (): ReturnType<typeof loadIslandPrefs> => loadIslandPrefs(d.prefsFile)
  const agents = (): string[] => (origin === null ? [] : agentsFor(prefs(), origin))

  // The sender is the island's own top frame on the connected origin: the login page or a subframe never passes.
  const isSender = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
    !!win &&
    !win.isDestroyed() &&
    origin !== null &&
    e.sender === win.webContents &&
    !!e.senderFrame &&
    e.senderFrame === e.sender.mainFrame &&
    isSameOrigin(e.senderFrame.url, origin)

  // Only the document the island page runs in counts as ready: a login redirect lands on another path.
  const onIslandPage = (): boolean => {
    if (!win || win.isDestroyed() || origin === null) return false
    try {
      const u = new URL(win.webContents.getURL())
      return u.origin === new URL(origin).origin && u.pathname === ISLAND_PATH
    } catch {
      return false
    }
  }

  function place(at?: number): SlidingLayout | null {
    if (!win || win.isDestroyed() || (icons < 1 && !voice)) return null
    const curPrefs = prefs()
    const isTop = curPrefs.dock === 'top'
    const p = islandBounds({
      area: d.area(),
      top: isTop ? curPrefs.top : (at ?? curPrefs.top),
      left: isTop ? (at ?? curPrefs.left ?? null) : (curPrefs.left ?? null),
      icons,
      open,
      dock: curPrefs.dock
    })
    top = p.top
    left = p.left ?? null
    // The window is the work area's column and moves only with it: under Mutter on some setups each move of it reached the
    // screen up to a second late, so a drag slides the strip inside it instead.
    // On Linux X11/KWin, monitor hotplug or dock switches can shift the real window bounds or hit fixed WM_NORMAL_HINTS
    // min/max size constraints, so check actual bounds when available and temporarily unlock resizable on size changes.
    const actual = typeof win.getBounds === 'function' ? win.getBounds() : bounds
    if (!bounds || !sameRect(bounds, p.window) || !actual || !sameRect(actual, p.window)) {
      const sizeChanged = !actual || actual.width !== p.window.width || actual.height !== p.window.height
      if (sizeChanged && typeof win.setResizable === 'function') win.setResizable(true)
      win.setBounds(p.window)
      if (sizeChanged && typeof win.setResizable === 'function') win.setResizable(false)
      bounds = p.window
    }
    // Window coordinates: the transparent rest is click-through on X11 and not drawn.
    const hide = isTop && covered
    setHitArea(win, islandShape(p.layout, drag !== null, hide && bar && !open ? { mode: bar, icons } : null, isTop ? pill : null))
    win.webContents.send('island:layout', hide ? { ...p.layout, covered: true } : p.layout)
    return p.layout
  }

  function destroyWindow(): void {
    const w = win
    win = null
    ready = false
    open = false
    wakeListen = false
    setVoice(false) // the page that ran it is gone
    drag = null
    bounds = null
    shape = []
    ignoring = null
    if (hoverTimer) clearInterval(hoverTimer)
    hoverTimer = null
    clearSettleTimers()
    if (w && !w.isDestroyed()) w.destroy()
  }

  function createWindow(o: string): void {
    // Its own WM_CLASS (see ISLAND_DESKTOP_NAME): synchronous, so nothing else in this process sees the swapped name.
    const w = withDesktopName(
      process.env,
      ISLAND_DESKTOP_NAME,
      () =>
        new BrowserWindow({
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          // skipTaskbar does nothing on Linux X11; the toolbar type is what makes the window manager skip the taskbar and
          // pager, which keeps the island out of the Super overview and Alt+Tab (GNOME Shell drops every skip-taskbar
          // window from both) and out of the dock's window count. It does not keep the dock from activating it: only its
          // own WM_CLASS does that.
          // Linux only: macOS has no such type (a frameless window is never in its Dock or Cmd+Tab list anyway).
          ...(d.hitTest === 'cursor' ? {} : { type: 'toolbar' }),
          skipTaskbar: true,
          alwaysOnTop: true,
          hasShadow: false,
          show: false,
          title: 'ZumiBot',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webviewTag: false,
            preload: d.preload,
            additionalArguments: [`--zumibot-origin=${o}`, '--zumibot-island=1']
          }
        })
    )
    win = w
    failed = false
    bounds = null
    w.setAlwaysOnTop(true, 'floating')
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    lockToOrigin(w.webContents, o, () => w)
    if (d.hitTest === 'cursor') {
      w.setIgnoreMouseEvents(true, { forward: true })
      ignoring = true
      hoverTimer = setInterval(hover, HOVER_POLL_MS)
    }
    // A new document (reload, login redirect) has not said ready yet, and its popup is gone.
    w.webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument || win !== w) return
      if (ready) setVoice(false) // a reload or redirect of a page that was up ends its conversation; the first load keeps the request
      wakeListen = false // the new document subscribes again
      ready = false
      failed = false
      open = false
      drag = null
      apply()
    })
    w.webContents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3 && win === w) {
        ready = false
        failed = true
        if (wakeVoice) setVoice(false) // its clip would otherwise wait for a page that may load minutes later
        apply()
      }
    })
    w.webContents.on('render-process-gone', () => {
      console.error('the island page crashed')
      if (win === w) destroyWindow() // comes back with the next origin or agent change
    })
    // Destroyed windows skip this (destroyWindow), so only a user's close lands here; a quit closes every window too.
    w.on('close', (e) => {
      if (preventsIslandClose({ current: win === w, quitting: d.quitting() })) e.preventDefault()
    })
    w.on('closed', () => {
      if (win === w) {
        if (hoverTimer) clearInterval(hoverTimer)
        hoverTimer = null
        win = null
        ready = false
      }
    })
    void w.loadURL(`${o}${ISLAND_PATH}`).catch(() => {})
  }

  function apply(): void {
    const state = islandWanted({ origin, picked: agents().length, ready, icons, voice, open })
    if (state === 'none') {
      destroyWindow()
      icons = 0
      return
    }
    if (!win || win.isDestroyed()) createWindow(origin!)
    if (!win) return
    place()
    if (state === 'shown') {
      if (!win.isVisible()) {
        win.showInactive() // never steals focus
        // X11/KWin: _NET_WM_STATE flags (skip-taskbar and every-workspace) are messages to the window manager, which
        // takes them only once the window is mapped (before the first show KWin/Mutter can ignore them).
        win.setSkipTaskbar(true)
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        applyLinuxWindowFlags(win)
        bounds = null // the bounds and shape set on a window not yet mapped may not have reached X: apply them again now
        place()
        if (process.platform === 'linux') scheduleSettle([300], false)
      }
    } else win.hide()
  }

  const onReady = (e: Electron.IpcMainEvent): void => {
    if (!isSender(e) || !onIslandPage()) return
    ready = true
    apply()
    if (!win || win.isDestroyed()) return
    // A wake before the page was up: its events were held. A page that did not subscribe cannot check the clip.
    if (wakeVoice) {
      if (wakeTimer) clearTimeout(wakeTimer)
      wakeTimer = null
      if (wakeListen) flushHeld()
      else wakeFailed()
    } else if (voice) {
      // A conversation asked for before the page was up: it listens from mount, so it hears this.
      win.webContents.send('island:voice', true)
    }
  }
  const onWakeListen = (e: Electron.IpcMainEvent): void => {
    if (isSender(e)) wakeListen = true
  }
  function flushHeld(): void {
    const events = held
    held = []
    if (win && !win.isDestroyed()) for (const e of events) win.webContents.send('island:wake', e)
  }
  function wakeFailed(): void {
    setVoice(false)
    apply() // a voice-only window has nothing left to show
    unsupportedCb()
  }
  const onVoiceEnded = (e: Electron.IpcMainEvent): void => {
    if (!isSender(e) || !voice) return
    setVoice(false)
    apply()
  }
  const onShape = (e: Electron.IpcMainEvent, n: unknown, o: unknown, b?: unknown): void => {
    if (!isSender(e) || typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > ISLAND_AGENTS_MAX || typeof o !== 'boolean') return
    const opening = !open && o
    icons = n
    open = o
    bar = b === 'bar' || b === 'peek' ? b : null
    pill = bar === null ? cleanIslandSize(b) : null
    apply()
    if (opening && !voice && win && !win.isDestroyed()) win.focus()
  }
  // The page's screenY is not used: X11 Chromium works it out from the window origin it asked for at setBounds, before the
  // window manager has moved the window, so it could run a move's delta past the pointer. The X pointer itself is the truth.
  // (Older shells read screenY, so the page still sends it.) A page that slides the strip itself sends no moves and gives its
  // final top, in window coordinates; an older page sends moves, and the strip then follows the pointer in the layout.
  const onDrag = (e: Electron.IpcMainEvent, phase: unknown, _screenCoord: unknown, slid: unknown): void => {
    if (!isSender(e)) return
    if (phase !== 'start' && phase !== 'move' && phase !== 'end') return
    const curPrefs = prefs()
    const isTop = curPrefs.dock === 'top'
    const areaOrigin = Math.round(isTop ? d.area().x : d.area().y)
    const endPos =
      phase === 'end' && typeof slid === 'number' && Number.isFinite(slid) && Math.abs(slid) <= TOP_MAX
        ? areaOrigin + slid
        : null
    const cursor = screen.getCursorScreenPoint()
    const step = dragStep(drag, phase, isTop ? cursor.x : cursor.y, isTop ? left : top, endPos)
    drag = step.drag
    let placed: SlidingLayout | null = null
    if (phase === 'start' && drag)
      place(drag.top) // the shape becomes the track the page slides the strip and popup in
    else if (step.place !== null) placed = place(step.place)
    if (step.save) {
      // A strip dropped on the centre (it snaps there) is saved as centred, so it stays centred as agents come and go.
      const { left: _old, ...rest } = curPrefs
      const topPrefs = placed && stripCentred(placed) ? rest : { ...curPrefs, left }
      try {
        saveIslandPrefs(d.prefsFile, isTop ? topPrefs : { ...curPrefs, top })
      } catch (err) {
        console.error('saving the island position failed:', err)
      }
    }
  }
  const onOpenMain = (e: Electron.IpcMainEvent, raw: unknown): void => {
    if (!isSender(e)) return
    const t = parseIslandOpenTarget(raw)
    if (t) d.openMain(t)
  }
  const onAgents = (e: Electron.IpcMainInvokeEvent): string[] => (isSender(e) ? agents() : [])
  const onScreenSourceKind = (e: Electron.IpcMainInvokeEvent): 'window' | 'monitor' | 'unknown' =>
    isSender(e) ? (d.screenSourceKind?.(e.sender) ?? 'unknown') : 'unknown'
  const onOpenAttachment = (e: Electron.IpcMainInvokeEvent, url: unknown, name: unknown): Promise<boolean> | boolean =>
    isSender(e) &&
    origin !== null &&
    typeof url === 'string' &&
    url.length <= URL_MAX &&
    typeof name === 'string' &&
    name.length <= NAME_MAX
      ? d.openAttachment(url, name, origin)
      : false

  ipcMain.on('island:ready', onReady)
  ipcMain.on('island:voiceEnded', onVoiceEnded)
  ipcMain.on('island:wakeListen', onWakeListen)
  ipcMain.on('island:shape', onShape)
  ipcMain.on('island:drag', onDrag)
  ipcMain.on('island:openMain', onOpenMain)
  ipcMain.handle('island:agents', onAgents)
  ipcMain.handle('island:openAttachment', onOpenAttachment)
  ipcMain.handle('island:screenSourceKind', onScreenSourceKind)

  const displayChanged = (): void => {
    bounds = null
    place()
    if (win && !win.isDestroyed() && win.isVisible()) applyLinuxWindowFlags(win)
    scheduleSettle()
  }
  screen.on('display-metrics-changed', displayChanged)
  screen.on('display-added', displayChanged)
  screen.on('display-removed', displayChanged)

  return {
    voicePress() {
      if (origin === null) return
      if (!voice) {
        setVoice(true)
        apply() // makes the window if no agent is picked; the page hears it once ready
        if (ready && win && !win.isDestroyed()) win.webContents.send('island:voice', true)
      } else if (ready && win && !win.isDestroyed()) {
        win.webContents.send('island:voice', false) // the page stops the talk and answers with voiceEnded
      } else {
        setVoice(false) // no page to answer: do not leave a hidden window waiting
        apply()
      }
    },
    wakeStart() {
      if (origin === null || voice) {
        unsupportedCb()
        return
      }
      setVoice(true)
      wakeVoice = true
      wakeOpen = true
      held = [{ phase: 'start' }]
      apply() // makes the window if no agent is picked
      if (ready && win && !win.isDestroyed()) {
        if (wakeListen) flushHeld()
        else wakeFailed()
      } else {
        wakeTimer = setTimeout(() => {
          wakeTimer = null
          if (!wakeVoice || ready) return
          setVoice(false) // drops the held events and, through onVoiceChange, the capture
          apply()
        }, WAKE_READY_MS)
        wakeTimer.unref()
      }
    },
    wakeEvent(e) {
      if (!wakeOpen) return
      const live = ready && wakeListen && !!win && !win.isDestroyed()
      if (e.phase === 'level') {
        if (live) win!.webContents.send('island:wake', e)
        return
      }
      wakeOpen = false // a clip, no-speech or cancel is the last event of a capture
      held.push(e)
      if (live) flushHeld()
    },
    onWakeUnsupported(cb) {
      unsupportedCb = cb
    },
    onVoiceChange(cb) {
      voiceCb = cb
    },
    setCovered(next) {
      if (next === covered) return
      covered = next
      if (!next) bar = null // the page sends its own shape again once it sees the layout
      place()
    },
    setOrigin(next) {
      if (next === origin) {
        // The main window is back on the app: bring a stranded island window (login page, failed load) back to its page.
        if (!win || win.isDestroyed()) apply()
        else if (
          origin !== null &&
          needsIslandLoad({ hasWindow: true, loading: win.webContents.isLoading(), onIsland: onIslandPage(), failed })
        ) {
          void win.loadURL(`${origin}${ISLAND_PATH}`).catch(() => {})
        }
        return
      }
      origin = next
      destroyWindow() // the preload's origin is fixed at creation, so another server gets a new window
      icons = 0
      apply()
    },
    agentsChanged() {
      apply()
      if (win && !win.isDestroyed()) {
        place()
        win.webContents.send('island:agents', agents())
      }
    },
    dispose() {
      ipcMain.removeListener('island:ready', onReady)
      ipcMain.removeListener('island:voiceEnded', onVoiceEnded)
      ipcMain.removeListener('island:wakeListen', onWakeListen)
      ipcMain.removeListener('island:shape', onShape)
      ipcMain.removeListener('island:drag', onDrag)
      ipcMain.removeListener('island:openMain', onOpenMain)
      ipcMain.removeHandler('island:agents')
      ipcMain.removeHandler('island:openAttachment')
      ipcMain.removeHandler('island:screenSourceKind')
      screen.removeListener('display-metrics-changed', displayChanged)
      screen.removeListener('display-added', displayChanged)
      screen.removeListener('display-removed', displayChanged)
      origin = null
      destroyWindow() // clears the wake timer through setVoice(false)
    }
  }
}
