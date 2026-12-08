import { describe, expect, it } from 'vitest'
import type { TerminalInfo } from '@zumibot/shared/terminals'
import {
  attachIfMounted,
  autoOpenStep,
  endedLabel,
  enqueueAttach,
  gateData,
  gateHold,
  gateRelease,
  newAttachQueue,
  newOutputGate,
  refreshesCounts,
  reattachIds,
  shouldAutoOpen,
  tabLabel,
  tabsAfterChanged,
  tabsAfterClose,
  tabsFromList,
  terminalBadge,
  terminalButtonShown,
  terminalTheme,
  type TerminalTabs
} from '../src/state/terminals'

function info(id: string, startedAt: number, over: Partial<TerminalInfo> = {}): TerminalInfo {
  return {
    id,
    chatId: 'c1',
    title: id,
    cwd: '/tmp',
    startedAt,
    endedAt: null,
    state: 'running',
    exitCode: null,
    endedBy: null,
    cols: 80,
    rows: 24,
    ...over
  }
}

function tabs(ids: string[], activeId: string | null): TerminalTabs {
  return { chatId: 'c1', tabs: ids.map((id, i) => info(id, i + 1)), activeId }
}

describe('tabsFromList', () => {
  it('orders by startedAt', () => {
    const t = tabsFromList('c1', [info('b', 20), info('a', 10), info('c', 30)], null)
    expect(t.tabs.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  })
  it('keeps the previous active tab when it is still listed', () => {
    expect(tabsFromList('c1', [info('a', 1), info('b', 2)], 'b').activeId).toBe('b')
  })
  it('falls back to the last tab when the previous active is gone or unset', () => {
    expect(tabsFromList('c1', [info('a', 1), info('b', 2)], 'x').activeId).toBe('b')
    expect(tabsFromList('c1', [info('a', 1), info('b', 2)], null).activeId).toBe('b')
  })
  it('has no active tab for an empty list', () => {
    expect(tabsFromList('c1', [], 'a').activeId).toBeNull()
  })
})

describe('tabsAfterChanged', () => {
  it('replaces a known tab in place', () => {
    const t = tabsAfterChanged(tabs(['a', 'b'], 'a'), info('a', 1, { title: 'vim' }))
    expect(t.tabs.map((x) => x.title)).toEqual(['vim', 'b'])
  })
  it('appends an unknown id in startedAt order', () => {
    const t = tabsAfterChanged(tabs(['a', 'b'], 'a'), info('c', 99))
    expect(t.tabs.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(t.activeId).toBe('a')
  })
  it('selects the first tab when none was active', () => {
    const t = tabsAfterChanged({ chatId: 'c1', tabs: [], activeId: null }, info('a', 1))
    expect(t.activeId).toBe('a')
  })
  it('ignores another chat', () => {
    const before = tabs(['a'], 'a')
    expect(tabsAfterChanged(before, info('z', 5, { chatId: 'c2' }))).toBe(before)
  })
})

describe('tabsAfterClose', () => {
  it('moves the active tab to the right neighbour', () => {
    const t = tabsAfterClose(tabs(['a', 'b', 'c'], 'b'), 'b')
    expect(t.tabs.map((x) => x.id)).toEqual(['a', 'c'])
    expect(t.activeId).toBe('c')
  })
  it('falls back to the left neighbour for the last tab', () => {
    expect(tabsAfterClose(tabs(['a', 'b', 'c'], 'c'), 'c').activeId).toBe('b')
  })
  it('goes to null when the only tab closes', () => {
    expect(tabsAfterClose(tabs(['a'], 'a'), 'a').activeId).toBeNull()
  })
  it('keeps the active tab when another one closes', () => {
    expect(tabsAfterClose(tabs(['a', 'b', 'c'], 'b'), 'a').activeId).toBe('b')
  })
  it('ignores an unknown id', () => {
    const before = tabs(['a'], 'a')
    expect(tabsAfterClose(before, 'x')).toBe(before)
  })
})

describe('shouldAutoOpen', () => {
  const empty: TerminalTabs = { chatId: 'c1', tabs: [], activeId: null }
  const asked = { requested: true, archived: false }
  it('is false before the list loaded', () => {
    expect(shouldAutoOpen(empty, false, asked)).toBe(false)
  })
  it('is false when tabs exist', () => {
    expect(shouldAutoOpen(tabs(['a'], 'a'), true, asked)).toBe(false)
  })
  it('is true when the user opened the Terminal view for this chat and it has no shells', () => {
    expect(shouldAutoOpen(empty, true, asked)).toBe(true)
  })
  it('is false when the view was not opened for this chat (a chat switch under an open Terminal view)', () => {
    expect(shouldAutoOpen(empty, true, { requested: false, archived: false })).toBe(false)
  })
  it('is false for an archived chat even when asked: opening a shell would unarchive it', () => {
    expect(shouldAutoOpen(empty, true, { requested: true, archived: true })).toBe(false)
  })
})

describe('autoOpenStep', () => {
  const empty: TerminalTabs = { chatId: 'c1', tabs: [], activeId: null }
  const asked = { requested: true, archived: false, opening: false }

  it('waits without settling before the list has loaded', () => {
    expect(autoOpenStep(false, empty, false, asked)).toEqual({ settled: false, open: false })
  })

  it('opens once and settles when the list loads empty for a requested non-archived chat', () => {
    const first = autoOpenStep(false, empty, true, asked)
    expect(first).toEqual({ settled: true, open: true })
    expect(autoOpenStep(first.settled, empty, true, asked)).toEqual({ settled: true, open: false })
  })

  it('settles without opening when tabs already exist, so closing the last tab later does not open a new terminal', () => {
    const loaded = autoOpenStep(false, tabs(['run-1'], 'run-1'), true, asked)
    expect(loaded).toEqual({ settled: true, open: false })
    expect(autoOpenStep(loaded.settled, empty, true, asked)).toEqual({ settled: true, open: false })
  })

  it('settles without opening when a tab is already opening, so closing it later does not open a new terminal', () => {
    const loaded = autoOpenStep(false, empty, true, { ...asked, opening: true })
    expect(loaded).toEqual({ settled: true, open: false })
    expect(autoOpenStep(loaded.settled, empty, true, asked)).toEqual({ settled: true, open: false })
  })

  it('settles without opening when not requested or when archived', () => {
    expect(autoOpenStep(false, empty, true, { requested: false, archived: false, opening: false })).toEqual({
      settled: true,
      open: false
    })
    expect(autoOpenStep(false, empty, true, { requested: true, archived: true, opening: false })).toEqual({
      settled: true,
      open: false
    })
  })
})

describe('attachIfMounted', () => {
  it('attaches and returns the answer while the view is mounted', async () => {
    const log: string[] = []
    const r = await attachIfMounted(
      () => true,
      async () => (log.push('attach'), 'screen'),
      () => void log.push('detach')
    )
    expect(r).toBe('screen')
    expect(log).toEqual(['attach'])
  })
  it('does not attach at all when the view left before its job ran', async () => {
    const log: string[] = []
    const r = await attachIfMounted(
      () => false,
      async () => (log.push('attach'), 'screen'),
      () => void log.push('detach')
    )
    expect(r).toBeNull()
    expect(log).toEqual([])
  })
  it('detaches after the answer when the view left while the attach was in flight, and gives no screen to draw', async () => {
    const log: string[] = []
    let mounted = true
    const r = await attachIfMounted(
      () => mounted,
      async () => {
        log.push('attach')
        mounted = false
        return 'screen'
      },
      () => void log.push('detach')
    )
    expect(r).toBeNull()
    expect(log).toEqual(['attach', 'detach'])
  })
  it('a failing attach still throws to the job, and a view that left needs no detach for it', async () => {
    const log: string[] = []
    await expect(
      attachIfMounted(
        () => true,
        async () => {
          throw new Error('nope')
        },
        () => void log.push('detach')
      )
    ).rejects.toThrow('nope')
    expect(log).toEqual([])
  })
  it('a job still queued behind another attach when its view unmounts never attaches (no watcher left behind)', async () => {
    const q = newAttachQueue()
    const log: string[] = []
    let mounted = true
    let release = (): void => {}
    const firstDone = new Promise<void>((r) => (release = r))
    const job = () =>
      attachIfMounted(
        () => mounted,
        async () => void log.push('attach'),
        () => void log.push('detach')
      ).then(() => undefined)
    enqueueAttach(q, 't1', async () => {
      log.push('first start')
      await firstDone
    })
    enqueueAttach(q, 't1', job)
    mounted = false
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toEqual(['first start'])
  })
})

describe('reattachIds', () => {
  it('reconnect re-attaches every visible tab', () => {
    const t = tabs(['a', 'b', 'c'], 'a')
    expect(reattachIds(t, new Set(['c', 'a']))).toEqual(['a', 'c'])
  })
  it('skips tabs that are not mounted', () => {
    expect(reattachIds(tabs(['a', 'b'], 'a'), new Set(['b', 'zzz']))).toEqual(['b'])
  })
  it('includes ended tabs that are mounted', () => {
    const t = tabsAfterChanged(tabs(['a'], 'a'), info('a', 1, { state: 'ended' }))
    expect(reattachIds(t, new Set(['a']))).toEqual(['a'])
  })
})

describe('terminalBadge', () => {
  it('is true only for a count above zero', () => {
    expect(terminalBadge({ c1: 2 }, 'c1')).toBe(true)
    expect(terminalBadge({ c1: 0 }, 'c1')).toBe(false)
    expect(terminalBadge({ c1: 2 }, 'c2')).toBe(false)
  })
})

describe('output gate', () => {
  it('passes data for a non-held id', () => {
    expect(gateData(newOutputGate(), 't1', 'hi')).toBe('hi')
  })
  it('returns held data in order on release', () => {
    const g = newOutputGate()
    gateHold(g, 't1')
    expect(gateData(g, 't1', 'a')).toBeNull()
    expect(gateData(g, 't1', 'b')).toBeNull()
    expect(gateData(g, 't2', 'x')).toBe('x')
    expect(gateRelease(g, 't1')).toBe('ab')
  })
  it('passes data through again after release', () => {
    const g = newOutputGate()
    gateHold(g, 't1')
    gateRelease(g, 't1')
    expect(gateData(g, 't1', 'c')).toBe('c')
  })
  it('release without hold returns an empty string', () => {
    expect(gateRelease(newOutputGate(), 't1')).toBe('')
  })
  it('holding twice then releasing once returns everything once', () => {
    const g = newOutputGate()
    gateHold(g, 't1')
    gateData(g, 't1', 'a')
    gateHold(g, 't1')
    gateData(g, 't1', 'b')
    expect(gateRelease(g, 't1')).toBe('ab')
    expect(gateData(g, 't1', 'c')).toBe('c')
  })
})

describe('attach queue', () => {
  const gate = () => {
    let release = (): void => {}
    const done = new Promise<void>((r) => (release = r))
    return { done, release }
  }
  it('never runs two jobs for one id at once; a newer one waits', async () => {
    const q = newAttachQueue()
    const log: string[] = []
    const first = gate()
    enqueueAttach(q, 't1', async () => {
      log.push('first start')
      await first.done
      log.push('first end')
    })
    enqueueAttach(q, 't1', async () => {
      log.push('second')
    })
    await Promise.resolve()
    expect(log).toEqual(['first start'])
    first.release()
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toEqual(['first start', 'first end', 'second'])
  })
  it('replaces a queued job with the newest, so only one waits', async () => {
    const q = newAttachQueue()
    const log: string[] = []
    const first = gate()
    enqueueAttach(q, 't1', () => first.done)
    enqueueAttach(q, 't1', async () => void log.push('b'))
    enqueueAttach(q, 't1', async () => void log.push('c'))
    first.release()
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toEqual(['c'])
  })
  it('runs different ids in parallel', async () => {
    const q = newAttachQueue()
    const log: string[] = []
    const a = gate()
    enqueueAttach(q, 'a', async () => {
      log.push('a')
      await a.done
    })
    enqueueAttach(q, 'b', async () => void log.push('b'))
    await Promise.resolve()
    expect(log).toEqual(['a', 'b'])
    a.release()
  })
  it('keeps going after a job throws', async () => {
    const q = newAttachQueue()
    const log: string[] = []
    enqueueAttach(q, 't1', async () => {
      throw new Error('boom')
    })
    enqueueAttach(q, 't1', async () => void log.push('next'))
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toEqual(['next'])
  })
  it('lets the same id run again once idle', async () => {
    const q = newAttachQueue()
    const log: string[] = []
    enqueueAttach(q, 't1', async () => void log.push('1'))
    await new Promise((r) => setTimeout(r, 0))
    enqueueAttach(q, 't1', async () => void log.push('2'))
    await new Promise((r) => setTimeout(r, 0))
    expect(log).toEqual(['1', '2'])
  })
})

describe('refreshesCounts', () => {
  it('asks for fresh counts the first time an id is seen and when its state changes', () => {
    const seen = new Map<string, 'running' | 'ended'>()
    expect(refreshesCounts(seen, info('a', 1))).toBe(true)
    expect(refreshesCounts(seen, info('a', 1, { title: 'vim' }))).toBe(false)
    expect(refreshesCounts(seen, info('a', 1, { state: 'ended' }))).toBe(true)
    expect(refreshesCounts(seen, info('a', 1, { state: 'ended', title: 'x' }))).toBe(false)
  })
})

describe('terminalButtonShown', () => {
  const on = { available: true, enabled: true, reason: null }
  const chat = { agentName: 'dev' }
  it('needs availability, the switch on and a chat that gets a terminal', () => {
    expect(terminalButtonShown(on, chat)).toBe(true)
    expect(terminalButtonShown(null, chat)).toBe(false)
    expect(terminalButtonShown({ ...on, available: false }, chat)).toBe(false)
    expect(terminalButtonShown({ ...on, enabled: false }, chat)).toBe(false)
  })
  it('hides it for a workflow chat and for Zumi Bot', () => {
    expect(terminalButtonShown(on, { agentName: 'dev', workflow: { workflowId: 'w', stepId: 's' } as never })).toBe(false)
    expect(terminalButtonShown(on, { agentName: 'zumi-bot' })).toBe(false)
  })
})

describe('tab text', () => {
  it('says why a shell ended', () => {
    expect(endedLabel(info('a', 1))).toBeNull()
    expect(endedLabel(info('a', 1, { state: 'ended', endedBy: 'exit', exitCode: 130 }))).toBe('ended (exit 130)')
    expect(endedLabel(info('a', 1, { state: 'ended', endedBy: 'exit', exitCode: null }))).toBe('ended')
    expect(endedLabel(info('a', 1, { state: 'ended', endedBy: 'idle' }))).toBe('ended: idle')
    expect(endedLabel(info('a', 1, { state: 'ended', endedBy: 'archive' }))).toBe('ended: chat archived')
    expect(endedLabel(info('a', 1, { state: 'ended', endedBy: 'off' }))).toBe('ended: terminals turned off')
  })
  it('puts the end reason in the tab label', () => {
    expect(tabLabel(info('a', 1, { title: 'vim' }))).toBe('vim')
    expect(tabLabel(info('a', 1, { title: 'vim', state: 'ended', endedBy: 'exit', exitCode: 0 }))).toBe('vim · ended (exit 0)')
  })
})

describe('terminalTheme', () => {
  const tokens = { bg: 'rgb(1, 2, 3)', fg: 'rgb(4, 5, 6)', cursor: 'rgb(7, 8, 9)', selection: 'rgb(10, 11, 12)' }
  it('takes the page colours and a palette that suits the theme', () => {
    const dark = terminalTheme(true, tokens)
    const light = terminalTheme(false, tokens)
    expect(dark.background).toBe(tokens.bg)
    expect(dark.foreground).toBe(tokens.fg)
    expect(dark.cursor).toBe(tokens.cursor)
    expect(dark.selectionBackground).toBe(tokens.selection)
    expect(dark.red).not.toBe(light.red)
    expect(dark.brightBlack).toBeDefined()
  })
})
