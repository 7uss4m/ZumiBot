import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  class FakeWindow {
    static all: FakeWindow[] = []
    positions: [number, number][] = []
    destroyed = false
    shown = false
    url = ''
    handlers = new Map<string, (...args: unknown[]) => void>()
    webContents = {
      on: (event: string, fn: (...args: unknown[]) => void) => this.handlers.set(event, fn),
      setWindowOpenHandler: () => {}
    }
    constructor(readonly options: Record<string, unknown>) {
      FakeWindow.all.push(this)
    }
    ignoresMouse = false
    setIgnoreMouseEvents(on: boolean) {
      this.ignoresMouse = on
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setPosition(x: number, y: number) {
      this.positions.push([x, y])
    }
    loadURL(url: string) {
      this.url = url
      return Promise.resolve()
    }
    once(_e: string, fn: () => void) {
      fn()
    }
    showInactive() {
      this.shown = true
    }
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
    }
  }
  return { FakeWindow }
})
vi.mock('electron', () => ({ BrowserWindow: fake.FakeWindow, screen: { screenToDipPoint: (p: { x: number; y: number }) => p } }))

import { arrowHtml, createAgentCursors, tagHtml } from '../src/main/agentCursor'

const cursor = { agent: 'Personal Assistant', color: '#e5484d', chatId: 'chat1', x: 100, y: 200, action: 'click' as const }

beforeEach(() => {
  fake.FakeWindow.all = []
  vi.useFakeTimers()
})

describe('agent name tags', () => {
  it('draws one colored arrow and name tooltip per agent at its point, and hides them', () => {
    const tags = createAgentCursors({ onStop: () => {} })
    tags.show('v1', cursor)
    tags.show('v1', { ...cursor, x: 300 })
    expect(fake.FakeWindow.all).toHaveLength(2)
    const [arrow, tag] = fake.FakeWindow.all
    for (const win of [arrow, tag]) {
      expect(win.options).toMatchObject({
        focusable: false,
        frame: false,
        transparent: true,
        skipTaskbar: true,
        title: 'ZumiBot agent cursor'
      })
      expect((win.options.webPreferences as Record<string, unknown>).javascript).toBe(false)
      expect(win.shown).toBe(true)
    }
    // The arrow lets clicks through to the window under the agent's point; the tooltip (with Stop) does not.
    expect(arrow.ignoresMouse).toBe(true)
    expect(arrow.positions[0]).toEqual([86, 186])
    expect(tag.positions[0]).toEqual([120, 224])
    vi.advanceTimersByTime(300)
    expect(tag.ignoresMouse).toBe(false)
    expect(arrow.positions.at(-1)).toEqual([286, 186])
    expect(tag.positions.at(-1)).toEqual([320, 224])
    tags.show('v1', { ...cursor, action: 'hide' })
    vi.advanceTimersByTime(2000)
    expect(arrow.destroyed && tag.destroyed).toBe(true)
  })
  it('lets clicks through the tooltip while it glides, so it never takes the agent’s own click', () => {
    const tags = createAgentCursors({ onStop: () => {} })
    tags.show('v1', cursor)
    const tag = fake.FakeWindow.all[1]
    expect(tag.ignoresMouse).toBe(false)
    tags.show('v1', { ...cursor, x: 900, y: 700 })
    expect(tag.ignoresMouse).toBe(true)
    vi.advanceTimersByTime(180)
    expect(tag.ignoresMouse).toBe(true)
    vi.advanceTimersByTime(60)
    expect(tag.ignoresMouse).toBe(false)
  })

  it('ends with a check that stops the circling, then closes; a new action brings the arrow back', () => {
    const tags = createAgentCursors({ onStop: () => {} })
    tags.show('v1', { ...cursor, action: 'move' })
    const [arrow, tag] = fake.FakeWindow.all
    tags.show('v1', { ...cursor, action: 'hide' })
    vi.advanceTimersByTime(450)
    const done = decodeURIComponent(arrow.url)
    expect(done).toContain('<circle')
    expect(done).not.toContain('orbit')
    expect(arrow.destroyed || tag.destroyed).toBe(false)
    // The agent acts again before the check has faded: the circling arrow is back and nothing closes.
    tags.show('v1', { ...cursor, action: 'move' })
    expect(decodeURIComponent(arrow.url)).toContain('orbit')
    vi.advanceTimersByTime(3000)
    expect(arrow.destroyed || tag.destroyed).toBe(false)
    tags.show('v1', { ...cursor, action: 'hide' })
    vi.advanceTimersByTime(2000)
    expect(arrow.destroyed && tag.destroyed).toBe(true)
  })
  it('bursts sparks once the cursor arrives at a click', () => {
    const tags = createAgentCursors({ onStop: () => {} })
    tags.show('v1', cursor)
    const arrow = fake.FakeWindow.all[0]
    const first = arrow.url
    expect(decodeURIComponent(first)).not.toContain('<line')
    vi.advanceTimersByTime(250)
    expect(decodeURIComponent(arrow.url)).toContain('<line')
    // A move cancels a spark still waiting.
    const loaded = arrow.url
    tags.show('v1', { ...cursor, x: 150 })
    tags.show('v1', { ...cursor, x: 160, action: 'move' })
    vi.advanceTimersByTime(250)
    expect(arrow.url).toBe(loaded)
  })
  it('Stop stops the chat that moved the pointer last, and nothing navigates', () => {
    const stops: string[][] = []
    const tags = createAgentCursors({ onStop: (view, chat) => void stops.push([view, chat]) })
    tags.show('v1', cursor)
    tags.show('v1', { ...cursor, chatId: 'chat2' })
    const prevent = vi.fn()
    const tag = fake.FakeWindow.all[1]
    tag.handlers.get('will-navigate')!({ preventDefault: prevent }, 'zumibot-stop:')
    tag.handlers.get('will-navigate')!({ preventDefault: prevent }, 'https://example.com')
    expect(prevent).toHaveBeenCalledTimes(2)
    expect(stops).toEqual([['v1', 'chat2']])
  })
  it('closes a view’s tags with it', () => {
    const tags = createAgentCursors({ onStop: () => {} })
    tags.show('v1', cursor)
    tags.show('v2', cursor)
    tags.closeView('v1')
    expect(fake.FakeWindow.all.map((w) => w.destroyed)).toEqual([true, true, false, false])
  })
  it('escapes the agent name and keeps the page script-free', () => {
    const html = tagHtml('<img src=x onerror=alert(1)>', null)
    expect(html).not.toContain('<img')
    expect(html).toContain("default-src 'none'")
    expect(html).not.toContain('<script')
    expect(arrowHtml('#e5484d')).toContain('fill="#e5484d"')
    expect(arrowHtml(null)).not.toContain('<script')
    // It circles while shown; sparks only on a click.
    expect(arrowHtml('#e5484d')).toContain('animation:orbit')
    expect(arrowHtml('#e5484d')).not.toContain('<line')
    expect(arrowHtml('#e5484d', true)).toContain('<line')
  })
})
