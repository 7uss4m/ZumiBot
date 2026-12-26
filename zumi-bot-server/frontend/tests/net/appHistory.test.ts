import { describe, expect, it, vi } from 'vitest'
import { createAppHistory, historyKey } from '../../src/net/appHistory'

/** A tab's history: entries, the current one, and popstate, as a browser keeps them. */
function fakeTab() {
  let entries: unknown[] = [null]
  let at = 0
  const pops = new Set<() => void>()
  const saved = new Map<string, string>()
  const pop = (): void => pops.forEach((f) => f())
  const go = (by: number): void => {
    if (entries[at + by] === undefined) return
    at += by
    pop()
  }
  const history = {
    get state() {
      return entries[at]
    },
    pushState(state: unknown) {
      entries = [...entries.slice(0, at + 1), state]
      at++
    },
    replaceState(state: unknown) {
      entries[at] = state
    },
    back: () => go(-1),
    forward: () => go(1)
  }
  return {
    history,
    storage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) },
    onPop: (f: () => void) => {
      pops.add(f)
      return () => void pops.delete(f)
    },
    pop
  }
}

function started() {
  const tab = fakeTab()
  const app = createAppHistory(() => tab)
  const stop = app.start()
  return { tab, app, stop }
}

describe('app history', () => {
  it('starts with nowhere to go', () => {
    const { app } = started()
    expect(app.getState()).toEqual({ canBack: false, canForward: false })
  })

  it('goes back and forward over the pushed entries', () => {
    const { app } = started()
    app.push('/chat/a')
    app.push('/chat/b')
    expect(app.getState()).toEqual({ canBack: true, canForward: false })
    app.back()
    expect(app.getState()).toEqual({ canBack: true, canForward: true })
    app.back()
    expect(app.getState()).toEqual({ canBack: false, canForward: true })
    app.forward()
    app.forward()
    expect(app.getState()).toEqual({ canBack: true, canForward: false })
  })

  it('drops the forward entries when a new one is pushed after Back', () => {
    const { app } = started()
    app.push('/chat/a')
    app.push('/chat/b')
    app.back()
    app.push('/chat/c')
    expect(app.getState()).toEqual({ canBack: true, canForward: false })
  })

  it('does not leave the app past its first entry', () => {
    const { tab, app } = started()
    const back = vi.spyOn(tab.history, 'back')
    app.back()
    expect(back).not.toHaveBeenCalled()
  })

  it('keeps its place over a reload', () => {
    const { tab, app, stop } = started()
    app.push('/chat/a')
    app.push('/chat/b')
    app.back()
    stop()
    const again = createAppHistory(() => tab)
    again.start()
    expect(again.getState()).toEqual({ canBack: true, canForward: true })
  })

  it('counts an entry the browser added itself, such as a #heading link', () => {
    const { tab, app } = started()
    tab.history.pushState(null)
    tab.pop()
    expect(app.getState()).toEqual({ canBack: true, canForward: false })
    app.back()
    expect(app.getState()).toEqual({ canBack: false, canForward: true })
  })

  it('notifies only on a change and keeps one snapshot', () => {
    const { tab, app } = started()
    const seen = vi.fn()
    app.subscribe(seen)
    app.push('/chat/a')
    const before = app.getState()
    app.push('/chat/b')
    tab.pop()
    expect(seen).toHaveBeenCalledTimes(1)
    expect(app.getState()).toBe(before)
  })

  it('works when storage is blocked', () => {
    const tab = fakeTab()
    const blocked = (): never => {
      throw new Error('blocked')
    }
    const app = createAppHistory(() => ({ ...tab, storage: { getItem: blocked, setItem: blocked } }))
    app.start()
    app.push('/chat/a')
    expect(app.getState().canBack).toBe(true)
  })
})

describe('historyKey', () => {
  const key = (k: string, mods: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) => ({
    key: k,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods
  })
  it('is Alt+arrow off a Mac', () => {
    expect(historyKey(key('ArrowLeft', { altKey: true }), false)).toBe('back')
    expect(historyKey(key('ArrowRight', { altKey: true }), false)).toBe('forward')
    expect(historyKey(key('ArrowLeft'), false)).toBeNull()
    expect(historyKey(key('ArrowLeft', { altKey: true, shiftKey: true }), false)).toBeNull()
  })
  it('is Cmd+bracket on a Mac, where Option+arrow moves by a word', () => {
    expect(historyKey(key('[', { metaKey: true }), true)).toBe('back')
    expect(historyKey(key(']', { metaKey: true }), true)).toBe('forward')
    expect(historyKey(key('ArrowLeft', { altKey: true }), true)).toBeNull()
  })
})
