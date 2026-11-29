import { WebContentsView } from 'electron'
import { isServerError, isSameOrigin } from './navigation'
import { fleetShortcut, type FleetShortcut } from './switchTrigger'
import { lockToOrigin } from './window'
import { zoomKey, type ZoomKey } from './zoom'

export interface ServerViewHandle {
  id: string
  origin: string
  view: WebContentsView
  contents: Electron.WebContents
  dispose(): void
}

interface KeyHooks {
  /** More than one server: Ctrl/Cmd+digit picks one. With one, the keys stay the page's. */
  many(): boolean
  /** Null: zoom keys are left to the page (the rail). */
  onZoomKey: ((k: ZoomKey) => void) | null
  onShortcut(s: FleetShortcut): void
}

/** Zoom, Ctrl+Shift+S and Ctrl+digit, caught before the page sees them, so a non-ZumiBot site cannot swallow the way out. */
export function catchShellKeys(contents: Electron.WebContents, o: KeyHooks, onKeyDown?: () => void): void {
  contents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown') onKeyDown?.()
    const mac = process.platform === 'darwin'
    const z = o.onZoomKey ? zoomKey(input, mac) : null
    if (z) {
      e.preventDefault()
      o.onZoomKey?.(z)
      return
    }
    const s = fleetShortcut(input, mac, o.many())
    if (!s) return
    e.preventDefault()
    o.onShortcut(s)
  })
}

/** One server's page: its own webContents, bound to its origin for the life of the view (the preload's origin is fixed here). */
export function createServerView(o: {
  id: string
  origin: string
  mode: 'local' | 'vps'
  preload: string
  window: () => Electron.BaseWindow | null
  zoom(): number
  onZoomKey(k: ZoomKey): void
  many(): boolean
  onShortcut(s: FleetShortcut): void
  /** Real mouse or key input, for the fleet answer gate (page script cannot raise these). */
  onInput(): void
  onFailLoad(info: { url: string; description: string; code: number }): void
  /** The main frame went to a new document: nothing the old page held (unsaved edits) is still there. */
  onNavigated(url: string, serverError: boolean): void
  /** A main-frame navigation began (a reload too): the page that was there is leaving. */
  onNavigationStart?(url: string): void
  /** Loading stopped. After a navigation that never committed (blocked, a 204, a download) did-navigate never comes. */
  onLoadingStopped?(): void
  onGone?(reason: string): void
}): ServerViewHandle {
  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      preload: o.preload,
      // A hidden server must keep its socket and timers going: its badges, notifications and waiting items.
      backgroundThrottling: false,
      additionalArguments: [`--zumibot-origin=${o.origin}`, `--zumibot-mode=${o.mode}`]
    }
  })
  const c = view.webContents
  lockToOrigin(c, o.origin, o.window, (url) =>
    o.onFailLoad({ url, description: `The server redirected to another site (${new URL(url).origin}), which is blocked.`, code: -1 })
  )
  catchShellKeys(c, { many: o.many, onZoomKey: o.onZoomKey, onShortcut: o.onShortcut }, o.onInput)
  c.on('input-event', (_e, input) => {
    if (input.type === 'mouseDown') o.onInput()
  })
  // Chromium keeps zoom per origin, so each new document (the error page, then the server) gets the saved factor again.
  c.on('did-finish-load', () => c.setZoomFactor(o.zoom()))
  c.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) o.onFailLoad({ url, description, code }) // -3: aborted by a newer navigation
  })
  c.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) o.onNavigationStart?.(details.url)
  })
  // A cancelled navigation ends here with no did-navigate and no did-fail-load; a committed one has had its did-navigate.
  c.on('did-stop-loading', () => {
    if (!disposed) o.onLoadingStopped?.()
  })
  // did-navigate is main frame only.
  c.on('did-navigate', (_e, url, httpResponseCode) => {
    const serverError = isServerError(httpResponseCode, o.mode) && isSameOrigin(url, o.origin)
    o.onNavigated(url, serverError)
    if (serverError) o.onFailLoad({ url, description: `The server answered HTTP ${httpResponseCode}.`, code: httpResponseCode })
  })
  let disposed = false
  c.on('render-process-gone', (_e, details) => {
    if (!disposed) o.onGone?.(details.reason)
  })
  return {
    id: o.id,
    origin: o.origin,
    view,
    contents: c,
    dispose() {
      if (disposed) return
      disposed = true
      const w = o.window()
      if (w && !w.isDestroyed()) w.contentView.removeChildView(view)
      if (!c.isDestroyed()) c.close()
    }
  }
}
