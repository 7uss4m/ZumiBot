import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_REMEMBERING, REMEMBER_BUDGET_ERROR, REMEMBER_IDLE_MS, type HeldFinding } from '@zumibot/shared/remembering'
import type { Routine, RoutineRun } from '@zumibot/shared/routines'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { agentAllowKey } from '../../src/core/chat/controlProtocol'
import { NightShiftStore, NIGHT_SHIFT_FILE } from '../../src/core/nightShift/nightShiftStore'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { WatchService } from '../../src/core/routines/watchService'
import { mergeHandlerAreas, type HandlerDeps } from '../../src/rpc/handlers'
import { createRememberingHandlers } from '../../src/rpc/handlers/rememberingHandlers'
import { wireRemembering, type RememberingNeeds } from '../../src/wiring/remembering'

const T0 = Date.UTC(2026, 5, 10, 12, 0, 0) // 2026-06-10 12:00 UTC (inside 09:00-21:00 daytime window)

const makeChat = (id: string, title: string, agentName = 'helper'): ChatMeta => ({
  id,
  agentName,
  cwd: '/tmp/w',
  title,
  sessionId: null,
  inFlight: false,
  createdAt: T0 - 10_000,
  updatedAt: T0 - 10_000,
  replyAt: T0 - 10_000
})

const makeRememberedRoutine = (id: string, chatId: string, over: Partial<Routine> = {}): Routine => ({
  id,
  name: 'Journalist piece',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'schedule', schedule: { freq: 'weekly', day: 3, time: '11:00' } },
  target: { kind: 'chat', chatId },
  prompt: 'Check if part two was published.',
  limitPolicy: 'skip',
  missedPolicy: 'skip',
  sessionPolicy: 'continue',
  quiet: true,
  endsAt: T0 + 180 * 86_400_000,
  watch: {
    agent: 'helper',
    chatId,
    createdAt: T0 - 86_400_000,
    remembered: {
      subject: 'Journalist piece',
      cared: 'whether part two published',
      lastState: 'Delayed',
      askedAt: T0 - 86_400_000,
      sourceItemId: 'u1',
      seen: [],
      lastNewAt: T0 - 86_400_000
    }
  },
  nextRunAt: T0 + 86_400_000,
  createdAt: T0 - 86_400_000,
  updatedAt: T0 - 86_400_000,
  ...over
})

const makeExplicitWatch = (id: string, chatId: string): Routine => ({
  id,
  name: 'Explicit price watch',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] } },
  target: { kind: 'chat', chatId },
  prompt: 'Check the price.',
  limitPolicy: 'skip',
  missedPolicy: 'run-once',
  sessionPolicy: 'continue',
  quiet: true,
  endsAt: T0 + 30 * 86_400_000,
  watch: { agent: 'helper', chatId, createdAt: T0 - 5000 },
  nextRunAt: T0 + 3600_000,
  createdAt: T0 - 5000,
  updatedAt: T0 - 5000
})

const makeNewChatRoutine = (id: string): Routine => ({
  id,
  name: 'Morning digest',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '08:00', days: [1, 2, 3, 4, 5] } },
  target: { kind: 'new-chat', agent: 'helper', cwd: '/tmp/w' },
  prompt: 'Write morning digest.',
  nextRunAt: T0 + 3600_000,
  createdAt: T0 - 5000,
  updatedAt: T0 - 5000
})

const makeItems = (chatId: string, ts = T0 - 10_000): ChatItem[] => [
  { id: `${chatId}-u1`, type: 'user', text: 'Did the follow-up ever come out?', ts: ts - 2000 },
  { id: `${chatId}-a1`, type: 'assistant', text: 'Not yet, it is still delayed.', ts }
]

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cb-remembering-'))
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

