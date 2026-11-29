import { BrowserWindow, nativeTheme } from 'electron'
import { MISSION_POPOUT } from '@zumibot/shared/appPaths'
import { cleanChatId } from '@zumibot/shared/popout'
import { isSameOrigin } from './navigation'
import { APP_ICON, lockToOrigin, whenRealScreen, windowBackground, workAreas } from './window'
import { createWindowStateTracker, initialBounds, loadWindowState, saveWindowState } from './windowState'

const DEFAULT_SIZE = { width: 1280, height: 800 }
const STATE_SAVE_MS = 500 // a move/resize is saved once the window has stayed put this long

/** Page input reaching the main process: a chat id is a short string, never a path or a control character. */
export function parseChatId(v: unknown): string | null {
  const id = cleanChatId(v)
  return id !== null && !/[/\\]/.test(id) ? id : null
}

export const missionUrl = (origin: string): string => `${origin}${MISSION_POPOUT}`

/** The sender is the mission window's own top frame on the origin it was made for: a login redirect or a subframe never passes. */
export function isMissionSender(
  e: { sender: unknown; senderFrame?: { url: string } | null },
  win: { isDestroyed(): boolean; webContents: { mainFrame: unknown } } | null,
  origin: string | null
): boolean {
  return (
    !!win &&
    !win.isDestroyed() &&
    origin !== null &&
    e.sender === win.webContents &&
    !!e.senderFrame &&
    e.senderFrame === win.webContents.mainFrame &&
    isSameOrigin(e.senderFrame.url, origin)
  )
}

export interface MissionDeps {
  preload: string
  /** `mission-window.json` in userData. */
  boundsFile: string
  /** The shell's one saved factor: the window follows it, as every server view and popout does. */
  zoom(): number
}

export interface MissionHost {
  /** Opens the window for this server, or focuses the one that is open for it; another server's window is replaced. */
  open(origin: string, mode: 'local' | 'vps'): void
  /** The server a message came from, when its sender is the mission window's own main frame on that server's origin. */
  senderOrigin(e: { sender: unknown; senderFrame?: { url: string } | null }): string | null
  /** Closes the window when it belongs to this server (it left the list, its view shows the error page, a switch). */
  closeOrigin(origin: string): void
  /** The shell's factor changed. */
  setZoom(factor: number): void
  /** Closes it without asking: the app quits. */
  closeAll(): void
}

export function createMissionHost(d: MissionDeps): MissionHost {
  let win: BrowserWindow | null = null
  let winOrigin: string | null = null

  function focus(w: BrowserWindow): void {
    // Like every window: never shown while the window manager has no monitor (screenGuard).
    whenRealScreen(w, () => {
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
    })
  }

  function create(origin: string, mode: 'local' | 'vps'): BrowserWindow {
    const saved = loadWindowState(d.boundsFile)
    const w = new BrowserWindow({
      ...initialBounds(saved, workAreas(), DEFAULT_SIZE),
      minWidth: 480,
      minHeight: 320,
      title: 'ZumiBot Mission Control',
      icon: APP_ICON,
      show: false,
      backgroundColor: windowBackground(),
      darkTheme: nativeTheme.shouldUseDarkColors,
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        preload: d.preload,
        additionalArguments: [`--zumibot-origin=${origin}`, `--zumibot-mode=${mode}`]
      }
    })
    win = w
    winOrigin = origin
    lockToOrigin(w.webContents, origin, () => w)
    w.webContents.on('did-finish-load', () => w.webContents.setZoomFactor(d.zoom()))
    // A page that sets its own <title> would rename the window.
    w.on('page-title-updated', (e) => e.preventDefault())
    w.once('ready-to-show', () => focus(w))

    const tracker = createWindowStateTracker({
      initial: w.getBounds(),
      read: () =>
        w.isDestroyed()
          ? null
          : { bounds: w.getBounds(), maximized: w.isMaximized(), minimized: w.isMinimized(), fullScreen: w.isFullScreen() },
      save: (s) => saveWindowState(d.boundsFile, s),
      delayMs: STATE_SAVE_MS,
      onError: (err) => console.error('saving the mission window state failed:', err)
    })
    w.on('resize', tracker.changed)
    w.on('move', tracker.changed)
    w.on('maximize', tracker.changed)
    w.on('unmaximize', tracker.changed)
    // Plain close: it is not the main window, so no close flow and no hide to the tray.
    w.on('close', tracker.flush)
    w.webContents.on('render-process-gone', () => {
      console.error('the mission page crashed')
      if (win === w) close()
    })
    w.on('closed', () => {
      if (win === w) {
        win = null
        winOrigin = null
      }
    })
    void w.loadURL(missionUrl(origin)).catch(() => {})
    return w
  }

  function close(): void {
    const w = win
    win = null
    winOrigin = null
    if (w && !w.isDestroyed()) w.close()
  }

  return {
    open(origin, mode) {
      if (win && !win.isDestroyed() && winOrigin === origin) return focus(win)
      close() // the preload's origin is fixed at creation, so another server gets a new window
      create(origin, mode)
    },
    senderOrigin(e) {
      return isMissionSender(e, win, winOrigin) ? winOrigin : null
    },
    closeOrigin(origin) {
      if (winOrigin === origin) close()
    },
    setZoom(factor) {
      if (win && !win.isDestroyed()) win.webContents.setZoomFactor(factor)
    },
    closeAll: close
  }
}
