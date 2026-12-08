// The live-listening pieces in the main process: a hidden page that holds the mic, a utility process that runs the wake
// engine, and the port between them. What the listener does with an event (island, Settings) is the caller's business.
import { BrowserWindow, ipcMain, MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron'
import { pathToFileURL } from 'node:url'

export type WakeListenerEvent =
  | { type: 'wake' }
  | { type: 'level'; level: number }
  | { type: 'clip'; wav: ArrayBuffer }
  | { type: 'noSpeech' }
  | { type: 'mic'; state: 'ok' | 'denied' | 'lost' | 'failed' }
  | { type: 'exit'; crashed: boolean }

export interface WakeListener {
  /** Listen for the keyword again, after a clip or no-speech. */
  resume(): void
  /** Drops a running capture without a clip. */
  cancel(): void
  /** Destroys the page (the OS mic indicator goes off) and the process. No event follows. */
  stop(): void
}

export interface WakeListenerDeps {
  pagePath: string
  preload: string
  processPath: string
  sherpaDir: string
  modelDir: string
  wakePhrase?: string
  wakeThreshold?: number
  debug: boolean
  on(e: WakeListenerEvent): void
}

const MIC_STATES = ['ok', 'denied', 'lost', 'failed']

// A message off the process is untyped data: only the shapes the process sends pass.
function parseProcessMessage(raw: unknown): WakeListenerEvent | null {
  const m = raw as { type?: unknown; level?: unknown; wav?: unknown } | null
  if (!m || typeof m !== 'object') return null
  if (m.type === 'wake' || m.type === 'noSpeech') return { type: m.type }
  if (m.type === 'level') return typeof m.level === 'number' && Number.isFinite(m.level) ? { type: 'level', level: m.level } : null
  if (m.type === 'clip') {
    if (m.wav instanceof ArrayBuffer) return { type: 'clip', wav: m.wav }
    if (ArrayBuffer.isView(m.wav))
      return { type: 'clip', wav: new Uint8Array(m.wav.buffer, m.wav.byteOffset, m.wav.byteLength).slice().buffer }
  }
  return null
}

export function startWakeListener(d: WakeListenerDeps): WakeListener {
  let stopped = false
  const pageUrl = pathToFileURL(d.pagePath).href
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 200,
    height: 100,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      // The page must keep its audio running while hidden.
      backgroundThrottling: false,
      preload: d.preload,
      additionalArguments: ['--zumibot-wake-page=1']
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-redirect', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())

  const argv = [
    d.sherpaDir,
    d.modelDir,
    ...(d.wakePhrase ? [d.wakePhrase] : []),
    ...(d.wakePhrase && d.wakeThreshold !== undefined ? [String(d.wakeThreshold)] : [])
  ]
  const child: UtilityProcess = utilityProcess.fork(d.processPath, argv, {
    serviceName: 'zumibot-wake',
    env: d.debug ? { ZUMIBOT_WAKE_DEBUG: '1' } : {}
  })

  const onStatus = (e: Electron.IpcMainEvent, s: unknown): void => {
    // Only the wake page's own main frame, never another window or a frame that navigated away.
    if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || e.senderFrame.url !== pageUrl) return
    if (typeof s === 'string' && MIC_STATES.includes(s)) d.on({ type: 'mic', state: s as 'ok' | 'denied' | 'lost' | 'failed' })
  }
  ipcMain.on('wake:status', onStatus)

  const teardown = (): void => {
    stopped = true
    ipcMain.removeListener('wake:status', onStatus)
    if (!win.isDestroyed()) win.destroy()
    child.kill()
  }
  // A process that ends by itself (a crash, a model that would not load) takes the page with it.
  child.on('exit', (code) => {
    if (stopped) return
    teardown()
    d.on({ type: 'exit', crashed: code !== 0 })
  })
  child.on('message', (raw) => {
    const ev = parseProcessMessage(raw)
    if (ev && !stopped) d.on(ev)
  })
  win.webContents.on('render-process-gone', () => {
    if (stopped) return
    teardown()
    d.on({ type: 'exit', crashed: true })
  })

  // One end of the channel to each side: the audio goes page to process without passing through main.
  const { port1, port2 } = new MessageChannelMain()
  child.postMessage({ type: 'port' }, [port1])
  win.webContents.once('did-finish-load', () => {
    if (!stopped && !win.isDestroyed()) win.webContents.postMessage('wake:port', null, [port2])
  })
  void win.loadFile(d.pagePath).catch(() => {
    if (stopped) return
    teardown()
    d.on({ type: 'exit', crashed: true })
  })

  return {
    resume: () => {
      if (!stopped) child.postMessage({ type: 'resume' })
    },
    cancel: () => {
      if (!stopped) child.postMessage({ type: 'cancel' })
    },
    stop: () => {
      if (!stopped) teardown()
    }
  }
}