async function buildHarness(
  o: {
    now?: () => number
    chats?: ChatMeta[]
    itemsByChat?: Record<string, ChatItem[]>
    approvedWeb?: boolean
    inShiftChatIds?: string[]
    noteCall?: RememberingNeeds['noteCall']
    postHeld?: (routineId: string, runId: string, text: string) => Promise<boolean>
  } = {}
) {
  let clock = T0
  const now = o.now ?? (() => clock)
  const broadcasts: { event: string; payload: unknown }[] = []
  const routineStore = new RoutineStore(dir)
  const nightShiftStore = new NightShiftStore(join(dir, NIGHT_SHIFT_FILE))
  await nightShiftStore.load()

  const chatList = [...(o.chats ?? [])]
  const itemsMap = new Map<string, ChatItem[]>(Object.entries(o.itemsByChat ?? {}))
  const chats = {
    list: async () => [...chatList],
    get: async (id: string) => chatList.find((c) => c.id === id) ?? null,
    loadItems: async (id: string) => itemsMap.get(id) ?? []
  }

  const webSearchKey = agentAllowKey('WebSearch', {})
  const webFetchKey = agentAllowKey('WebFetch', {})
  const approvedWeb = o.approvedWeb ?? true
  const approvals = {
    has: (_agent: string, key: string) => approvedWeb && (key === webSearchKey || key === webFetchKey)
  }

  const removeCalls: string[] = []
  const routineEdit = {
    remove: vi.fn(async (id: string) => {
      removeCalls.push(id)
      await routineStore.remove(id)
    })
  }

  const watches = new WatchService({
    store: routineStore,
    workflows: { list: async () => [], put: async () => {}, runs: async () => ({}) },
    chats,
    engineOf: async () => 'claude',
    isolationOf: () => 'off',
    problems: async () => [],
    removeRoutine: (id) => routineEdit.remove(id),
    removeWorkflow: async () => {},
    timeZone: async () => 'UTC',
    now,
    newId: () => 'rem-new-1',
    rearm: async () => {},
    rearmWorkflows: async () => {},
    replaced: async () => {},
    changed: () => {},
    workflowsChanged: () => {}
  })

  const pauseSpy = vi.spyOn(watches, 'pauseRemembered')
  const resumeSpy = vi.spyOn(watches, 'resumeRemembered')
  const postHeld = vi.fn(o.postHeld ?? (async () => true))
  const abortRemembered = vi.fn()
  const recordModerator = vi.fn()
  const inShiftSet = new Set(o.inShiftChatIds ?? [])

  const wired = await wireRemembering(
    {
      dataDir: dir,
      home: dir,
      now,
      broadcast: (e) => broadcasts.push(e)
    },
    {
      chats,
      approvals,
      routineStore,
      routineEdit,
      watches,
      runner: { postHeld, abortRemembered },
      quietStore: { settings: async () => ({ enabled: false, start: '22:00', end: '07:00', days: [0, 1, 2, 3, 4, 5, 6], updatedAt: 0 }) },
      timeZone: async () => 'UTC',
      usage: { recordModerator },
      claude: { locate: async () => null },
      runEnv: { ready: async () => {}, env: () => ({}) },
      engineOf: async () => 'claude',
      isolationOf: () => 'off',
      nightShiftStore,
      nightShift: { inShift: (id) => inShiftSet.has(id) },
      ...(o.noteCall ? { noteCall: o.noteCall } : {})
    }
  )

  const handlers = mergeHandlerAreas([createRememberingHandlers({ remembering: wired.admin })])

  return {
    wired,
    handlers,
    routineStore,
    nightShiftStore,
    watches,
    pauseSpy,
    resumeSpy,
    routineEdit,
    removeCalls,
    postHeld,
    abortRemembered,
    recordModerator,
    broadcasts,
    setNow: (t: number) => {
      clock = t
    }
  }
}

