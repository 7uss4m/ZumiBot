import { describe, expect, it, vi } from 'vitest'
import {
  browserMoved,
  closeSide,
  liveMoved,
  toggleChanges,
  toggleSide,
  toggleTerminal,
  type LiveView,
  type SideState,
  type SideView
} from '../src/state/sidePanel'
import {
  applyBrowserMoved,
  applyClearPendingUrl,
  applyClearRepick,
  applyCloseSide,
  applyComposerFocus,
  applyLiveAsk,
  applyLiveMoved,
  applyOpenBrowserForRepick,
  applyOpenBrowserForUrl,
  applyOpenDispatch,
  applyOpenDispatchAt,
  applyOpenProcessAt,
  applyOpenSide,
  applyOpenSides,
  applyOpenTerminal,
  applyOpenTodos,
  applyOpenTodosAt,
  applyOpenXrayAt,
  applyShowInChat,
  applySide,
  applyTakeTerminalAsk,
  applyTerminalAsk,
  applyTerminalRequestKept,
  applyToggleChanges,
  applyToggleSide,
  applyToggleTerminal,
  createSidePanelStore,
  initialSidePanelState,
  type LiveAsk
} from '../src/state/sidePanelStore'

describe('sidePanelStore pure transitions', () => {
  it('applySide sets side and preserves identity when unchanged', () => {
    expect(applySide(initialSidePanelState, null)).toBe(initialSidePanelState)
    const files = applySide(initialSidePanelState, 'files')
    expect(files.side).toBe('files')
    expect(applySide(files, 'files')).toBe(files)
  })

  it('applyCloseSide delegates to sidePanel.closeSide for every view and liveBehind', () => {
    const sides: SideState[] = [
      null,
      'menu',
      'files',
      'changes',
      'btw',
      'todos',
      'dispatch',
      'xray',
      'processes',
      'terminal',
      'browser',
      'desktop'
    ]
    const lives: (LiveView | null)[] = [null, 'browser', 'desktop']
    for (const side of sides) {
      const base = applySide(initialSidePanelState, side)
      for (const live of lives) {
        const expected = closeSide(side, live)
        const next = applyCloseSide(base, live)
        expect(next.side).toBe(expected)
        if (expected === side) expect(next).toBe(base)
        else expect(next).not.toBe(base)
      }
    }
  })

  it('applyToggleSide delegates to sidePanel.toggleSide with explicit shown or state.side', () => {
    const sides: SideState[] = [null, 'menu', 'files', 'browser', 'desktop']
    for (const side of sides) {
      const base = applySide(initialSidePanelState, side)
      // Default shown = state.side
      expect(applyToggleSide(base).side).toBe(toggleSide(side))
      // Explicit shown (e.g. browser moved into a handoff card so shownSideView is null while state.side is 'browser')
      for (const shown of [null, 'menu', 'files', 'browser'] as SideState[]) {
        const expected = toggleSide(shown)
        const next = applyToggleSide(base, shown)
        expect(next.side).toBe(expected)
        if (expected === side) expect(next).toBe(base)
      }
    }
  })

  it('applyToggleChanges delegates to sidePanel.toggleChanges', () => {
    const shownList: (SideView | null)[] = [null, 'menu', 'changes', 'browser']
    const lives: (LiveView | null)[] = [null, 'browser', 'desktop']
    for (const shown of shownList) {
      const base = applySide(initialSidePanelState, shown)
      for (const live of lives) {
        const expected = toggleChanges(shown, live)
        const next = applyToggleChanges(base, shown, live)
        expect(next.side).toBe(expected)
        if (expected === base.side) expect(next).toBe(base)
      }
    }
  })

  it('applyToggleTerminal delegates to sidePanel.toggleTerminal and sets terminalFor only when opening', () => {
    const opened = applyToggleTerminal(initialSidePanelState, 'c1', null, null)
    expect(opened.side).toBe(toggleTerminal(null, null))
    expect(opened.terminalFor).toBe('c1')

    // Closing terminal brings back liveBehind without clearing terminalFor (keepTerminalRequest handles that).
    const closedToBrowser = applyToggleTerminal(opened, 'c1', 'terminal', 'browser')
    expect(closedToBrowser.side).toBe(toggleTerminal('terminal', 'browser'))
    expect(closedToBrowser.terminalFor).toBe('c1')

    // Already open for the same chat with shown !== 'terminal' keeps identity.
    expect(applyToggleTerminal(opened, 'c1', null, null)).toBe(opened)
  })

  it('applyBrowserMoved and applyLiveMoved delegate to sidePanel helpers and keep identity on no-ops', () => {
    const base = applySide(initialSidePanelState, 'files')
    const openedBrowser = applyBrowserMoved(base, false, true, true)
    expect(openedBrowser.side).toBe(browserMoved('files', false, true, true))
    expect(openedBrowser.side).toBe('browser')

    // Inline handoff does not take the panel and preserves state identity.
    expect(applyBrowserMoved(base, false, true, false)).toBe(base)
    // Non-edge preserves state identity.
    expect(applyBrowserMoved(openedBrowser, true, true, true)).toBe(openedBrowser)

    const openedDesktop = applyLiveMoved(base, 'desktop', false, true, true)
    expect(openedDesktop.side).toBe(liveMoved('files', 'desktop', false, true, true))
    expect(openedDesktop.side).toBe('desktop')
    // Closing the shown desktop closes the panel; closing a hidden desktop leaves the chat view.
    expect(applyLiveMoved(openedDesktop, 'desktop', true, false, true).side).toBeNull()
    expect(applyLiveMoved(base, 'desktop', true, false, true)).toBe(base)
  })

  it('focus transitions set both slices, increment n on repeats, and clear cleanly', () => {
    const s1 = applyOpenSide(initialSidePanelState, 'c1', 'e1')
    expect(s1.side).toBe('btw')
    expect(s1.sideFocus).toEqual({ chatId: 'c1', id: 'e1', n: 1 })
    const s2 = applyOpenSide(s1, 'c1', 'e1')
    expect(s2.sideFocus).toEqual({ chatId: 'c1', id: 'e1', n: 2 })
    const s3 = applyOpenSide(s2, 'c1', null)
    expect(s3.side).toBe('btw')
    expect(s3.sideFocus).toBeNull()
    expect(applyOpenSide(s3, 'c1', null)).toBe(s3)
    expect(applyOpenSides(s3)).toBe(s3)

    const t1 = applyOpenTodosAt(initialSidePanelState, 'c1', 'm1')
    expect(t1.side).toBe('todos')
    expect(t1.todosFocus).toEqual({ chatId: 'c1', itemId: 'm1', n: 1 })
    expect(applyOpenTodosAt(t1, 'c1', 'm1').todosFocus).toEqual({ chatId: 'c1', itemId: 'm1', n: 2 })
    const tCleared = applyOpenTodos(t1)
    expect(tCleared.side).toBe('todos')
    expect(tCleared.todosFocus).toBeNull()
    expect(applyOpenTodos(tCleared)).toBe(tCleared)

    const d1 = applyOpenDispatchAt(initialSidePanelState, 'c1', 'tool1')
    expect(d1.side).toBe('dispatch')
    expect(d1.dispatchFocus).toEqual({ chatId: 'c1', id: 'tool1', n: 1 })
    expect(applyOpenDispatchAt(d1, 'c1', 'tool1').dispatchFocus).toEqual({ chatId: 'c1', id: 'tool1', n: 2 })
    const dCleared = applyOpenDispatch(d1)
    expect(dCleared.side).toBe('dispatch')
    expect(dCleared.dispatchFocus).toBeNull()
    expect(applyOpenDispatch(dCleared)).toBe(dCleared)

    const x1 = applyOpenXrayAt(initialSidePanelState, 'c1', 'm2')
    expect(x1.side).toBe('xray')
    expect(x1.xrayFocus).toEqual({ chatId: 'c1', itemId: 'm2', n: 1 })
    expect(applyOpenXrayAt(x1, 'c1', 'm2').xrayFocus).toEqual({ chatId: 'c1', itemId: 'm2', n: 2 })

    const p1 = applyOpenProcessAt(initialSidePanelState, 'c1', 'proc1')
    expect(p1.side).toBe('processes')
    expect(p1.processFocus).toEqual({ chatId: 'c1', id: 'proc1', n: 1 })
    expect(applyOpenProcessAt(p1, 'c1', 'proc1').processFocus).toEqual({ chatId: 'c1', id: 'proc1', n: 2 })
  })

  it('applyShowInChat, applyComposerFocus, applyLiveAsk, terminal and browser follow-ups', () => {
    const r1 = applyShowInChat(initialSidePanelState, 'c1', 'm1')
    expect(r1.showRequest).toEqual({ chatId: 'c1', itemId: 'm1', n: 1 })
    expect('query' in r1.showRequest!).toBe(false)
    const r2 = applyShowInChat(r1, 'c1', 'm1', 'hello')
    expect(r2.showRequest).toEqual({ chatId: 'c1', itemId: 'm1', query: 'hello', n: 2 })

    const f1 = applyComposerFocus(initialSidePanelState)
    expect(f1.composerFocus).toBe(1)
    expect(applyComposerFocus(f1).composerFocus).toBe(2)

    expect(applyLiveAsk(initialSidePanelState, null)).toBe(initialSidePanelState)
    const ask: LiveAsk = { kind: 'desktop', chatId: 'c1', agent: 'Scout', point: { x: 10, y: 20 } }
    const l1 = applyLiveAsk(initialSidePanelState, ask)
    expect(l1.liveAsk).toBe(ask)
    expect(applyLiveAsk(l1, ask)).toBe(l1)

    const term = applyOpenTerminal(initialSidePanelState, 'c1')
    expect(term.side).toBe('terminal')
    expect(term.terminalFor).toBe('c1')
    expect(applyOpenTerminal(term, 'c1')).toBe(term)
    expect(applyTerminalRequestKept(term, 'terminal', 'c1')).toBe(term)
    expect(applyTerminalRequestKept(term, 'terminal', 'c2').terminalFor).toBeNull()

    const ta = applyTerminalAsk(initialSidePanelState, { chatId: 'c1', key: 1, kind: 'focus', id: 't1' })
    expect(ta.side).toBe('terminal')
    expect(ta.terminalAsk).toEqual({ chatId: 'c1', key: 1, kind: 'focus', id: 't1' })
    expect(applyTakeTerminalAsk(ta, 999)).toBe(ta)
    expect(applyTakeTerminalAsk(ta, 1).terminalAsk).toBeNull()

    const rep = applyOpenBrowserForRepick(initialSidePanelState, 'c1', 'p1')
    expect(rep.side).toBe('browser')
    expect(rep.repick).toEqual({ chatId: 'c1', pickId: 'p1' })
    expect(applyClearRepick(rep).repick).toBeNull()
    expect(applyClearRepick(initialSidePanelState)).toBe(initialSidePanelState)

    const purl = applyOpenBrowserForUrl(initialSidePanelState, 'c1', 'https://example.com')
    expect(purl.side).toBe('browser')
    expect(purl.pendingUrl).toEqual({ chatId: 'c1', url: 'https://example.com' })
    expect(applyClearPendingUrl(purl).pendingUrl).toBeNull()
    expect(applyClearPendingUrl(initialSidePanelState)).toBe(initialSidePanelState)
  })
})

