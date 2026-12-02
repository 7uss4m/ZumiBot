import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A stand-in for Electron: the host's one IPC channel and its windows.
const fake = vi.hoisted(() => {
  class FakeWindow {
    url = ''
    title = ''
    visible = false
    minimized = false
    closed = false
    focused = 0
    handlers = new Map<string, (...a: unknown[]) => void>()
    readonly mainFrame = { url: '' }
    readonly zooms: number[] = []
    readonly webContents = {
      mainFrame: this.mainFrame,
      on: (ev: string, fn: () => void) => void this.contentsHandlers.set(ev, fn),
      setZoomFactor: (f: number) => void this.zooms.push(f)
    }
    contentsHandlers = new Map<string, () => void>()
    constructor(public opts: Record<string, unknown>) {
      this.title = String(opts['title'])
      fake.windows.push(this)
    }
    on(ev: string, fn: (...a: unknown[]) => void): void {
      this.handlers.set(ev, fn)
    }
    once(ev: string, fn: (...a: unknown[]) => void): void {
      this.handlers.set(ev, fn)
    }
    loadURL(url: string): Promise<void> {
      this.url = url
      this.mainFrame.url = url
      return Promise.resolve()
    }
    getBounds() {
      return { x: 1, y: 2, width: 3, height: 4 }
    }
    isDestroyed(): boolean {
      return this.closed
    }
    isMaximized = () => false
    isFullScreen = () => false
    isMinimized(): boolean {
      return this.minimized
    }
    restore(): void {
      this.minimized = false
    }
    show(): void {
      this.visible = true
    }
    focus(): void {
      this.focused++
    }
    close(): void {
      this.handlers.get('close')?.()
      this.closed = true
      this.handlers.get('closed')?.()
    }
  }
  return {
    FakeWindow,
    windows: [] as FakeWindow[],
    screenReal: true,
    pending: [] as (() => void)[]
  }
})

vi.mock('electron', () => ({
  BrowserWindow: fake.FakeWindow,
  nativeTheme: { shouldUseDarkColors: false }
}))
vi.mock('../src/main/window', () => ({
  APP_ICON: 'icon.png',
  lockToOrigin: () => {},
  windowBackground: () => '#fff',
  workAreas: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
  // With no real screen the show waits, as in the shell.
  whenRealScreen: (_w: unknown, run: () => void) => (fake.screenReal ? run() : fake.pending.push(run))
}))

const { createMissionHost, isMissionSender, missionUrl, parseChatId } = await import('../src/main/mission')
const { loadWindowState } = await import('../src/main/windowState')

const origin = 'http://127.0.0.1:4318'

describe('parseChatId', () => {
  it('accepts a uuid', () => {
    expect(parseChatId('3f2c9a52-71f0-4f0e-9d0b-7c1f5f4f8a10')).toBe('3f2c9a52-71f0-4f0e-9d0b-7c1f5f4f8a10')
  })
  it('rejects a non-string, an empty, a too long and a path-like id', () => {
    for (const v of [5, null, undefined, {}, ['a'], '', 'a'.repeat(201), 'a/b', '../x', 'a\\b', 'a\nb']) expect(parseChatId(v)).toBeNull()
    expect(parseChatId('a'.repeat(200))).not.toBeNull()
  })
})

describe('missionUrl', () => {
  it('is the origin plus the pop-out path', () => {
    expect(missionUrl(origin)).toBe(`${origin}/mission/popout`)
  })
})

describe('isMissionSender', () => {
  const win = new fake.FakeWindow({ title: 't' })
  win.mainFrame.url = `${origin}/mission/popout`
  const ok = { sender: win.webContents, senderFrame: win.mainFrame }
  it('takes the window own top frame on its origin', () => {
    expect(isMissionSender(ok, win as never, origin)).toBe(true)
  })
  it('rejects another webContents (the main window), a subframe, another origin, a gone window and no origin', () => {
    expect(isMissionSender({ ...ok, sender: {} }, win as never, origin)).toBe(false)
    expect(isMissionSender({ ...ok, senderFrame: { url: win.mainFrame.url } }, win as never, origin)).toBe(false)
    expect(isMissionSender(ok, win as never, 'http://evil.example')).toBe(false)
    expect(isMissionSender({ ...ok, senderFrame: null }, win as never, origin)).toBe(false)
    expect(isMissionSender(ok, win as never, null)).toBe(false)
    expect(isMissionSender(ok, null, origin)).toBe(false)
  })
})

