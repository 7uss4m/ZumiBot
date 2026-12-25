import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ISLAND_PATH } from '@zumibot/shared/island'

// A stand-in for Electron: the island host's IPC handlers, its one window and the X pointer.
const fake = vi.hoisted(() => {
  type Rect = { x: number; y: number; width: number; height: number }
  class FakeWindow {
    bounds: Rect[] = []
    currentBounds: Rect = { x: 0, y: 0, width: 0, height: 0 }
    resizableCalls: boolean[] = []
    shapes: Rect[][] = []
    ignores: boolean[] = []
    sent: [string, unknown][] = []
    url = ''
    visible = false
    destroyed = false
    events = new Map<string, (...args: unknown[]) => void>()
    readonly webContents = {
      mainFrame: { url: '' },
      on: (event: string, fn: (...args: unknown[]) => void) => this.events.set(event, fn),
      send: (channel: string, payload: unknown) => this.sent.push([channel, payload]),
      getURL: () => this.url,
      isLoading: () => false
    }
    constructor() {
      fake.windows.push(this)
    }
    setAlwaysOnTop(): void {}
    setSkipTaskbar(): void {}
    setVisibleOnAllWorkspaces(): void {}
    focus(): void {}
    on(): void {}
    loadURL(url: string): Promise<void> {
      this.url = url
      this.webContents.mainFrame.url = url
      return Promise.resolve()
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    isVisible(): boolean {
      return this.visible
    }
    showInactive(): void {
      this.visible = true
    }
    hide(): void {
      this.visible = false
    }
    destroy(): void {
      this.destroyed = true
    }
    getBounds(): Rect {
      return { ...this.currentBounds }
    }
    setResizable(v: boolean): void {
      this.resizableCalls.push(v)
    }
    setBounds(r: Rect): void {
      this.bounds.push(r)
      this.currentBounds = { ...r }
    }
    setShape(r: Rect[]): void {
      this.shapes.push(r)
    }
    setIgnoreMouseEvents(ignore: boolean): void {
      this.ignores.push(ignore)
    }
  }
  return {
    FakeWindow,
    windows: [] as FakeWindow[],
    ipc: new Map<string, (...args: unknown[]) => unknown>(),
    screenListeners: new Map<string, Set<() => void>>(),
    cursor: { x: 0, y: 0 }
  }
})

vi.mock('electron', () => ({
  BrowserWindow: fake.FakeWindow,
  ipcMain: {
    on: (channel: string, fn: (...args: unknown[]) => unknown) => fake.ipc.set(channel, fn),
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => fake.ipc.set(channel, fn),
    removeListener: (channel: string) => fake.ipc.delete(channel),
    removeHandler: (channel: string) => fake.ipc.delete(channel)
  },
  screen: {
    on: (event: string, fn: () => void) => {
      if (!fake.screenListeners.has(event)) fake.screenListeners.set(event, new Set())
      fake.screenListeners.get(event)!.add(fn)
    },
    removeListener: (event: string, fn: () => void) => {
      fake.screenListeners.get(event)?.delete(fn)
    },
    getCursorScreenPoint: () => ({ ...fake.cursor })
  }
}))
vi.mock('../src/main/window', () => ({ lockToOrigin: () => {} }))

const { createIslandHost } = await import('../src/main/island')
const { loadIslandPrefs, saveIslandPrefs } = await import('../src/main/islandPrefs')
const { POPUP_WIDTH, islandBounds } = await import('@zumibot/shared/islandLayout')

const origin = 'http://127.0.0.1:4318'
const area = { x: 0, y: 0, width: 1920, height: 1080 }

describe('island drag', () => {
  let dir: string
  let host: ReturnType<typeof createIslandHost>
  beforeEach(() => {
    fake.windows.length = 0
    fake.ipc.clear()
    dir = mkdtempSync(join(tmpdir(), 'island-host-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      agents: { [origin]: ['a', 'b', 'c'] },
      voiceHotkey: null,
      liveListening: false
    })
    host = createIslandHost({
      prefsFile,
      preload: '',
      area: () => area,
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false
    })
  })
  afterEach(() => {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const savedTop = (): number | null => loadIslandPrefs(join(dir, 'island.json')).top
  const layouts = (win: InstanceType<typeof fake.FakeWindow>) =>
    win.sent.filter(([c]) => c === 'island:layout').map(([, l]) => l as ReturnType<typeof islandBounds>['layout'])
  const shown = (open = false) => {
    host.setOrigin(origin)
    const win = fake.windows[0]!
    expect(win.url).toBe(`${origin}${ISLAND_PATH}`)
    const e = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    fake.ipc.get('island:ready')!(e)
    fake.ipc.get('island:shape')!(e, 3, open)
    expect(win.visible).toBe(true)
    return { win, send: (phase: string, screenY: number, top?: number) => fake.ipc.get('island:drag')!(e, phase, screenY, top) }
  }

  it('keeps the window still through a drag: the page slides the strip, the shell only swaps the shape and saves where it ended', () => {
    const { win, send } = shown()
    const column = islandBounds({ area, top: null, icons: 3, open: false })
    expect(win.bounds.at(-1)).toEqual(column.window)
    const moves = win.bounds.length
    fake.cursor.y = 500
    send('start', 500)
    // While the page slides the strip, its whole track takes the pointer and is drawn.
    expect(win.shapes.at(-1)).toEqual([column.layout.track])
    send('end', 600, 650)
    expect(win.bounds.length).toBe(moves)
    const ended = islandBounds({ area, top: 650, icons: 3, open: false }).layout
    expect(win.shapes.at(-1)).toEqual([ended.strip])
    expect(layouts(win).at(-1)).toEqual(ended)
    expect(savedTop()).toBe(650)
  })

  it("with the popup open the popup's column takes the drag too, since it slides along", () => {
    const { win, send } = shown(true)
    fake.cursor.y = 500
    send('start', 500)
    const { layout } = islandBounds({ area, top: null, icons: 3, open: true })
    expect(win.shapes.at(-1)).toEqual([layout.track, { x: 0, y: 0, width: POPUP_WIDTH, height: area.height }])
    send('end', 500, 100)
    const ended = islandBounds({ area, top: 100, icons: 3, open: true }).layout
    expect(win.shapes.at(-1)).toEqual([ended.strip, ended.popup])
  })

  it('an older page sending moves: the strip follows the X pointer in the layout, not the page screenY, and the window stays', () => {
    const { win, send } = shown()
    const start = islandBounds({ area, top: null, icons: 3, open: false }).top
    const moves = win.bounds.length
    fake.cursor.y = 500
    send('start', 500)
    // X11 Chromium's screenY can run a move's delta past the pointer: the shell reads the pointer itself.
    fake.cursor.y = 540
    send('move', 600)
    expect(layouts(win).at(-1)).toEqual(islandBounds({ area, top: start + 40, icons: 3, open: false }).layout)
    send('end', 600)
    expect(win.bounds.length).toBe(moves)
    expect(savedTop()).toBe(start + 40)
  })

  it('a plain click on the strip saves nothing', () => {
    const { win, send } = shown()
    const start = islandBounds({ area, top: null, icons: 3, open: false })
    fake.cursor.y = 500
    send('start', 500)
    send('end', 500)
    expect(savedTop()).toBeNull()
    expect(win.shapes.at(-1)).toEqual([start.layout.strip])
    send('start', 500)
    send('end', 500, start.layout.strip.y) // a slide that came back where it began
    expect(savedTop()).toBeNull()
  })

  it('ignores a final top that is not a finite number and falls back to the pointer', () => {
    const { send } = shown()
    const start = islandBounds({ area, top: null, icons: 3, open: false }).top
    fake.cursor.y = 500
    send('start', 500)
    fake.cursor.y = 520
    send('end', 520, Number.NaN)
    expect(savedTop()).toBe(start + 20)
  })
})

describe('island voice', () => {
  let dir: string
  let host: ReturnType<typeof createIslandHost>
  const setup = (agents: string[]) => {
    fake.windows.length = 0
    fake.ipc.clear()
    dir = mkdtempSync(join(tmpdir(), 'island-voice-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      agents: { [origin]: agents },
      voiceHotkey: null,
      liveListening: false
    })
    host = createIslandHost({
      prefsFile,
      preload: '',
      area: () => area,
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false
    })
    host.setOrigin(origin)
  }
  afterEach(() => {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const frame = (win: InstanceType<typeof fake.FakeWindow>) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
  const voiceSent = (win: InstanceType<typeof fake.FakeWindow>) => win.sent.filter(([c]) => c === 'island:voice').map(([, v]) => v)

  it('a press with no agent picked makes a window, and the page is told once it is ready', () => {
    setup([])
    expect(fake.windows).toHaveLength(0)
    host.voicePress()
    const win = fake.windows[0]!
    expect(win.url).toBe(`${origin}${ISLAND_PATH}`)
    expect(win.visible).toBe(false)
    expect(voiceSent(win)).toEqual([]) // the page is not there yet to hear it
    fake.ipc.get('island:ready')!(frame(win))
    expect(voiceSent(win)).toEqual([true])
    expect(win.visible).toBe(true)
    fake.ipc.get('island:shape')!(frame(win), 0, true)
    expect(win.bounds.at(-1)).toEqual(islandBounds({ area, top: null, icons: 0, open: true }).window)
    const layout = win.sent.filter(([c]) => c === 'island:layout').at(-1)![1] as ReturnType<typeof islandBounds>['layout']
    expect(layout.popup).not.toBeNull()
    expect(layout.strip.height).toBe(0)
    expect(win.shapes.at(-1)).toEqual([layout.popup])
  })

  it('a press on a ready page sends at once, and a second press asks it to stop', () => {
    setup([])
    host.voicePress()
    const win = fake.windows[0]!
    fake.ipc.get('island:ready')!(frame(win))
    host.voicePress()
    expect(voiceSent(win)).toEqual([true, false])
    expect(win.visible).toBe(true) // the page ends it, with voiceEnded
  })

  it('the page ending the talk drops a voice-only window', () => {
    setup([])
    host.voicePress()
    const win = fake.windows[0]!
    fake.ipc.get('island:ready')!(frame(win))
    fake.ipc.get('island:voiceEnded')!(frame(win))
    expect(win.destroyed).toBe(true)
    host.voicePress() // a fresh talk makes a fresh window
    expect(fake.windows).toHaveLength(2)
  })

  it('keeps the strip window when agents are picked, and never takes focus', () => {
    setup(['a', 'b'])
    const win = fake.windows[0]!
    fake.ipc.get('island:ready')!(frame(win))
    fake.ipc.get('island:shape')!(frame(win), 2, false)
    expect(win.visible).toBe(true)
    host.voicePress()
    expect(fake.windows).toHaveLength(1)
    expect(voiceSent(win)).toEqual([true])
    fake.ipc.get('island:voiceEnded')!(frame(win))
    expect(win.destroyed).toBe(false)
    expect(win.visible).toBe(true)
  })

  it('a second press with a page that never came up ends it on the spot', () => {
    setup([])
    host.voicePress()
    const win = fake.windows[0]!
    host.voicePress()
    expect(win.destroyed).toBe(true)
  })

  it('ignores a press with no server, and voiceEnded from anything but the island page', () => {
    setup([])
    host.setOrigin(null)
    host.voicePress()
    expect(fake.windows.filter((w) => !w.destroyed)).toHaveLength(0)
    host.setOrigin(origin)
    host.voicePress()
    const win = fake.windows.at(-1)!
    fake.ipc.get('island:ready')!(frame(win))
    fake.ipc.get('island:voiceEnded')!({ sender: {}, senderFrame: null })
    fake.ipc.get('island:voiceEnded')!({ sender: win.webContents, senderFrame: { url: 'http://evil.test/' } })
    expect(win.destroyed).toBe(false)
  })
})

describe('island wake', () => {
  let dir: string
  let host: ReturnType<typeof createIslandHost>
  let unsupported: ReturnType<typeof vi.fn<() => void>>
  let voiceChanges: boolean[]
  const setup = (agents: string[] = []) => {
    fake.windows.length = 0
    fake.ipc.clear()
    dir = mkdtempSync(join(tmpdir(), 'island-wake-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      agents: { [origin]: agents },
      voiceHotkey: null,
      liveListening: false
    })
    host = createIslandHost({
      prefsFile,
      preload: '',
      area: () => area,
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false
    })
    unsupported = vi.fn<() => void>()
    voiceChanges = []
    host.onWakeUnsupported(unsupported)
    host.onVoiceChange((v) => voiceChanges.push(v))
    host.setOrigin(origin)
  }
  afterEach(() => {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  type Win = InstanceType<typeof fake.FakeWindow>
  const frame = (win: Win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
  const wakeSent = (win: Win) => win.sent.filter(([c]) => c === 'island:wake').map(([, v]) => v)
  const voiceSent = (win: Win) => win.sent.filter(([c]) => c === 'island:voice').map(([, v]) => v)
  const clip = new ArrayBuffer(64)

  it('with no server there is no window and the capture is refused', () => {
    setup()
    host.setOrigin(null)
    host.wakeStart()
    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(fake.windows.filter((w) => !w.destroyed)).toHaveLength(0)
  })

  it('a ready page that subscribed gets start at once, and never the shortcut talk message', () => {
    setup()
    host.wakeStart()
    const win = fake.windows[0]!
    fake.ipc.get('island:wakeListen')!(frame(win))
    fake.ipc.get('island:ready')!(frame(win))
    expect(wakeSent(win)).toEqual([{ phase: 'start' }])
    expect(voiceSent(win)).toEqual([])
    expect(win.visible).toBe(true)
    expect(unsupported).not.toHaveBeenCalled()
    expect(voiceChanges).toEqual([true])
    host.wakeEvent({ phase: 'level', level: 0.4 })
    host.wakeEvent({ phase: 'clip', wav: clip })
    expect(wakeSent(win)).toEqual([{ phase: 'start' }, { phase: 'level', level: 0.4 }, { phase: 'clip', wav: clip }])
    host.wakeEvent({ phase: 'level', level: 0.1 }) // the capture is over
    expect(wakeSent(win)).toHaveLength(3)
  })

  it('a ready page that never subscribed ends the wake: the callback runs and voice is cleared', () => {
    setup()
    host.wakeStart()
    const win = fake.windows[0]!
    fake.ipc.get('island:ready')!(frame(win))
    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(wakeSent(win)).toEqual([])
    expect(voiceChanges).toEqual([true, false])
    expect(win.destroyed).toBe(true) // no agent picked: nothing keeps the window
  })

  it('a page that is already ready without subscribing refuses the wake at once', () => {
    setup(['a'])
    const win = fake.windows[0]!
    fake.ipc.get('island:ready')!(frame(win))
    host.wakeStart()
    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(wakeSent(win)).toEqual([])
    expect(voiceChanges).toEqual([true, false])
    expect(win.destroyed).toBe(false) // the strip window stays
  })

  it('holds a clip that arrives before the page is ready and drops levels', () => {
    setup()
    host.wakeStart()
    const win = fake.windows[0]!
    host.wakeEvent({ phase: 'level', level: 0.5 })
    host.wakeEvent({ phase: 'clip', wav: clip })
    fake.ipc.get('island:wakeListen')!(frame(win))
    expect(wakeSent(win)).toEqual([])
    fake.ipc.get('island:ready')!(frame(win))
    expect(wakeSent(win)).toEqual([{ phase: 'start' }, { phase: 'clip', wav: clip }])
  })

  it('holds noSpeech and cancel the same way', () => {
    setup()
    host.wakeStart()
    const win = fake.windows[0]!
    host.wakeEvent({ phase: 'noSpeech' })
    fake.ipc.get('island:wakeListen')!(frame(win))
    fake.ipc.get('island:ready')!(frame(win))
    expect(wakeSent(win)).toEqual([{ phase: 'start' }, { phase: 'noSpeech' }])
  })

  it('ignores events when no wake runs', () => {
    setup(['a'])
    const win = fake.windows[0]!
    fake.ipc.get('island:wakeListen')!(frame(win))
    fake.ipc.get('island:ready')!(frame(win))
    host.wakeEvent({ phase: 'clip', wav: clip })
    host.wakeEvent({ phase: 'cancel' })
    expect(wakeSent(win)).toEqual([])
  })

  it('the shortcut during a wake asks the page to stop the talk', () => {
    setup()
    host.wakeStart()
    const win = fake.windows[0]!
    fake.ipc.get('island:wakeListen')!(frame(win))
    fake.ipc.get('island:ready')!(frame(win))
    host.wakeEvent({ phase: 'cancel' })
    host.voicePress()
    expect(wakeSent(win)).toEqual([{ phase: 'start' }, { phase: 'cancel' }])
    expect(voiceSent(win)).toEqual([false])
    fake.ipc.get('island:voiceEnded')!(frame(win))
    expect(voiceChanges).toEqual([true, false])
  })

  it('a shortcut press before the page is up drops a held wake', () => {
    setup()
    host.wakeStart()
    host.voicePress()
    expect(voiceChanges).toEqual([true, false])
    expect(fake.windows[0]!.destroyed).toBe(true)
  })

  it('a wake while a voice request runs is refused', () => {
    setup(['a'])
    const win = fake.windows[0]!
    fake.ipc.get('island:ready')!(frame(win))
    host.voicePress()
    host.wakeStart()
    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(voiceSent(win)).toEqual([true])
  })

  it('wakeListen counts only from the island page', () => {
    setup(['a'])
    const win = fake.windows[0]!
    fake.ipc.get('island:wakeListen')!({ sender: {}, senderFrame: null })
    fake.ipc.get('island:wakeListen')!({ sender: win.webContents, senderFrame: { url: 'http://evil.test/' } })
    fake.ipc.get('island:ready')!(frame(win))
    host.wakeStart()
    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(wakeSent(win)).toEqual([])
  })

  it('a reload resets the subscription: the new document has not subscribed yet', () => {
    setup(['a'])
    const win = fake.windows[0]!
    fake.ipc.get('island:wakeListen')!(frame(win))
    win.events.get('did-start-navigation')!({ isMainFrame: true, isSameDocument: false })
    fake.ipc.get('island:ready')!(frame(win))
    host.wakeStart()
    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(wakeSent(win)).toEqual([])
  })

  it('a failed page load abandons the wake: nothing held is delivered when the page loads later', () => {
    setup()
    host.wakeStart()
    const win = fake.windows[0]!
    host.wakeEvent({ phase: 'clip', wav: clip })
    win.events.get('did-fail-load')!({}, -105, 'unreachable', '', true)
    expect(voiceChanges).toEqual([true, false])
    host.setOrigin(origin) // the main window is back: the retry
    const next = fake.windows.at(-1)!
    fake.ipc.get('island:wakeListen')!(frame(next))
    fake.ipc.get('island:ready')!(frame(next))
    expect(wakeSent(next)).toEqual([])
    expect(wakeSent(win)).toEqual([])
  })

  it('a page not ready within 15 s drops the wake, and a later ready delivers nothing', () => {
    vi.useFakeTimers()
    try {
      setup(['a'])
      const win = fake.windows[0]!
      host.wakeStart()
      host.wakeEvent({ phase: 'clip', wav: clip })
      vi.advanceTimersByTime(14_999)
      expect(voiceChanges).toEqual([true])
      vi.advanceTimersByTime(1)
      expect(voiceChanges).toEqual([true, false])
      fake.ipc.get('island:wakeListen')!(frame(win))
      fake.ipc.get('island:ready')!(frame(win))
      expect(wakeSent(win)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('the 15 s timer is cleared when the page becomes ready', () => {
    vi.useFakeTimers()
    try {
      setup()
      host.wakeStart()
      const win = fake.windows[0]!
      fake.ipc.get('island:wakeListen')!(frame(win))
      fake.ipc.get('island:ready')!(frame(win))
      vi.advanceTimersByTime(20_000)
      expect(voiceChanges).toEqual([true]) // still going: ready beat the timer
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispose clears the 15 s timer', () => {
    vi.useFakeTimers()
    try {
      setup()
      host.wakeStart()
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      host.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a reload of a ready page ends the wake', () => {
    setup(['a'])
    const win = fake.windows[0]!
    fake.ipc.get('island:wakeListen')!(frame(win))
    fake.ipc.get('island:ready')!(frame(win))
    host.wakeStart()
    win.events.get('did-start-navigation')!({ isMainFrame: true, isSameDocument: false })
    expect(voiceChanges).toEqual([true, false])
    host.wakeEvent({ phase: 'clip', wav: clip })
    expect(wakeSent(win)).toEqual([{ phase: 'start' }])
  })
})

describe('island on macOS (no setShape)', () => {
  it('ignores the mouse except over the strip, and takes it for a whole drag', () => {
    vi.useFakeTimers()
    fake.windows.length = 0
    fake.ipc.clear()
    const dir = mkdtempSync(join(tmpdir(), 'island-mac-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      agents: { [origin]: ['a', 'b'] },
      voiceHotkey: null,
      liveListening: false
    })
    const host = createIslandHost({
      hitTest: 'cursor',
      prefsFile,
      preload: '',
      area: () => area,
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false
    })
    try {
      fake.cursor = { x: 10, y: 10 }
      host.setOrigin(origin)
      const win = fake.windows[0]!
      const e = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
      fake.ipc.get('island:ready')!(e)
      fake.ipc.get('island:shape')!(e, 2, false)
      expect(win.shapes).toEqual([]) // never called: macOS has no setShape
      expect(win.ignores.at(-1)).toBe(true)
      const { window, layout } = islandBounds({ area, top: null, icons: 2, open: false })
      fake.cursor = { x: window.x + layout.strip.x + 2, y: window.y + layout.strip.y + 2 }
      vi.advanceTimersByTime(60)
      expect(win.ignores.at(-1)).toBe(false)
      fake.cursor = { x: window.x + 2, y: window.y + 2 } // the transparent rest, left of the strip
      vi.advanceTimersByTime(60)
      expect(win.ignores.at(-1)).toBe(true)
      fake.ipc.get('island:drag')!(e, 'start', 0)
      vi.advanceTimersByTime(60)
      expect(win.ignores.at(-1)).toBe(false)
    } finally {
      host.dispose()
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('island screen source kind', () => {
  let dir: string
  let host: ReturnType<typeof createIslandHost>
  const asked: unknown[] = []
  beforeEach(() => {
    fake.windows.length = 0
    fake.ipc.clear()
    asked.length = 0
    dir = mkdtempSync(join(tmpdir(), 'island-screen-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      agents: { [origin]: ['a'] },
      voiceHotkey: null,
      liveListening: false
    })
    host = createIslandHost({
      prefsFile,
      preload: '',
      area: () => area,
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false,
      screenSourceKind: (wc) => {
        asked.push(wc)
        return 'window'
      }
    })
  })
  afterEach(() => {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('answers the island window own page with what the shell granted it, and nobody else', () => {
    host.setOrigin(origin)
    const win = fake.windows[0]!
    const ask = fake.ipc.get('island:screenSourceKind')!
    expect(ask({ sender: win.webContents, senderFrame: win.webContents.mainFrame })).toBe('window')
    expect(asked).toEqual([win.webContents])
    // A subframe, another window and a page on another origin get the neutral answer and no lookup.
    expect(ask({ sender: win.webContents, senderFrame: { url: win.webContents.mainFrame.url } })).toBe('unknown')
    expect(ask({ sender: {}, senderFrame: win.webContents.mainFrame })).toBe('unknown')
    win.webContents.mainFrame.url = 'https://evil.test/'
    expect(ask({ sender: win.webContents, senderFrame: win.webContents.mainFrame })).toBe('unknown')
    expect(asked).toHaveLength(1)
  })
})

describe('island top-dock display hotplug', () => {
  it('unlocks resizable on monitor size change and snaps back if the WM shifts the window off the top edge', () => {
    vi.useFakeTimers()
    fake.windows.length = 0
    fake.ipc.clear()
    let currentArea = { x: 0, y: 0, width: 1920, height: 1032 }
    const dir = mkdtempSync(join(tmpdir(), 'island-hotplug-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      dock: 'top',
      agents: { [origin]: ['a'] },
      voiceHotkey: null,
      liveListening: false
    })
    const host = createIslandHost({
      prefsFile,
      preload: '',
      area: () => currentArea,
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false
    })
    try {
      host.setOrigin(origin)
      const win = fake.windows[0]!
      const e = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
      fake.ipc.get('island:ready')!(e)
      fake.ipc.get('island:shape')!(e, 1, false)
      expect(win.currentBounds).toEqual({ x: 0, y: 0, width: 1920, height: 590 })

      // Connect external 3440x1440 monitor and simulate WM temporarily shifting window down from y=0
      win.resizableCalls.length = 0
      currentArea = { x: 0, y: 0, width: 3440, height: 1392 }
      for (const fn of fake.screenListeners.get('display-added') ?? []) fn()
      expect(win.resizableCalls).toEqual([true, false])
      expect(win.currentBounds).toEqual({ x: 0, y: 0, width: 3440, height: 590 })

      // Simulate KWin shifting the window down by 240px right after hotplug; settle timer snaps it back to y=0
      win.currentBounds = { x: 0, y: 240, width: 3440, height: 590 }
      vi.advanceTimersByTime(300)
      expect(win.currentBounds).toEqual({ x: 0, y: 0, width: 3440, height: 590 })
    } finally {
      host.dispose()
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('island hidden over a maximized app (top dock)', () => {
  const setup = (left?: number) => {
    fake.windows.length = 0
    fake.ipc.clear()
    const dir = mkdtempSync(join(tmpdir(), 'island-cover-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, {
      v: 1,
      startAtLogin: false,
      top: null,
      ...(left === undefined ? {} : { left }),
      dock: 'top',
      agents: { [origin]: ['a', 'b'] },
      voiceHotkey: null,
      liveListening: false
    })
    const host = createIslandHost({
      prefsFile,
      preload: '',
      area: () => ({ x: 0, y: 0, width: 1920, height: 1032 }),
      openMain: () => {},
      openAttachment: async () => false,
      quitting: () => false
    })
    host.setOrigin(origin)
    const win = fake.windows[0]!
    const e = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    fake.ipc.get('island:ready')!(e)
    fake.ipc.get('island:shape')!(e, 2, false)
    const layouts = () => win.sent.filter(([c]) => c === 'island:layout').map(([, l]) => l as { covered?: boolean; strip: { x: number; width: number } })
    return { host, win, e, prefsFile, layouts, done: () => (host.dispose(), rmSync(dir, { recursive: true, force: true })) }
  }

  it('tells the page it is covered, and takes clicks only on the bar once the page hides to it', () => {
    const t = setup()
    try {
      t.host.setCovered(true)
      expect(t.layouts().at(-1)!.covered).toBe(true)
      const strip = t.layouts().at(-1)!.strip
      fake.ipc.get('island:shape')!(t.e, 2, false, 'bar')
      const shape = t.win.shapes.at(-1)!
      expect(shape).toHaveLength(1)
      expect(shape[0]!.height).toBe(10)
      expect(shape[0]!.y).toBe(0)
      expect(shape[0]!.x + shape[0]!.width / 2).toBeCloseTo(strip.x + strip.width / 2, 0)
      fake.ipc.get('island:shape')!(t.e, 2, false, 'peek')
      expect(t.win.shapes.at(-1)![0]!.height).toBe(24)
      // The pointer came to the bar: the page asks for the whole strip again.
      fake.ipc.get('island:shape')!(t.e, 2, false, null)
      expect(t.win.shapes.at(-1)![0]!.height).toBe(58)
    } finally {
      t.done()
    }
  })

  it('an open popup and an uncovered island ignore the bar', () => {
    const t = setup()
    try {
      t.host.setCovered(true)
      fake.ipc.get('island:shape')!(t.e, 2, true, 'bar')
      expect(t.win.shapes.at(-1)).toHaveLength(2) // strip and popup
      fake.ipc.get('island:shape')!(t.e, 2, false, 'bar')
      t.host.setCovered(false)
      expect(t.layouts().at(-1)!.covered).toBeUndefined()
      expect(t.win.shapes.at(-1)![0]!.height).toBe(58)
    } finally {
      t.done()
    }
  })

  it('a drag that ends on the centre saves the strip as centred (no left)', () => {
    const t = setup(1465)
    try {
      const strip = t.layouts().at(-1)!.strip
      expect(strip.x).toBe(1465)
      const centre = Math.round((1920 - strip.width) / 2)
      fake.cursor.x = 1465
      fake.ipc.get('island:drag')!(t.e, 'start', 0)
      fake.ipc.get('island:drag')!(t.e, 'end', 0, centre + 10) // snaps
      expect(loadIslandPrefs(t.prefsFile).left).toBeUndefined()
      expect(t.layouts().at(-1)!.strip.x).toBe(centre)
    } finally {
      t.done()
    }
  })
})

describe('island as a Dynamic Island pill (top dock)', () => {
  it('takes clicks only on the pill the page sized, floating below the edge; junk sizes fall back to the strip', () => {
    fake.windows.length = 0
    fake.ipc.clear()
    const dir = mkdtempSync(join(tmpdir(), 'island-pill-'))
    const prefsFile = join(dir, 'island.json')
    saveIslandPrefs(prefsFile, { v: 1, startAtLogin: false, top: null, dock: 'top', agents: { [origin]: ['a', 'b'] }, voiceHotkey: null, liveListening: false })
    const host = createIslandHost({ prefsFile, preload: '', area: () => ({ x: 0, y: 0, width: 1920, height: 1032 }), openMain: () => {}, openAttachment: async () => false, quitting: () => false })
    try {
      host.setOrigin(origin)
      const win = fake.windows[0]!
      const e = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
      fake.ipc.get('island:ready')!(e)
      fake.ipc.get('island:shape')!(e, 3, false, { width: 90, height: 30 })
      expect(win.shapes.at(-1)).toEqual([{ x: 915, y: 10, width: 90, height: 30 }])
      fake.ipc.get('island:shape')!(e, 3, true, { width: 380, height: 52 })
      expect(win.shapes.at(-1)).toHaveLength(2)
      expect(win.shapes.at(-1)![0]).toEqual({ x: 770, y: 10, width: 380, height: 52 })
      fake.ipc.get('island:shape')!(e, 3, false, { width: 'big' })
      expect(win.shapes.at(-1)![0]!.y).toBe(0) // the plain strip
    } finally {
      host.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