describe('rememberingHandlers', () => {
  it('remembering:get returns defaults on a fresh store', async () => {
    const { handlers } = await buildHarness()
    expect(await handlers['remembering:get']()).toEqual({
      settings: DEFAULT_REMEMBERING,
      spentUsd: 0,
      held: 0,
      threads: []
    })
  })

  it('remembering:get lists remembered threads with chatTitle and newest run summary', async () => {
    const chat = makeChat('c1', 'Investigative chat')
    const { handlers, routineStore, wired } = await buildHarness({ chats: [chat] })
    const rem = makeRememberedRoutine('r1', 'c1')
    const explicit = makeExplicitWatch('w1', 'c1')
    await routineStore.put(rem)
    await routineStore.put(explicit)
    const olderRun: RoutineRun = {
      id: 'run-old',
      routineId: 'r1',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c1',
      messageId: null,
      verdict: 'same',
      summary: 'Old summary',
      startedAt: T0 - 5000,
      endedAt: T0 - 4000
    }
    const newerRun: RoutineRun = {
      id: 'run-new',
      routineId: 'r1',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c1',
      messageId: null,
      verdict: 'changed',
      summary: 'Part two published today',
      startedAt: T0 - 1000,
      endedAt: T0 - 500
    }
    await routineStore.addRun(olderRun)
    await routineStore.addRun(newerRun)
    await wired.store.addSpend(0.45, T0 - 100)
    await wired.store.hold({ routineId: 'r1', runId: 'run-new', chatId: 'c1', body: 'New!', foundAt: T0 - 500 })

    expect(await handlers['remembering:get']()).toEqual({
      settings: DEFAULT_REMEMBERING,
      spentUsd: 0.45,
      held: 1,
      threads: [
        {
          routineId: 'r1',
          chatId: 'c1',
          chatTitle: 'Investigative chat',
          subject: 'Journalist piece',
          since: rem.watch!.createdAt,
          lastFinding: 'Part two published today',
          endsAt: rem.endsAt!,
          enabled: true
        }
      ]
    })
  })

  it('remembering:set on/off calls resume/start and pause/clear/stop and pushes remembering:changed', async () => {
    const { handlers, wired, pauseSpy, resumeSpy, broadcasts, routineStore } = await buildHarness()
    const rem = makeRememberedRoutine('r1', 'c1', { enabled: false, nextRunAt: null })
    await routineStore.put(rem)
    const startSpy = vi.spyOn(wired.noteTaker, 'start')
    const stopSpy = vi.spyOn(wired.noteTaker, 'stop')
    const clearSpy = vi.spyOn(wired.gate, 'clear')
    const gateStopSpy = vi.spyOn(wired.gate, 'stop')

    const onView = await handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: 3.5 })
    expect(onView).toMatchObject({ settings: { enabled: true, weeklyBudgetUsd: 3.5 } })
    expect(resumeSpy).toHaveBeenCalledTimes(1)
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(broadcasts.some((b) => b.event === 'remembering:changed')).toBe(true)

    await wired.store.hold({ routineId: 'r1', runId: 'run-1', chatId: 'c1', body: 'News', foundAt: T0 })
    broadcasts.length = 0

    const offView = await handlers['remembering:set']({ enabled: false, weeklyBudgetUsd: 3.5 })
    expect(offView).toMatchObject({ settings: { enabled: false, weeklyBudgetUsd: 3.5 }, held: 0 })
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(clearSpy).toHaveBeenCalledTimes(1)
    expect(stopSpy).toHaveBeenCalledTimes(1)
    // Switch-off uses clear(), never stop(), so switching back on still delivers findings.
    expect(gateStopSpy).not.toHaveBeenCalled()
    expect(broadcasts.some((b) => b.event === 'remembering:changed')).toBe(true)
  })

  it('remembering:set refuses a bad budget with parseSpendCap text and does not touch the store', async () => {
    const { handlers, wired } = await buildHarness()
    for (const bad of [0, -1, 10_001, Number.NaN, 'nope', null, undefined]) {
      await expect(handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: bad })).rejects.toThrow(REMEMBER_BUDGET_ERROR)
    }
    expect(wired.store.settings()).toEqual(DEFAULT_REMEMBERING)
    await expect(handlers['remembering:set']('not-an-object')).rejects.toThrow(TypeError)
    await expect(handlers['remembering:set']({ enabled: 'yes', weeklyBudgetUsd: 2 })).rejects.toThrow(TypeError)
  })

  it('remembering:forget deletes a remembered thread through routineEdit.remove and refuses explicit or unknown routines', async () => {
    const chat = makeChat('c1', 'Chat 1')
    const { handlers, routineStore, routineEdit, wired, broadcasts } = await buildHarness({ chats: [chat] })
    await routineStore.put(makeRememberedRoutine('rem1', 'c1'))
    await routineStore.put(makeExplicitWatch('exp1', 'c1'))
    await routineStore.put(makeNewChatRoutine('plain1'))
    await wired.store.hold({ routineId: 'rem1', runId: 'run-1', chatId: 'c1', body: 'News', foundAt: T0 })

    await expect(handlers['remembering:forget']('exp1')).rejects.toThrow(/not a remembered/i)
    await expect(handlers['remembering:forget']('plain1')).rejects.toThrow(/not a remembered/i)
    await expect(handlers['remembering:forget']('missing')).rejects.toThrow(/not a remembered/i)
    await expect(handlers['remembering:forget'](123)).rejects.toThrow(TypeError)
    expect(routineEdit.remove).not.toHaveBeenCalled()

    const after = await handlers['remembering:forget']('rem1')
    expect(routineEdit.remove).toHaveBeenCalledWith('rem1')
    expect(after).toMatchObject({ threads: [], held: 0 })
    expect(broadcasts.some((b) => b.event === 'remembering:changed')).toBe(true)
  })

  it('refuses all remembering:* RPCs when remembering is not wired in HandlerDeps', async () => {
    const h = mergeHandlerAreas([createRememberingHandlers({})])
    await expect(h['remembering:get']()).rejects.toThrow(/remembering/i)
    await expect(h['remembering:set']({ enabled: true, weeklyBudgetUsd: 2 })).rejects.toThrow(/remembering/i)
    await expect(h['remembering:forget']('r1')).rejects.toThrow(/remembering/i)
  })
})

