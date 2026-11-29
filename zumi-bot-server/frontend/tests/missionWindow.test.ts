import { describe, expect, it, vi } from 'vitest'
import type { DesktopBridge } from '@zumibot/shared/desktop'
import { canPopOutMission, openChatFromMessage, openFromPopout, popOutMission } from '../src/net/missionWindow'

const bridge = (extra: Partial<DesktopBridge> = {}): DesktopBridge => ({ mode: 'local', ...extra }) as unknown as DesktopBridge

describe('popOutMission', () => {
  it('asks a shell that has openMission', () => {
    const openMission = vi.fn()
    const open = vi.fn()
    popOutMission(bridge({ openMission }), open as never)
    expect(openMission).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('does nothing in a shell without openMission, which denies window.open', () => {
    const open = vi.fn()
    popOutMission(bridge(), open as never)
    expect(open).not.toHaveBeenCalled()
  })

  it('hides Pop out only in a shell without openMission', () => {
    expect(canPopOutMission(bridge())).toBe(false)
    expect(canPopOutMission(bridge({ openMission: vi.fn() }))).toBe(true)
    expect(canPopOutMission(null)).toBe(true)
  })

  it('opens the pop-out page in a browser popup', () => {
    const open = vi.fn()
    popOutMission(null, open as never)
    expect(open).toHaveBeenCalledWith('/mission/popout', 'zumibot-mission', 'popup')
  })
})

describe('openFromPopout', () => {
  const env = (o: Partial<Parameters<typeof openFromPopout>[1]> = {}) => ({
    desktop: null,
    opener: null,
    origin: 'https://bot.example',
    toast: vi.fn(),
    openHere: vi.fn(),
    ...o
  })
  const opener = (closed = false) => ({ closed, location: { origin: 'https://bot.example' }, postMessage: vi.fn(), focus: vi.fn() })

  it('hands the chat to the shell, which opens it in the main window', () => {
    const missionOpenChat = vi.fn()
    const e = env({ desktop: bridge({ missionOpenChat }), opener: opener() as never })
    openFromPopout('c1', e)
    expect(missionOpenChat).toHaveBeenCalledWith('c1')
    expect(e.openHere).not.toHaveBeenCalled()
    expect(e.toast).not.toHaveBeenCalled()
  })

  it('tells a live same-origin opener, asks it to focus, and toasts', () => {
    const op = opener()
    const e = env({ opener: op as never })
    openFromPopout('c1', e)
    expect(op.postMessage).toHaveBeenCalledWith({ kind: 'zumibot:openChat', chatId: 'c1' }, 'https://bot.example')
    expect(op.focus).toHaveBeenCalled()
    expect(e.toast).toHaveBeenCalledWith('Opened in your ZumiBot tab')
    expect(e.openHere).not.toHaveBeenCalled()
  })

  it('opens it here when the opener is gone, closed or on another origin', () => {
    const closed = env({ opener: opener(true) as never })
    openFromPopout('c1', closed)
    expect(closed.openHere).toHaveBeenCalledWith('c1')
    const none = env()
    openFromPopout('c2', none)
    expect(none.openHere).toHaveBeenCalledWith('c2')
    // Reading a cross-origin window's location throws.
    const foreign = { closed: false, postMessage: vi.fn(), focus: vi.fn() }
    Object.defineProperty(foreign, 'location', {
      get() {
        throw new Error('cross-origin')
      }
    })
    const crossed = env({ opener: foreign as never })
    openFromPopout('c3', crossed)
    expect(crossed.openHere).toHaveBeenCalledWith('c3')
    expect(foreign.postMessage).not.toHaveBeenCalled()
    expect(crossed.toast).not.toHaveBeenCalled()
    const other = opener()
    other.location.origin = 'https://other.example'
    const elsewhere = env({ opener: other as never })
    openFromPopout('c4', elsewhere)
    expect(elsewhere.openHere).toHaveBeenCalledWith('c4')
    expect(other.postMessage).not.toHaveBeenCalled()
  })

  it('a shell without missionOpenChat falls back to the browser path', () => {
    const e = env({ desktop: bridge(), opener: null })
    openFromPopout('c1', e)
    expect(e.openHere).toHaveBeenCalledWith('c1')
  })
})

describe('openChatFromMessage', () => {
  const origin = 'https://bot.example'
  it('takes a same-origin openChat message', () => {
    expect(openChatFromMessage({ origin, data: { kind: 'zumibot:openChat', chatId: 'c1' } }, origin)).toBe('c1')
  })
  it('ignores another origin, another kind and a bad chatId', () => {
    expect(openChatFromMessage({ origin: 'https://evil.example', data: { kind: 'zumibot:openChat', chatId: 'c1' } }, origin)).toBeNull()
    expect(openChatFromMessage({ origin, data: { kind: 'other', chatId: 'c1' } }, origin)).toBeNull()
    expect(openChatFromMessage({ origin, data: { kind: 'zumibot:openChat', chatId: 5 } }, origin)).toBeNull()
    expect(openChatFromMessage({ origin, data: { kind: 'zumibot:openChat', chatId: '' } }, origin)).toBeNull()
    expect(openChatFromMessage({ origin, data: null }, origin)).toBeNull()
    expect(openChatFromMessage({ origin, data: 'zumibot:openChat' }, origin)).toBeNull()
  })
})