describe('mission host', () => {
  let dir: string
  let boundsFile: string
  let factor = 1
  let host: ReturnType<typeof createMissionHost>
  beforeEach(() => {
    fake.windows.length = 0
    fake.pending.length = 0
    fake.screenReal = true
    factor = 1
    dir = mkdtempSync(join(tmpdir(), 'mission-host-'))
    boundsFile = join(dir, 'mission-window.json')
    host = createMissionHost({ preload: 'preload.js', boundsFile, zoom: () => factor })
  })
  afterEach(() => {
    host.closeAll()
    rmSync(dir, { recursive: true, force: true })
  })

  const fromWindow = (w: InstanceType<typeof fake.FakeWindow>) => ({ sender: w.webContents, senderFrame: w.mainFrame })

  it('opens one framed window on the pop-out page, titled and not hidden to the tray', () => {
    host.open(origin, 'local')
    expect(fake.windows).toHaveLength(1)
    const w = fake.windows[0]!
    expect(w.url).toBe(`${origin}/mission/popout`)
    expect(w.opts['title']).toBe('ZumiBot Mission Control')
    expect(w.opts['frame']).toBeUndefined() // a normal framed window
    const args = (w.opts['webPreferences'] as { additionalArguments: string[] }).additionalArguments
    expect(args).toEqual([`--zumibot-origin=${origin}`, '--zumibot-mode=local'])
    w.handlers.get('ready-to-show')!()
    expect(w.visible).toBe(true)
  })

  it('shows only once a real screen is there', () => {
    fake.screenReal = false
    host.open(origin, 'local')
    const w = fake.windows[0]!
    w.handlers.get('ready-to-show')!()
    expect(w.visible).toBe(false)
    fake.pending.forEach((run) => run())
    expect(w.visible).toBe(true)
  })

  it('a second open for the same server focuses the window, restoring a minimized one', () => {
    host.open(origin, 'local')
    const w = fake.windows[0]!
    w.minimized = true
    host.open(origin, 'local')
    expect(fake.windows).toHaveLength(1)
    expect(w.minimized).toBe(false)
    expect(w.focused).toBe(1)
  })

  it('makes a new window for another server, closing the first', () => {
    host.open(origin, 'local')
    host.open('https://zumi.example.com', 'vps')
    expect(fake.windows).toHaveLength(2)
    expect(fake.windows[0]!.closed).toBe(true)
    expect(fake.windows[1]!.url).toBe('https://zumi.example.com/mission/popout')
    expect((fake.windows[1]!.opts['webPreferences'] as { additionalArguments: string[] }).additionalArguments).toContain(
      '--zumibot-mode=vps'
    )
  })

  it('closeOrigin closes only the window of that server', () => {
    host.open(origin, 'local')
    const w = fake.windows[0]!
    host.closeOrigin('https://zumi.example.com')
    expect(w.closed).toBe(false)
    host.closeOrigin(origin)
    expect(w.closed).toBe(true)
  })

  it('closing saves its bounds, restored by the next window', () => {
    writeFileSync(boundsFile, JSON.stringify({ bounds: { x: 10, y: 20, width: 900, height: 600 }, maximized: false }))
    host.open(origin, 'local')
    const w = fake.windows[0]!
    expect(w.opts).toMatchObject({ x: 10, y: 20, width: 900, height: 600 })
    host.closeOrigin(origin)
    expect(w.closed).toBe(true)
    expect(loadWindowState(boundsFile)?.bounds).toEqual({ x: 1, y: 2, width: 3, height: 4 })
    host.open(origin, 'local')
    expect(fake.windows).toHaveLength(2)
  })

  it('follows the shell zoom once its page loads and when the factor changes', () => {
    factor = 1.25
    host.open(origin, 'local')
    const w = fake.windows[0]!
    w.contentsHandlers.get('did-finish-load')!()
    host.setZoom(1.5)
    expect(w.zooms).toEqual([1.25, 1.5])
  })

  it('names its server only for its own main frame', () => {
    host.open(origin, 'local')
    const w = fake.windows[0]!
    expect(host.senderOrigin(fromWindow(w))).toBe(origin)
    const other = new fake.FakeWindow({ title: 'main' })
    other.mainFrame.url = `${origin}/`
    expect(host.senderOrigin(fromWindow(other))).toBeNull() // the main window's view
    expect(host.senderOrigin({ sender: w.webContents, senderFrame: { url: w.mainFrame.url } })).toBeNull() // a subframe
  })

  it('names no server once the window is closed', () => {
    host.open(origin, 'local')
    const w = fake.windows[0]!
    host.closeAll()
    expect(host.senderOrigin(fromWindow(w))).toBeNull()
  })
})