describe('wireRemembering integration', () => {
  it('wires isRoutineChat and isNightShift so the note-taker skips routine and Night Shift chats but reads normal chats', async () => {
    vi.useFakeTimers()
    let nowMs = T0
    const normalChat = makeChat('c-normal', 'Normal chat')
    const routineCreatedChat = makeChat('c-routine-new', 'Morning digest · Jun 10')
    const routineTargetedChat = makeChat('c-routine-target', 'Daily report chat')
    const pastShiftChat = makeChat('c-shift-past', 'Past Night Shift chat')
    const activeShiftChat = makeChat('c-shift-active', 'Active Night Shift chat')

    const calledChats: string[] = []
    const noteCall: RememberingNeeds['noteCall'] = vi.fn(async ({ chatId }) => {
      calledChats.push(chatId)
      return null
    })

    const { wired, routineStore, nightShiftStore } = await buildHarness({
      now: () => nowMs,
      chats: [normalChat, routineCreatedChat, routineTargetedChat, pastShiftChat, activeShiftChat],
      itemsByChat: {
        'c-normal': makeItems('c-normal', nowMs),
        'c-routine-new': makeItems('c-routine-new', nowMs),
        'c-routine-target': makeItems('c-routine-target', nowMs),
        'c-shift-past': makeItems('c-shift-past', nowMs),
        'c-shift-active': makeItems('c-shift-active', nowMs)
      },
      inShiftChatIds: ['c-shift-active'],
      noteCall
    })

    // Normal chat has an explicit watch — watches must NOT mark a chat as a routine chat.
    await routineStore.put(makeExplicitWatch('exp-on-normal', 'c-normal'))

    // Routine that created c-routine-new via a new-chat run.
    await routineStore.put(makeNewChatRoutine('rt-new'))
    await routineStore.addRun({
      id: 'run-new-1',
      routineId: 'rt-new',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c-routine-new',
      messageId: 'm1',
      startedAt: nowMs - 5000,
      endedAt: nowMs - 1000
    })

    // Non-watch routine targeting c-routine-target directly.
    await routineStore.put({
      id: 'rt-target',
      name: 'Targeted routine',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target: { kind: 'chat', chatId: 'c-routine-target' },
      prompt: 'Post update',
      nextRunAt: null,
      createdAt: nowMs - 5000,
      updatedAt: nowMs - 5000
    })

    // Past filed Night Shift whose card ran in c-shift-past.
    await nightShiftStore.put({
      id: 'shift-1',
      startedAt: nowMs - 7_200_000,
      endsAt: nowMs - 3_600_000,
      endedAt: nowMs - 3_600_000,
      budgetUsd: 20,
      limitUsd: 20,
      cards: [
        {
          todoId: 't1',
          startedAt: nowMs - 7_000_000,
          chatIds: ['c-shift-past'],
          attempts: false,
          ciSends: 0,
          nudged: false,
          messageIds: []
        }
      ],
      capHitAt: null,
      reportAt: nowMs - 3_500_000,
      summary: null,
      costUsd: 1
    })

    await wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 2 })

    for (const chatId of ['c-normal', 'c-routine-new', 'c-routine-target', 'c-shift-past', 'c-shift-active']) {
      wired.noteTaker.turnEnded({ chatId, agent: 'helper', outcome: 'ok' })
    }

    nowMs += REMEMBER_IDLE_MS + 1000
    await vi.advanceTimersByTimeAsync(REMEMBER_IDLE_MS + 1000)
    await wired.noteTaker.idle()

    expect(calledChats).toEqual(['c-normal'])
  })

  it('wires runnerDep (overBudget, spent, found) and startup gate.tick()', async () => {
    const chat = makeChat('c1', 'Chat 1')
    const { wired, routineStore, postHeld, recordModerator, broadcasts } = await buildHarness({ chats: [chat] })
    const rem = makeRememberedRoutine('r1', 'c1')
    await routineStore.put(rem)
    await wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 1 })

    expect(await wired.runnerDep.overBudget()).toBe(false)
    wired.runnerDep.spent(0.6)
    expect(await wired.runnerDep.overBudget()).toBe(false)
    expect(recordModerator).not.toHaveBeenCalled()

    const finding: HeldFinding = { routineId: 'r1', runId: 'run-1', chatId: 'c1', body: 'Part two is out.', foundAt: T0 - 1000 }
    await wired.runnerDep.found(finding)
    expect(postHeld).toHaveBeenCalledTimes(1)
    expect(broadcasts.some((b) => b.event === 'remembering:changed')).toBe(true)

    wired.runnerDep.spent(0.5)
    expect(await wired.runnerDep.overBudget()).toBe(true)

    // Pre-restart held finding is ticked on start().
    await wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 5 })
    const c2 = makeChat('c2', 'Chat 2')
    const h2 = await buildHarness({ chats: [c2] })
    await h2.routineStore.put(makeRememberedRoutine('r2', 'c2'))
    await h2.wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 5 })
    await h2.wired.store.hold({ routineId: 'r2', runId: 'run-pre', chatId: 'c2', body: 'Held before restart', foundAt: T0 - 1000 })
    await h2.wired.start()
    expect(h2.postHeld).toHaveBeenCalledTimes(1)
    h2.wired.stop()
  })

  it('forgetChat drops the chat read point and held findings', async () => {
    const { wired } = await buildHarness()
    await wired.store.setReadPoint('c1', 'item-9')
    await wired.store.hold({ routineId: 'r1', runId: 'run-1', chatId: 'c1', body: 'News', foundAt: T0 })
    await wired.forgetChat('c1')
    expect(wired.store.readPoint('c1')).toBeNull()
    expect(wired.store.held()).toEqual([])
  })

  it('serializes overlapping remembering:set off-then-on calls so late pause cannot overwrite resume', async () => {
    const { handlers, routineStore, wired } = await buildHarness()
    await routineStore.put(makeRememberedRoutine('r1', 'c1', { enabled: true }))
    await wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 2 })
    await wired.store.hold({ routineId: 'r1', runId: 'run-1', chatId: 'c1', body: 'News', foundAt: T0 })

    // Stall gate.clear() during the off call so an unserialized on call would resume before off pauses.
    let releaseClear!: () => void
    const clearStarted = new Promise<void>((r) => {
      const origClear = wired.gate.clear.bind(wired.gate)
      vi.spyOn(wired.gate, 'clear').mockImplementationOnce(async () => {
        r()
        await new Promise<void>((done) => {
          releaseClear = done
        })
        return origClear()
      })
    })

    const offPromise = handlers['remembering:set']({ enabled: false, weeklyBudgetUsd: 2 })
    await clearStarted
    const onPromise = handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: 2 })
    releaseClear()
    const [, finalView] = await Promise.all([offPromise, onPromise])

    expect(finalView).toMatchObject({ settings: { enabled: true, weeklyBudgetUsd: 2 } })
    expect((await routineStore.get('r1'))?.enabled).toBe(true)
  })

  it('switching off and back on keeps both delivery gate and note-taker working', async () => {
    vi.useFakeTimers()
    let nowMs = T0
    const chat = makeChat('c1', 'Normal chat')
    const calledChats: string[] = []
    const { handlers, routineStore, postHeld, wired } = await buildHarness({
      now: () => nowMs,
      chats: [chat],
      itemsByChat: { c1: makeItems('c1', nowMs) },
      noteCall: async ({ chatId }) => {
        calledChats.push(chatId)
        return null
      }
    })
    await routineStore.put(makeRememberedRoutine('r1', 'c1'))

    await handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: 2 })
    await handlers['remembering:set']({ enabled: false, weeklyBudgetUsd: 2 })
    await handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: 2 })

    // Gate must still deliver after off -> on (clear(), never stop()).
    await wired.runnerDep.found({ routineId: 'r1', runId: 'run-after', chatId: 'c1', body: 'Update', foundAt: nowMs })
    expect(postHeld).toHaveBeenCalledTimes(1)

    // NoteTaker must still accept turns after stop() -> start().
    wired.noteTaker.turnEnded({ chatId: 'c1', agent: 'helper', outcome: 'ok' })
    nowMs += REMEMBER_IDLE_MS + 1000
    await vi.advanceTimersByTimeAsync(REMEMBER_IDLE_MS + 1000)
    await wired.noteTaker.idle()
    expect(calledChats).toEqual(['c1'])
  })

  it('raising weeklyBudgetUsd while enabled ticks the gate and returns the updated held count', async () => {
    const chat = makeChat('c1', 'Chat 1')
    const { handlers, routineStore, postHeld, wired } = await buildHarness({ chats: [chat] })
    await routineStore.put(makeRememberedRoutine('r1', 'c1'))
    await wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 1 })
    await wired.store.addSpend(1, T0 - 100)

    // Over budget: finding stays held.
    await wired.runnerDep.found({ routineId: 'r1', runId: 'run-held', chatId: 'c1', body: 'News', foundAt: T0 - 50 })
    expect(postHeld).not.toHaveBeenCalled()
    expect(wired.store.held()).toHaveLength(1)

    // Raising the budget releases it before remembering:set resolves.
    const nextView = await handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: 5 })
    expect(postHeld).toHaveBeenCalledTimes(1)
    expect(nextView).toMatchObject({ settings: { enabled: true, weeklyBudgetUsd: 5 }, held: 0 })
  })

  it('switch-on and startup never wait for the note-taker scan, and switch-off aborts remembered probes', async () => {
    const { handlers, wired, abortRemembered } = await buildHarness()
    const never = new Promise<void>(() => {})
    const startSpy = vi.spyOn(wired.noteTaker, 'start').mockReturnValue(never)
    const on = await handlers['remembering:set']({ enabled: true, weeklyBudgetUsd: 2 })
    expect(on).toMatchObject({ settings: { enabled: true } })
    expect(startSpy).toHaveBeenCalledTimes(1)
    await wired.start()
    expect(startSpy).toHaveBeenCalledTimes(2)
    await handlers['remembering:set']({ enabled: false, weeklyBudgetUsd: 2 })
    expect(abortRemembered).toHaveBeenCalledTimes(1)
    expect(wired.admin.enabled()).toBe(false)
    expect(wired.runnerDep.enabled()).toBe(false)
  })

  it('startup starts the note-taker even when the first gate tick throws, logging no text', async () => {
    const { wired } = await buildHarness()
    await wired.store.setSettings({ enabled: true, weeklyBudgetUsd: 2 })
    vi.spyOn(wired.gate, 'tick').mockRejectedValueOnce(new Error('secret finding text'))
    const startSpy = vi.spyOn(wired.noteTaker, 'start').mockResolvedValue()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await wired.start()
    await Promise.resolve()
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(log.mock.calls.flat().join(' ')).not.toContain('secret finding text')
    log.mockRestore()
    wired.stop()
  })

  it('remembering:get takes lastFinding only from changed or done runs', async () => {
    const chat = makeChat('c1', 'Chat 1')
    const { handlers, routineStore } = await buildHarness({ chats: [chat] })
    await routineStore.put(makeRememberedRoutine('r1', 'c1'))
    const run = (id: string, verdict: RoutineRun['verdict'], summary: string, startedAt: number): RoutineRun => ({
      id,
      routineId: 'r1',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c1',
      messageId: null,
      verdict,
      summary,
      startedAt,
      endedAt: startedAt + 10
    })
    await routineStore.addRun(run('a', 'changed', 'Part two announced', T0 - 3000))
    await routineStore.addRun(run('b', 'same', 'Nothing new this week', T0 - 1000))
    const view = (await handlers['remembering:get']()) as { threads: { lastFinding: string | null }[] }
    expect(view.threads[0].lastFinding).toBe('Part two announced')
  })
})