describe('createSidePanelStore', () => {
  it('starts with initial state and stable getState identity between changes', () => {
    const store = createSidePanelStore()
    const first = store.getState()
    expect(first).toEqual({
      side: null,
      sideFocus: null,
      todosFocus: null,
      dispatchFocus: null,
      xrayFocus: null,
      processFocus: null,
      changesFocus: null,
      showRequest: null,
      composerFocus: 0,
      liveAsk: null,
      terminalFor: null,
      terminalAsk: null,
      repick: null,
      pendingUrl: null
    })
    expect(store.getState()).toBe(first)
  })

  it('delegates close and toggle to sidePanel.ts with liveBehind and shown inputs, notifying once per real change', () => {
    const store = createSidePanelStore()
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Toggle from closed opens the menu.
    store.toggle(null)
    expect(store.getState().side).toBe('menu')
    expect(onChange).toHaveBeenCalledTimes(1)

    // Closing a chat view with a live view waiting behind brings the live view back.
    store.close('browser')
    expect(store.getState().side).toBe('browser')
    expect(onChange).toHaveBeenCalledTimes(2)

    // Closing a live view closes the panel even if liveBehind names it.
    store.close('browser')
    expect(store.getState().side).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(3)

    // Closing when already closed keeps snapshot identity and notifies nobody.
    const closed = store.getState()
    store.close('desktop')
    expect(store.getState()).toBe(closed)
    expect(onChange).toHaveBeenCalledTimes(3)

    // Toggle with explicit shown=null while state.side='browser' (browser moved into handoff card) opens menu.
    store.setSide('browser')
    expect(onChange).toHaveBeenCalledTimes(4)
    store.toggle(null)
    expect(store.getState().side).toBe('menu')
    expect(onChange).toHaveBeenCalledTimes(5)

    // Toggle without shown falls back to state.side and closes menu.
    store.toggle()
    expect(store.getState().side).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(6)

    // toggleChanges opens changes and closes back to liveBehind.
    store.toggleChanges(null, 'desktop')
    expect(store.getState().side).toBe('changes')
    expect(onChange).toHaveBeenCalledTimes(7)
    store.toggleChanges('changes', 'desktop')
    expect(store.getState().side).toBe('desktop')
    expect(onChange).toHaveBeenCalledTimes(8)

    // Repeated setSide to same value keeps identity and does not notify.
    const atDesktop = store.getState()
    store.setSide('desktop')
    expect(store.getState()).toBe(atDesktop)
    expect(onChange).toHaveBeenCalledTimes(8)

    unsub()
  })

  it('handles browserMoved and liveMoved edges without spurious notifications', () => {
    const store = createSidePanelStore()
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.setSide('files')
    expect(onChange).toHaveBeenCalledTimes(1)

    // Inline handoff does not take the panel.
    const onFiles = store.getState()
    store.browserMoved(false, true, false)
    expect(store.getState()).toBe(onFiles)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Opening in panel takes the slot.
    store.browserMoved(false, true, true)
    expect(store.getState().side).toBe('browser')
    expect(onChange).toHaveBeenCalledTimes(2)

    // Non-edge changes nothing.
    const onBrowser = store.getState()
    store.browserMoved(true, true, true)
    expect(store.getState()).toBe(onBrowser)
    expect(onChange).toHaveBeenCalledTimes(2)

    // Closing the shown browser closes the panel.
    store.browserMoved(true, false, true)
    expect(store.getState().side).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(3)

    // Desktop opening in panel takes the slot; hidden desktop closing leaves a chat view.
    store.liveMoved('desktop', false, true, true)
    expect(store.getState().side).toBe('desktop')
    expect(onChange).toHaveBeenCalledTimes(4)
    store.setSide('menu')
    expect(onChange).toHaveBeenCalledTimes(5)
    const onMenu = store.getState()
    store.liveMoved('desktop', true, false, true)
    expect(store.getState()).toBe(onMenu)
    expect(onChange).toHaveBeenCalledTimes(5)

    unsub()
  })

  it('combined focus + side actions update both slices in one notification and increment n on repeats', () => {
    const store = createSidePanelStore()
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // openSide: sets side='btw' and sideFocus together in one notification, increments n on repeats.
    store.openSide('c1', 'e1')
    expect(store.getState().side).toBe('btw')
    expect(store.getState().sideFocus).toEqual({ chatId: 'c1', id: 'e1', n: 1 })
    expect(onChange).toHaveBeenCalledTimes(1)

    store.openSide('c1', 'e1')
    expect(store.getState().sideFocus).toEqual({ chatId: 'c1', id: 'e1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(2)

    // openSides clears sideFocus and sets side='btw' in one notification; repeating is a no-op.
    store.setSide('menu')
    expect(onChange).toHaveBeenCalledTimes(3)
    store.openSides()
    expect(store.getState().side).toBe('btw')
    expect(store.getState().sideFocus).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(4)
    const afterOpenSides = store.getState()
    store.openSides()
    expect(store.getState()).toBe(afterOpenSides)
    expect(onChange).toHaveBeenCalledTimes(4)

    // After clearing focus, next openSide starts at n=1 (matches App's sideFocusAfter(null, ...)).
    store.openSide('c1', 'e1')
    expect(store.getState().sideFocus).toEqual({ chatId: 'c1', id: 'e1', n: 1 })
    expect(onChange).toHaveBeenCalledTimes(5)

    // openTodosAt & openTodos
    store.openTodosAt('c1', 'item1')
    expect(store.getState().side).toBe('todos')
    expect(store.getState().todosFocus).toEqual({ chatId: 'c1', itemId: 'item1', n: 1 })
    expect(onChange).toHaveBeenCalledTimes(6)

    store.openTodosAt('c1', 'item1')
    expect(store.getState().todosFocus).toEqual({ chatId: 'c1', itemId: 'item1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(7)

    store.setSide('menu')
    expect(onChange).toHaveBeenCalledTimes(8)
    store.openTodos()
    expect(store.getState().side).toBe('todos')
    expect(store.getState().todosFocus).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(9)
    const afterOpenTodos = store.getState()
    store.openTodos()
    expect(store.getState()).toBe(afterOpenTodos)
    expect(onChange).toHaveBeenCalledTimes(9)

    // openDispatchAt & openDispatch
    store.openDispatchAt('c1', 'tool1')
    expect(store.getState().side).toBe('dispatch')
    expect(store.getState().dispatchFocus).toEqual({ chatId: 'c1', id: 'tool1', n: 1 })
    expect(onChange).toHaveBeenCalledTimes(10)

    store.openDispatchAt('c1', 'tool1')
    expect(store.getState().dispatchFocus).toEqual({ chatId: 'c1', id: 'tool1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(11)

    store.setSide('menu')
    expect(onChange).toHaveBeenCalledTimes(12)
    store.openDispatch()
    expect(store.getState().side).toBe('dispatch')
    expect(store.getState().dispatchFocus).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(13)
    const afterOpenDispatch = store.getState()
    store.openDispatch()
    expect(store.getState()).toBe(afterOpenDispatch)
    expect(onChange).toHaveBeenCalledTimes(13)

    // openXrayAt
    store.openXrayAt('c1', 'reply1')
    expect(store.getState().side).toBe('xray')
    expect(store.getState().xrayFocus).toEqual({ chatId: 'c1', itemId: 'reply1', n: 1 })
    expect(onChange).toHaveBeenCalledTimes(14)

    store.openXrayAt('c1', 'reply1')
    expect(store.getState().xrayFocus).toEqual({ chatId: 'c1', itemId: 'reply1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(15)

    // openProcessAt; reopening via setSide('processes') keeps processFocus (pins today's behaviour).
    store.openProcessAt('c1', 'p1')
    expect(store.getState().side).toBe('processes')
    expect(store.getState().processFocus).toEqual({ chatId: 'c1', id: 'p1', n: 1 })
    expect(onChange).toHaveBeenCalledTimes(16)

    store.openProcessAt('c1', 'p1')
    expect(store.getState().processFocus).toEqual({ chatId: 'c1', id: 'p1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(17)

    store.setSide('menu')
    store.setSide('processes')
    expect(store.getState().processFocus).toEqual({ chatId: 'c1', id: 'p1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(19)

    unsub()
  })

  it('tracks showInChat with n increments and optional query, focusComposer, and setLiveAsk', () => {
    const store = createSidePanelStore()
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.showInChat('c1', 'm1')
    expect(store.getState().showRequest).toEqual({ chatId: 'c1', itemId: 'm1', n: 1 })
    expect('query' in store.getState().showRequest!).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(1)

    store.showInChat('c1', 'm1')
    expect(store.getState().showRequest).toEqual({ chatId: 'c1', itemId: 'm1', n: 2 })
    expect(onChange).toHaveBeenCalledTimes(2)

    store.showInChat('c2', 'm9', 'needle')
    expect(store.getState().showRequest).toEqual({ chatId: 'c2', itemId: 'm9', query: 'needle', n: 3 })
    expect(onChange).toHaveBeenCalledTimes(3)

    store.focusComposer()
    store.focusComposer()
    expect(store.getState().composerFocus).toBe(2)
    expect(onChange).toHaveBeenCalledTimes(5)

    const handoff: LiveAsk = {
      kind: 'handoff',
      chatId: 'c2',
      surface: 'browser',
      target: { agent: 'Scout', chatId: 'c2', requestId: 'req1' }
    }
    store.setLiveAsk(handoff)
    expect(store.getState().liveAsk).toBe(handoff)
    expect(onChange).toHaveBeenCalledTimes(6)

    store.setLiveAsk(null)
    expect(store.getState().liveAsk).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(7)

    const afterClear = store.getState()
    store.setLiveAsk(null)
    expect(store.getState()).toBe(afterClear)
    expect(onChange).toHaveBeenCalledTimes(7)

    unsub()
  })

  it('handles terminal opening, toggling, request keeping, and Run/focus asks in single notifications', () => {
    const store = createSidePanelStore()
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // openTerminal sets both side and terminalFor in one notification.
    store.openTerminal('c1')
    expect(store.getState().side).toBe('terminal')
    expect(store.getState().terminalFor).toBe('c1')
    expect(onChange).toHaveBeenCalledTimes(1)

    const afterOpen = store.getState()
    store.openTerminal('c1')
    expect(store.getState()).toBe(afterOpen)
    expect(onChange).toHaveBeenCalledTimes(1)

    // keepTerminalRequest keeps terminalFor while that chat shows terminal, clears on chat switch.
    store.keepTerminalRequest('terminal', 'c1')
    expect(store.getState()).toBe(afterOpen)
    expect(onChange).toHaveBeenCalledTimes(1)

    store.keepTerminalRequest('terminal', 'c2')
    expect(store.getState().terminalFor).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(2)

    // toggleTerminal opens terminal + sets terminalFor in one notification; closing restores liveBehind.
    store.setSide('menu')
    expect(onChange).toHaveBeenCalledTimes(3)
    store.toggleTerminal('c2', 'menu', 'browser')
    expect(store.getState().side).toBe('terminal')
    expect(store.getState().terminalFor).toBe('c2')
    expect(onChange).toHaveBeenCalledTimes(4)

    store.toggleTerminal('c2', 'terminal', 'browser')
    expect(store.getState().side).toBe('browser')
    expect(store.getState().terminalFor).toBe('c2')
    expect(onChange).toHaveBeenCalledTimes(5)

    store.keepTerminalRequest('browser', 'c2')
    expect(store.getState().terminalFor).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(6)

    // askTerminalRun and askTerminalFocus set side='terminal' + terminalAsk in one notification with unique keys.
    store.askTerminalRun('c1', 'msg1', 'npm test')
    expect(store.getState().side).toBe('terminal')
    expect(store.getState().terminalAsk).toEqual({
      chatId: 'c1',
      key: 1,
      kind: 'run',
      messageId: 'msg1',
      command: 'npm test'
    })
    expect(onChange).toHaveBeenCalledTimes(7)

    store.askTerminalFocus('c1', 'term-1')
    expect(store.getState().side).toBe('terminal')
    expect(store.getState().terminalAsk).toEqual({
      chatId: 'c1',
      key: 2,
      kind: 'focus',
      id: 'term-1'
    })
    expect(onChange).toHaveBeenCalledTimes(8)

    // Stale key from an earlier ask does not clear the newer ask.
    const beforeStale = store.getState()
    store.takeTerminalAsk(1)
    expect(store.getState()).toBe(beforeStale)
    expect(onChange).toHaveBeenCalledTimes(8)

    // Matching key clears terminalAsk.
    store.takeTerminalAsk(2)
    expect(store.getState().terminalAsk).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(9)

    // Subsequent ask continues monotonic key sequence.
    store.askTerminalRun('c1', 'msg1', 'npm test')
    expect(store.getState().terminalAsk?.key).toBe(3)
    expect(onChange).toHaveBeenCalledTimes(10)

    unsub()
  })

  it('handles openBrowserForRepick and openBrowserForUrl as combined actions and clears cleanly', () => {
    const store = createSidePanelStore()
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.openBrowserForRepick('c1', 'pick-1')
    const rep1 = store.getState()
    expect(rep1.side).toBe('browser')
    expect(rep1.repick).toEqual({ chatId: 'c1', pickId: 'pick-1' })
    expect(onChange).toHaveBeenCalledTimes(1)

    // Repeat with same args creates a fresh object so effects watching repick re-run.
    store.openBrowserForRepick('c1', 'pick-1')
    expect(store.getState().repick).toEqual({ chatId: 'c1', pickId: 'pick-1' })
    expect(store.getState().repick).not.toBe(rep1.repick)
    expect(onChange).toHaveBeenCalledTimes(2)

    store.clearRepick()
    expect(store.getState().repick).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(3)
    const afterClearRepick = store.getState()
    store.clearRepick()
    expect(store.getState()).toBe(afterClearRepick)
    expect(onChange).toHaveBeenCalledTimes(3)

    store.setSide('files')
    expect(onChange).toHaveBeenCalledTimes(4)

    store.openBrowserForUrl('c2', 'https://example.com')
    const url1 = store.getState()
    expect(url1.side).toBe('browser')
    expect(url1.pendingUrl).toEqual({ chatId: 'c2', url: 'https://example.com' })
    expect(onChange).toHaveBeenCalledTimes(5)

    // Repeat with same args creates a fresh object so effects watching pendingUrl re-run.
    store.openBrowserForUrl('c2', 'https://example.com')
    expect(store.getState().pendingUrl).toEqual({ chatId: 'c2', url: 'https://example.com' })
    expect(store.getState().pendingUrl).not.toBe(url1.pendingUrl)
    expect(onChange).toHaveBeenCalledTimes(6)

    store.clearPendingUrl()
    expect(store.getState().pendingUrl).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(7)
    const afterClearUrl = store.getState()
    store.clearPendingUrl()
    expect(store.getState()).toBe(afterClearUrl)
    expect(onChange).toHaveBeenCalledTimes(7)

    unsub()
  })

  it('notifies all active subscribers once per action and respects unsubscribe during notification', () => {
    const store = createSidePanelStore()
    const a = vi.fn()
    const b = vi.fn()
    let offA: (() => void) | null = null
    offA = store.subscribe(() => {
      a()
      offA?.()
    })
    const offB = store.subscribe(b)

    store.focusComposer()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)

    store.focusComposer()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(2)

    offB()
    store.focusComposer()
    expect(b).toHaveBeenCalledTimes(2)
  })
})
