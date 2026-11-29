import { BrowserWindow, desktopCapturer, ipcMain } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { OwnWindows, PickerSource, RawSource } from './displayMedia'
import { APP_ICON } from './window'

const THUMB = { width: 320, height: 180 }
const WINDOW_SIZE = { width: 720, height: 560 }

/** The screens and windows the capturer sees, with thumbnails as data URLs for the picker page. */
export async function captureSources(): Promise<RawSource[]> {
  const found = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: THUMB })
  return found.map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() }))
}

/** What the shell's own windows are called, so the picker does not offer ZumiBot itself. */
export function ownWindows(): OwnWindows {
  const titles: string[] = []
  const ids: string[] = []
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue
    titles.push(w.getTitle())
    try {
      ids.push(w.getMediaSourceId())
    } catch {
      // a window the capturer cannot name is still caught by its title
    }
  }
  return { titles, ids }
}

/**
 * The shell's own screen picker: a frameless window on a local page (Electron has no built-in one on X11). Modal over the
 * asking window when there is one, else a plain always-on-top window (the island is a click-through strip: no parent for it).
 * One at a time: `open` is only called by the display-media handler, which refuses a second ask while one is up.
 */
export function createScreenPicker() {
  const page = join(__dirname, 'pages/screen-picker.html')
  let win: BrowserWindow | null = null
  let sources: PickerSource[] = []
  let settle: ((id: string | null) => void) | null = null

  // Only the picker's own main frame on its own file answers.
  const trusted = (e: Electron.IpcMainInvokeEvent): boolean =>
    !!win &&
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame.url === pathToFileURL(page).href

  ipcMain.handle('pages:screenSources', (e): PickerSource[] => (trusted(e) ? sources : []))
  ipcMain.handle('pages:screenPick', (e, id: unknown): void => {
    if (!trusted(e) || (id !== null && typeof id !== 'string')) return
    settle?.(id)
    if (win && !win.isDestroyed()) win.close()
  })

  return {
    open(parent: BrowserWindow | null, list: PickerSource[]): Promise<string | null> {
      return new Promise((resolve) => {
        sources = list
        const w = new BrowserWindow({
          ...WINDOW_SIZE,
          show: false, // shown once painted
          frame: false,
          resizable: false,
          title: 'Share your screen',
          icon: APP_ICON,
          parent: parent ?? undefined,
          modal: !!parent,
          alwaysOnTop: !parent,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webviewTag: false,
            preload: join(__dirname, '../preload/index.js')
          }
        })
        win = w
        let done = false
        const mine = (id: string | null): void => {
          if (done) return
          done = true
          resolve(id)
        }
        settle = mine
        w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        w.webContents.on('will-navigate', (e) => e.preventDefault())
        w.webContents.on('will-redirect', (e) => e.preventDefault())
        w.webContents.on('will-attach-webview', (e) => e.preventDefault())
        // Closed any other way (the window manager, the parent going away) is Cancel.
        w.on('closed', () => {
          mine(null) // this window's own answer: a stale close never cancels a newer picker
          if (win === w) {
            win = null
            settle = null
            sources = []
          }
        })
        w.once('ready-to-show', () => w.show())
        void w.loadFile(page).catch(() => w.destroy()) // 'closed' then answers Cancel
      })
    }
  }
}
