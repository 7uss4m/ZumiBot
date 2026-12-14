import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_NIGHT_SHIFT, REPORT_GRACE_MS, START_NOW_MS, type NightShiftSettings, type ShiftRecord } from '@zumibot/shared/nightShift'
import type { TodoItem, TodoShift, TodoStatus } from '@zumibot/shared/todos'
import type { ChatMeta } from '@zumibot/shared/types'
import type { ShiftCapRef } from '../../../src/core/caps/spendCaps'
import { MESSAGE_NOT_FOUND, TOO_LATE } from '../../../src/core/workflows/workflowMessages'
import { STRIP_AFTER_MS, UNDO_MS } from '@zumibot/shared/inbox'
import { NIGHT_SHIFT_FILE, NightShiftStore } from '../../../src/core/nightShift/nightShiftStore'
import { NightShift, type NightShiftDeps } from '../../../src/core/nightShift/nightShift'
import { NOT_A_REPO, type ShiftStart, type SubmitVia } from '../../../src/core/todos/taskCards'

const MIN = 60_000
const H = 3_600_000
const TZ = 'Europe/Berlin'
// Berlin is UTC+1 in November, so 01:00 local is 00:00 UTC.
const at = (h: number, mi = 0, d = 29): number => Date.UTC(2026, 10, d, h - 1, mi)

function card(id: string, over: Partial<TodoItem> = {}): TodoItem {
  return {
    id,
    text: `card ${id}`,
    group: null,
    from: { chatId: null, turn: '', itemId: null, label: '', at: 0 },
    addedBy: 'user',
    done: null,
    removed: null,
    last: { action: 'added', by: 'user', at: 0 },
    rev: 1,
    updatedAt: 100,
    priority: 'medium',
    assignee: 'dev',
    folder: '/w',
    ...over
  }
}

interface Timer {
  fn: () => void
  ms: number
  cleared: boolean
}

let store: NightShiftStore
let file: string
let clock: number
let ids: number
let board: TodoItem[]
let calls: string[]
let throwOn: Map<string, Error>
let running: Set<string>
let pendingApprovals: Record<string, number>
let limitWait: boolean
let trippedAgents: Set<string>
let spentUsd: number
let spentRefs: ShiftCapRef[]
let chats: Map<string, ChatMeta>
let resumed: string[]
let filed: ShiftRecord[]
let changes: number
let timers: Timer[]
let logs: string[]
let marks: { id: string; shift: TodoShift | null }[]
let tz: string
let setSeq: number
let itemsFail: boolean
let afterItems: (() => void) | null
let filedFails: boolean
let inVia: boolean[]
let ns: NightShift

const settings = (over: Partial<NightShiftSettings> = {}): NightShiftSettings => ({ ...DEFAULT_NIGHT_SHIFT, enabled: true, ...over })
const find = (id: string): TodoItem => board.find((i) => i.id === id)!
const setStatus = (id: string, status: TodoStatus): void => {
  find(id).status = status
}

let pausedForHub = false
function deps(): NightShiftDeps {
  return {
    store,
    paused: () => pausedForHub,
    items: async () => {
      if (itemsFail) throw new Error('boom')
      const out = board.map((i) => ({ ...i }))
      afterItems?.()
      return out
    },
    work: () =>
      ({
        taskCards: {
          move: async (id: string, status: TodoStatus, o?: { shift?: ShiftStart }) => {
            calls.push(`move ${id} ${status}`)
            const err = throwOn.get(id)
            const i = find(id)
            // The real move marks the card before it starts.
            if (o?.shift) i.shift = o.shift.shift
            if (err) throw err
            const via = o?.shift?.via(1)
            // SpendCaps asks at the turn's start, before this call has returned.
            if (via) inVia.push(ns.isShiftMessage(`c-${id}`, via.messageId))
            calls.push(`via ${id} ${via?.messageId}`)
            i.status = 'todo'
            i.task = { agent: i.assignee!, chatId: `c-${id}`, at: clock, review: null }
          },
          restart: async (id: string, o?: { via?: SubmitVia }) => {
            calls.push(`restart ${id} ${o?.via?.messageId}`)
            const i = find(id)
            i.status = 'todo'
            i.task = { agent: i.assignee!, chatId: `c-${id}-2`, at: clock, review: null }
          }
        },
        attemptSets: {
          start: async (id: string, picks: { agent: string }[], folder: string | null, o?: { viaFor?: (n: number) => SubmitVia }) => {
            calls.push(`attempts ${id} ${picks.map((p) => p.agent).join(',')} ${folder}`)
            const err = throwOn.get(id)
            if (err) throw err
            const i = find(id)
            const n = ++setSeq
            i.status = 'progress'
            i.attempts = {
              id: `set${n}-${id}`,
              at: clock,
              base: null,
              folder: folder ?? '',
              prompt: '',
              attempts: picks.map((p, k) => ({ n: k + 1, agent: p.agent, engine: 'claude' as never, chatId: `a${n}-${id}-${k + 1}` }))
            }
            for (let k = 1; k <= picks.length; k++) {
              const via = o?.viaFor?.(k)
              if (via) inVia.push(ns.isShiftMessage(`a${n}-${id}-${k}`, via.messageId))
              calls.push(`via ${id} ${via?.messageId}`)
            }
            return { started: picks.length, problems: [] }
          },
          cancel: async (id: string) => {
            calls.push(`cancel ${id}`)
            const i = find(id)
            delete i.attempts
            i.status = 'new'
          }
        }
      }) as never,
    markShift: async (id, s) => {
      marks.push({ id, shift: s })
      const i = find(id)
      if (s) i.shift = s
      else delete i.shift
    },
    chat: async (id) => chats.get(id) ?? null,
    isRunning: (id) => running.has(id),
    pending: () => pendingApprovals,
    anyLimitWait: async () => limitWait,
    tripped: async (agents) => new Set(agents.filter((a) => trippedAgents.has(a))),
    givable: async () => new Set(['dev', 'qa', 'ops']),
    spent: (ref) => {
      spentRefs.push(ref)
      return spentUsd
    },
    resume: async (id) => {
      resumed.push(id)
    },
    prs: {} as never, // the PR steps have their own test file
    watch: () => {},
    submit: async () => {},
    timeZone: async () => tz,
    filed: (r) => {
      filed.push(r)
      if (filedFails) throw new Error('listener down')
    },
    changed: () => {
      changes++
    },
    now: () => clock,
    newId: () => `id${++ids}`,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      timers.push(t)
      return {
        clear: () => {
          t.cleared = true
        }
      }
    },
    log: (what, e) => logs.push(`${what} ${e instanceof Error ? e.message : String(e)}`)
  }
}

const make = (): NightShift => new NightShift(deps())
const started = (): string[] => calls.filter((c) => c.startsWith('move ')).map((c) => c.split(' ')[1])
const live = (): Timer | undefined => timers.filter((t) => !t.cleared).at(-1)

beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), 'nightshift-svc-')), NIGHT_SHIFT_FILE)
  store = new NightShiftStore(file)
  await store.load()
  await store.saveSettings(settings())
  clock = at(1)
  ids = 0
  board = []
  calls = []
  throwOn = new Map()
  running = new Set()
  pendingApprovals = {}
  limitWait = false
  trippedAgents = new Set()
  spentUsd = 0
  spentRefs = []
  chats = new Map()
  resumed = []
  filed = []
  changes = 0
  timers = []
  logs = []
  marks = []
  tz = TZ
  setSeq = 0
  itemsFail = false
  afterItems = null
  filedFails = false
  inVia = []
  pausedForHub = false
  ns = make()
})

describe('opening and starting', () => {
  it('opens at the window start and starts the two highest-priority cards with maxAtOnce 2', async () => {
    board = [
      card('low', { priority: 'low' }),
      card('urgent', { priority: 'urgent' }),
      card('high', { priority: 'high' }),
      card('medium', { priority: 'medium' })
    ]
    clock = at(0, 30)
    await ns.tick()
    expect(store.open()).toBeNull()
    expect(calls).toEqual([])

    clock = at(1)
    await ns.tick()
    const open = store.open()!
    expect(open).toMatchObject({
      startedAt: at(1),
      endsAt: at(7),
      endedAt: null,
      budgetUsd: 20,
      limitUsd: 20,
      capHitAt: null,
      reportAt: null
    })
    expect(started()).toEqual(['urgent', 'high'])
    expect(open.cards.map((c) => c.todoId)).toEqual(['urgent', 'high'])
    expect(open.cards[0]).toMatchObject({ startedAt: at(1), chatIds: ['c-urgent'], attempts: false, ciSends: 0, nudged: false })
    expect(open.cards[0].messageIds).toHaveLength(1)
    expect(calls).toContain(`via urgent ${open.cards[0].messageIds[0]}`)
    expect(find('urgent').shift).toEqual({ id: open.id, at: at(1) })
    expect(changes).toBeGreaterThan(0)
  })

  it('does not open when disabled or on a night that is not chosen', async () => {
    board = [card('a')]
    await store.saveSettings(settings({ enabled: false }))
    await ns.tick()
    expect(store.open()).toBeNull()
    // 29 Nov 2026 is a Sunday (0); only Monday is chosen.
    await store.saveSettings(settings({ nights: [1] }))
    await ns.tick()
    expect(store.open()).toBeNull()
    expect(calls).toEqual([])
  })

  it("opens no shift and starts no card while the board is the hub's; an open one still closes", async () => {
    board = [card('a', { priority: 'high' }), card('b', { priority: 'high' })]
    pausedForHub = true
    await ns.tick()
    expect(store.open()).toBeNull()
    expect(await ns.awake()).toBe(false)
    pausedForHub = false
    await ns.tick()
    expect(started()).toEqual(['a', 'b'])
    setStatus('a', 'review')
    pausedForHub = true
    board.push(card('c', { priority: 'urgent' }))
    await ns.tick()
    expect(started()).toEqual(['a', 'b'])
    expect(await ns.awake()).toBe(true) // still open here
    clock = at(7)
    await ns.tick()
    expect(store.open()).toBeNull()
  })

  it('does not open a second shift in the window a closed one already used', async () => {
    board = [card('a')]
    await ns.tick()
    await ns.stopShift()
    expect(store.open()).toBeNull()
    clock = at(2)
    await ns.tick()
    expect(store.open()).toBeNull()
    expect(store.shifts()).toHaveLength(1)
  })

  it('starts the next card when a slot frees (card moves to In review)', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' }), card('c', { priority: 'medium' })]
    await ns.tick()
    expect(started()).toEqual(['a', 'b'])
    running.add('c-a').add('c-b')
    setStatus('a', 'progress')
    setStatus('b', 'progress')
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a', 'b'])
    setStatus('a', 'review')
    running.delete('c-a')
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a', 'b', 'c'])
  })

  it('a chat waiting on an approval frees its slot', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' }), card('c', { priority: 'medium' })]
    await ns.tick()
    running.add('c-a').add('c-b')
    setStatus('a', 'progress')
    setStatus('b', 'progress')
    pendingApprovals = { 'c-a': 1 }
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a', 'b', 'c'])
  })

  it('starts nothing while any chat has a usage-limit wait', async () => {
    board = [card('a')]
    limitWait = true
    await ns.tick()
    expect(store.open()).not.toBeNull()
    expect(calls).toEqual([])
    limitWait = false
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a'])
  })

  it('starts nothing once capped; allowMore lets it go on and resumes the chats the shift cap paused', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' }), card('c', { priority: 'medium' })]
    await store.saveSettings(settings({ maxAtOnce: 1 }))
    await ns.tick()
    expect(started()).toEqual(['a'])
    const open = store.open()!
    // The cap lands: the caps tell the shift, and the chat is paused with the shift cap.
    await ns.capHit(open.id, 20.5)
    expect(store.open()!.capHitAt).toBe(clock)
    chats.set('c-a', {
      id: 'c-a',
      pause: 'paused',
      pauseCap: { scope: { kind: 'shift', shiftId: open.id }, label: 'Night Shift', spentUsd: 20.5, limitUsd: 20, capUsd: 20 }
    } as unknown as ChatMeta)
    // another cap's pause is left to its own Resume
    chats.set('c-x', { id: 'c-x', pause: 'paused', pauseCap: { scope: { kind: 'agent', agent: 'dev', day: 'd' } } } as unknown as ChatMeta)
    store.open()!.cards[0].chatIds.push('c-x')
    setStatus('a', 'review')
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a'])

    spentUsd = 20.5
    await ns.allowMore()
    const after = store.open()!
    expect(after.limitUsd).toBe(40.5)
    expect(after.capHitAt).toBeNull()
    expect(after.budgetUsd).toBe(20)
    expect(resumed).toEqual(['c-a'])
    clock += MIN
    spentUsd = 21
    await ns.tick()
    expect(started()).toEqual(['a', 'b'])
  })

  it('stops starting once the spend is at the limit even before the caps report it', async () => {
    board = [card('a')]
    spentUsd = 20
    await ns.tick()
    expect(calls).toEqual([])
  })

  it('raise lifts the limit and clears the cap mark, so starts go on', async () => {
    board = [card('a')]
    await ns.tick()
    const id = store.open()!.id
    await ns.capHit(id, 20)
    await ns.raise(id, 30)
    expect(store.open()).toMatchObject({ limitUsd: 30, capHitAt: null })
    await ns.raise(id, 25)
    expect(store.open()!.limitUsd).toBe(30)
  })

  it('an attempt card of 3 takes 3 slots and records its chats and messages', async () => {
    board = [
      card('set', { priority: 'urgent', assignee: undefined, nightAttempts: { agents: ['dev', 'qa', 'ops'], folder: '/w' } }),
      card('t', { priority: 'low' })
    ]
    await store.saveSettings(settings({ maxAtOnce: 4 }))
    await ns.tick()
    expect(calls.filter((c) => c.startsWith('attempts'))).toEqual(['attempts set dev,qa,ops /w'])
    expect(started()).toEqual(['t'])
    const rec = store.open()!
    expect(rec.cards[0]).toMatchObject({ todoId: 'set', attempts: true, chatIds: ['a1-set-1', 'a1-set-2', 'a1-set-3'] })
    expect(rec.cards[0].messageIds).toHaveLength(3)
    expect(find('set').shift).toEqual({ id: rec.id, at: clock })
    expect(marks.at(0)).toEqual({ id: 'set', shift: { id: rec.id, at: clock } })
  })

  it('waits when fewer slots are free than the set needs, and does not skip it for a lower card', async () => {
    board = [
      card('first', { priority: 'urgent' }),
      card('set', { priority: 'high', assignee: undefined, nightAttempts: { agents: ['dev', 'qa', 'ops'], folder: '/w' } }),
      card('later', { priority: 'low' })
    ]
    await store.saveSettings(settings({ maxAtOnce: 3 }))
    await ns.tick()
    // first takes 1, the set needs 3 of the remaining 2: it waits and later does not jump the line
    expect(started()).toEqual(['first'])
    expect(calls.some((c) => c.startsWith('attempts'))).toBe(false)
    setStatus('first', 'progress')
    running.add('c-first')
    clock += MIN
    await ns.tick()
    expect(calls.some((c) => c.startsWith('attempts'))).toBe(false)
    setStatus('first', 'review')
    running.delete('c-first')
    clock += MIN
    await ns.tick()
    expect(calls.filter((c) => c.startsWith('attempts'))).toHaveLength(1)
  })

  it('a set of 3 with maxAtOnce 2 starts only when nothing else of the shift runs', async () => {
    board = [
      card('first', { priority: 'urgent' }),
      card('set', { priority: 'high', assignee: undefined, nightAttempts: { agents: ['dev', 'qa', 'ops'], folder: '/w' } })
    ]
    await ns.tick()
    expect(started()).toEqual(['first'])
    expect(calls.some((c) => c.startsWith('attempts'))).toBe(false)
    setStatus('first', 'progress')
    running.add('c-first')
    clock += MIN
    await ns.tick()
    expect(calls.some((c) => c.startsWith('attempts'))).toBe(false)
    running.delete('c-first')
    setStatus('first', 'review')
    clock += MIN
    await ns.tick()
    expect(calls.filter((c) => c.startsWith('attempts'))).toEqual(['attempts set dev,qa,ops /w'])
    // and it takes every slot while it runs
    board.push(card('next', { priority: 'low' }))
    running.add('a1-set-1').add('a1-set-2').add('a1-set-3')
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['first'])
  })

  it('a card that failed back to New is not picked again this shift', async () => {
    board = [card('a', { priority: 'urgent' })]
    await ns.tick()
    expect(started()).toEqual(['a'])
    setStatus('a', 'new')
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a'])
  })

  it('a card moved by hand mid-shift is not picked again', async () => {
    board = [card('a', { priority: 'urgent' })]
    await ns.tick()
    // the user drags it to Done and back to New by hand: the mark clears, the shift still remembers it
    setStatus('a', 'new')
    delete find('a').shift
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a'])
  })

  it('a start that throws NOT_A_REPO records skipped with that sentence, clears the mark and starts the next card', async () => {
    board = [card('bad', { priority: 'urgent' }), card('ok', { priority: 'high' })]
    throwOn.set('bad', new Error(NOT_A_REPO))
    await ns.tick()
    const rec = store.open()!
    expect(rec.cards.map((c) => [c.todoId, c.skipped])).toEqual([
      ['bad', NOT_A_REPO],
      ['ok', undefined]
    ])
    expect(rec.cards[0].chatIds).toEqual([])
    expect(marks).toContainEqual({ id: 'bad', shift: null })
    expect(find('bad').shift).toBeUndefined()
    expect(started()).toEqual(['bad', 'ok'])
    // a skipped card is not tried again, and does not take a slot
    clock += MIN
    await ns.tick()
    expect(calls.filter((c) => c === 'move bad todo')).toHaveLength(1)
  })

  it('an attempt start that throws records skipped too', async () => {
    board = [card('set', { assignee: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })]
    throwOn.set('set', new Error('Folder not found'))
    await ns.tick()
    expect(store.open()!.cards[0]).toMatchObject({ todoId: 'set', skipped: 'Folder not found', chatIds: [] })
    expect(marks).toContainEqual({ id: 'set', shift: null })
  })

  it('skips an agent whose day is tripped', async () => {
    board = [card('a', { priority: 'urgent', assignee: 'qa' }), card('b', { priority: 'high' })]
    trippedAgents.add('qa')
    await ns.tick()
    expect(started()).toEqual(['b'])
  })
})

describe('closing and filing', () => {
  it('closes at endsAt, starts nothing after, and files when the chats are idle', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' }), card('c', { priority: 'medium' })]
    await store.saveSettings(settings({ maxAtOnce: 2 }))
    await ns.tick()
    setStatus('a', 'review')
    setStatus('b', 'review')
    clock = at(7, 0)
    await ns.tick()
    const rec = store.shifts()[0]
    expect(rec.endedAt).toBe(at(7))
    expect(started()).toEqual(['a', 'b'])
    expect(rec.reportAt).toBe(at(7))
    expect(rec.summary).toMatchObject({ review: 2, notStarted: 1 })
    expect(filed.map((r) => r.id)).toEqual([rec.id])
    expect(store.open()).toBeNull()
  })

  it('files 30 min after the end if a chat still runs', async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'progress')
    running.add('c-a')
    clock = at(7, 0)
    await ns.tick()
    expect(store.shifts()[0]).toMatchObject({ endedAt: at(7), reportAt: null })
    // waiting on idle: ticks keep coming every 60 s
    expect(live()!.ms).toBe(60_000)
    clock = at(7, 29)
    await ns.tick()
    expect(filed).toEqual([])
    clock = at(7, 0) + REPORT_GRACE_MS
    await ns.tick()
    expect(store.shifts()[0].reportAt).toBe(clock)
    expect(store.shifts()[0].summary).toMatchObject({ running: 1 })
    expect(filed).toHaveLength(1)
  })

  it('files once the running chat is only waiting on an approval', async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'progress')
    running.add('c-a')
    clock = at(7, 0)
    await ns.tick()
    expect(filed).toEqual([])
    pendingApprovals = { 'c-a': 2 }
    clock = at(7, 1)
    await ns.tick()
    expect(filed).toHaveLength(1)
    expect(store.shifts()[0].summary).toMatchObject({ approval: 1, running: 0 })
  })

  it('stopShift files at once, even with a chat running', async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'progress')
    running.add('c-a')
    clock = at(3)
    await ns.stopShift()
    const rec = store.shifts()[0]
    expect(rec).toMatchObject({ endedAt: at(3), reportAt: at(3) })
    expect(rec.summary).toMatchObject({ running: 1 })
    expect(store.open()).toBeNull()
    expect(filed).toHaveLength(1)
  })

  it('stopShift with no shift open does nothing', async () => {
    await ns.stopShift()
    expect(store.shifts()).toEqual([])
  })

  it('a shift with nothing recorded files no report; one whose cards were all skipped files one', async () => {
    board = []
    await ns.tick()
    expect(store.open()).not.toBeNull()
    clock = at(7)
    await ns.tick()
    expect(store.shifts()[0]).toMatchObject({ endedAt: at(7), reportAt: null })
    expect(filed).toEqual([])
    // nothing waits on it: the timer is back to the next window
    expect(live()!.ms).not.toBe(60_000)
    // a shift whose every card was skipped has something to say: they could not start
    board = [card('bad')]
    throwOn.set('bad', new Error(NOT_A_REPO))
    clock = at(1, 0, 30)
    await ns.tick()
    await ns.stopShift()
    expect(filed).toHaveLength(1)
    expect(store.shifts()[0].summary).toMatchObject({ skipped: 1, review: 0, failed: 0 })
    expect(store.shifts()[0].reportAt).not.toBeNull()
  })

  it('an all-skipped shift that ends by the clock files too, and is not left waiting', async () => {
    board = [card('bad')]
    throwOn.set('bad', new Error(NOT_A_REPO))
    await ns.tick()
    clock = at(7)
    await ns.tick()
    expect(filed).toHaveLength(1)
    expect(store.shifts()[0].summary).toMatchObject({ skipped: 1 })
  })

  it('a cap-paused chat counts as paused, not ready; a usage-limit wait as waiting, not failed', async () => {
    board = [card('cap', { priority: 'urgent' }), card('wait', { priority: 'high' }), card('ok', { priority: 'medium' })]
    board.forEach((i, k) => (i.updatedAt = 100 + k))
    await store.saveSettings(settings({ maxAtOnce: 5 }))
    await ns.tick()
    // a cap pause ends the run as a good one: the card is In review
    setStatus('cap', 'review')
    chats.set('c-cap', { id: 'c-cap', pause: 'paused' } as ChatMeta)
    // a usage-limit wait ends it as a failed one: the card went back to New
    setStatus('wait', 'new')
    chats.set('c-wait', { id: 'c-wait', resume: { at: at(9), after: 'm', waits: 1 } } as ChatMeta)
    setStatus('ok', 'review')
    clock = at(2)
    await ns.stopShift()
    expect(store.shifts()[0].summary).toMatchObject({ review: 1, paused: 1, waiting: 1, failed: 0 })
  })

  it("only the card's current chats count: an older try's pause is not the card's", async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'review')
    find('a').task = { agent: 'dev', chatId: 'c-a-2', at: clock, review: null }
    chats.set('c-a', { id: 'c-a', pause: 'paused' } as ChatMeta)
    clock = at(2)
    await ns.stopShift()
    expect(store.shifts()[0].summary).toMatchObject({ review: 1, paused: 0 })
  })

  it('the summary counts review, blocked, approval, failed, running, skipped and notStarted; costUsd is spent()', async () => {
    board = [
      card('review', { priority: 'urgent' }),
      card('blocked', { priority: 'urgent' }),
      card('approval', { priority: 'high' }),
      card('failed', { priority: 'high' }),
      card('skipped', { priority: 'medium' }),
      card('running', { priority: 'medium' }),
      card('later', { priority: 'low' })
    ]
    board.forEach((i, k) => (i.updatedAt = 100 + k))
    throwOn.set('skipped', new Error(NOT_A_REPO))
    await store.saveSettings(settings({ maxAtOnce: 5 }))
    await ns.tick()
    expect(started()).toEqual(['review', 'blocked', 'approval', 'failed', 'skipped', 'running'])
    setStatus('review', 'review')
    setStatus('blocked', 'blocked')
    setStatus('approval', 'progress')
    running.add('c-approval')
    pendingApprovals = { 'c-approval': 1 }
    setStatus('failed', 'new')
    setStatus('running', 'progress')
    running.add('c-running')
    spentUsd = 12.5
    clock = at(2)
    await ns.stopShift()
    const rec = store.shifts()[0]
    expect(rec.summary).toEqual({
      review: 1,
      done: 0,
      blocked: 1,
      approval: 1,
      failed: 1,
      running: 1,
      attempts: 0,
      skipped: 1,
      notStarted: 1,
      paused: 0,
      waiting: 0
    })
    expect(rec.costUsd).toBe(12.5)
    expect(spentRefs.at(-1)!.shiftId).toBe(rec.id)
    expect(spentRefs.at(-1)!.chatIds).toEqual(new Set(['c-review', 'c-blocked', 'c-approval', 'c-failed', 'c-running']))
    expect(filed[0].costUsd).toBe(12.5)
  })

  it('an attempt set ready to compare counts as attempts', async () => {
    board = [card('set', { assignee: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })]
    await ns.tick()
    clock = at(2)
    await ns.stopShift()
    expect(store.shifts()[0].summary).toMatchObject({ attempts: 1 })
  })
})

describe('restart', () => {
  it('resumes the same shift mid-window and never restarts its cards', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' })]
    await ns.tick()
    const id = store.open()!.id
    const before = calls.length
    // the server restarts: the interrupted chats are stopped, their cards back in New
    setStatus('a', 'new')
    setStatus('b', 'new')
    ns.stop()
    clock = at(3)
    const again = make()
    await again.start()
    expect(store.open()!.id).toBe(id)
    expect(calls).toHaveLength(before)
    expect(live()!.ms).toBe(60_000)
    expect(store.shifts()).toHaveLength(1)
  })

  it('closes and files an open shift past its endsAt', async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'review')
    ns.stop()
    clock = at(9)
    const again = make()
    await again.start()
    const rec = store.shifts()[0]
    expect(rec).toMatchObject({ endedAt: at(7), reportAt: at(9) })
    expect(rec.summary).toMatchObject({ review: 1 })
    expect(filed).toHaveLength(1)
    expect(store.open()).toBeNull()
  })

  it('opens a shift at start() when the server comes up inside a window with none open', async () => {
    board = [card('a')]
    clock = at(3)
    await ns.start()
    expect(store.open()).not.toBeNull()
    expect(started()).toEqual(['a'])
  })
})

describe('saving and Start now', () => {
  it('saving enabled:false closes the open shift; endsAt stays', async () => {
    board = [card('a')]
    await ns.tick()
    const open = store.open()!
    setStatus('a', 'review')
    clock = at(2)
    const saved = await ns.save(settings({ enabled: false }))
    expect(saved.enabled).toBe(false)
    expect(store.settings().enabled).toBe(false)
    const rec = store.get(open.id)!
    expect(rec).toMatchObject({ endedAt: at(2), endsAt: at(7), budgetUsd: 20 })
    // filed by the normal rule: the chats are idle
    expect(rec.reportAt).toBe(at(2))
    expect(store.open()).toBeNull()
  })

  it('a lower maxAtOnce stops new starts; the open record keeps endsAt and budgetUsd', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' }), card('c', { priority: 'medium' })]
    await ns.tick()
    running.add('c-a').add('c-b')
    setStatus('a', 'progress')
    setStatus('b', 'progress')
    await ns.save(settings({ maxAtOnce: 1, budgetUsd: 99, start: '02:00', end: '05:00' }))
    setStatus('a', 'review')
    running.delete('c-a')
    clock += MIN
    await ns.tick()
    // one of two still holds the single slot
    expect(started()).toEqual(['a', 'b'])
    expect(store.open()).toMatchObject({ endsAt: at(7), budgetUsd: 20, limitUsd: 20 })
    setStatus('b', 'review')
    running.delete('c-b')
    clock += MIN
    await ns.tick()
    expect(started()).toEqual(['a', 'b', 'c'])
  })

  it('rejects invalid settings', async () => {
    await expect(ns.save({ ...DEFAULT_NIGHT_SHIFT, maxAtOnce: 0 })).rejects.toThrow(/At once/)
  })

  it('saving enabled:true inside the window opens a shift', async () => {
    await store.saveSettings(settings({ enabled: false }))
    board = [card('a')]
    clock = at(2)
    await ns.save(settings({ enabled: true }))
    expect(store.open()).not.toBeNull()
    expect(started()).toEqual(['a'])
  })

  it('startNow with no window ends 6 h later', async () => {
    await store.saveSettings(settings({ enabled: false }))
    board = [card('a')]
    clock = at(15)
    const rec = await ns.startNow()
    expect(rec).toMatchObject({ startedAt: at(15), endsAt: at(15) + START_NOW_MS, endedAt: null })
    expect(started()).toEqual(['a'])
    expect(store.open()!.id).toBe(rec.id)
    await expect(ns.startNow()).rejects.toThrow('already running')
  })

  it('records how a shift started: the window or Start now', async () => {
    board = [card('a')]
    await ns.tick()
    expect(store.shifts()[0].startedBy).toBe('window')
    await ns.stopShift()
    clock = at(15)
    const rec = await ns.startNow()
    expect(store.get(rec.id)!.startedBy).toBe('now')
  })

  it('startNow inside a window ends at its end, and before one at the next window end', async () => {
    clock = at(3)
    expect((await ns.startNow()).endsAt).toBe(at(7))
    await ns.stopShift()
    clock = at(15)
    expect((await ns.startNow()).endsAt).toBe(at(7, 0, 30))
  })

  it('a start-now shift runs to its end while Night Shift is off', async () => {
    await store.saveSettings(settings({ enabled: false }))
    board = [card('a')]
    clock = at(15)
    await ns.startNow()
    clock = at(16)
    await ns.tick()
    expect(store.open()).not.toBeNull()
    clock = at(15) + START_NOW_MS
    await ns.tick()
    expect(store.open()).toBeNull()
  })
})

describe('starting a card the board moved meanwhile', () => {
  it('skips silently a card that is no longer New when its turn comes, and goes on with the next', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' })]
    let n = 0
    // The queue is read from the first items() call; the user moves the card before the start's own re-read.
    afterItems = () => {
      if (++n === 1) setStatus('a', 'progress')
    }
    await ns.tick()
    expect(started()).toEqual(['b'])
    expect(store.open()!.cards.map((c) => c.todoId)).toEqual(['b'])
    expect(find('a').shift).toBeUndefined()
  })

  it('skips a card ticked Done meanwhile', async () => {
    board = [card('a')]
    let n = 0
    afterItems = () => {
      if (++n === 1) find('a').done = { at: 1, by: 'user' }
    }
    await ns.tick()
    expect(started()).toEqual([])
    expect(store.open()!.cards).toEqual([])
  })
})

describe('retry', () => {
  it('restarts a task card in a new chat, keeping shift and recording the message', async () => {
    board = [card('a')]
    await ns.tick()
    const open = store.open()!
    setStatus('a', 'new')
    clock = at(8)
    await ns.retry('a')
    const msg = store.get(open.id)!.cards[0].messageIds.at(-1)!
    expect(calls).toContain(`restart a ${msg}`)
    expect(find('a').shift).toEqual({ id: open.id, at: at(1) })
    expect(store.get(open.id)!.cards[0].chatIds).toEqual(['c-a', 'c-a-2'])
    // it takes no slot of the shift
    expect(started()).toEqual(['a'])
  })

  it('refuses a task card whose chat is still running', async () => {
    board = [card('a')]
    await ns.tick()
    running.add('c-a')
    await expect(ns.retry('a')).rejects.toThrow('Still running')
    expect(calls.some((c) => c.startsWith('restart'))).toBe(false)
  })

  it('reruns an attempt card as a new set with the same picks, keeping shift', async () => {
    board = [card('set', { assignee: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })]
    await ns.tick()
    const open = store.open()!
    clock = at(8)
    await ns.retry('set')
    expect(calls).toContain('cancel set')
    expect(calls.filter((c) => c.startsWith('attempts set'))).toEqual(['attempts set dev,qa /w', 'attempts set dev,qa /w'])
    expect(find('set').shift).toEqual({ id: open.id, at: at(1) })
    const sc = store.get(open.id)!.cards[0]
    expect(sc.chatIds).toEqual(['a1-set-1', 'a1-set-2', 'a2-set-1', 'a2-set-2'])
    expect(sc.messageIds).toHaveLength(4)
  })

  it('refuses an unknown card', async () => {
    await expect(ns.retry('nope')).rejects.toThrow('Card not found')
  })

  it('refuses a task card whose chat is paused or waits on a usage limit, starting nothing', async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'new')
    chats.set('c-a', { id: 'c-a', pause: 'paused' } as ChatMeta)
    await expect(ns.retry('a')).rejects.toThrow('Waiting to resume')
    chats.set('c-a', { id: 'c-a', resume: { at: at(9), after: 'm', waits: 1 } } as ChatMeta)
    await expect(ns.retry('a')).rejects.toThrow('Waiting to resume')
    expect(calls.some((c) => c.startsWith('restart'))).toBe(false)
    // once the chat is free again, Retry works
    chats.delete('c-a')
    await ns.retry('a')
    expect(calls.some((c) => c.startsWith('restart'))).toBe(true)
  })

  it('refuses an attempt card when any attempt chat is paused or waiting', async () => {
    board = [card('set', { assignee: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })]
    await ns.tick()
    chats.set('a1-set-2', { id: 'a1-set-2', resume: { at: at(9), after: 'm', waits: 1 } } as ChatMeta)
    await expect(ns.retry('set')).rejects.toThrow('Waiting to resume')
    expect(calls).not.toContain('cancel set')
  })
})

describe('the loop, the view and the caps hooks', () => {
  it('arms one timer: the next window start while idle, every 60 s while a shift is open', async () => {
    clock = at(18)
    await ns.start()
    expect(live()!.ms).toBe(at(1, 0, 30) - at(18))
    clock = at(1, 0, 30)
    live()!.fn()
    await ns.tick()
    expect(store.open()).not.toBeNull()
    expect(live()!.ms).toBe(60_000)
    // one timer at a time
    expect(timers.filter((t) => !t.cleared)).toHaveLength(1)
  })

  it('arms nothing when disabled and idle, and stop() clears the timer', async () => {
    await store.saveSettings(settings({ enabled: false }))
    clock = at(18)
    await ns.start()
    expect(live()).toBeUndefined()
    await ns.save(settings())
    expect(live()).toBeDefined()
    ns.stop()
    expect(live()).toBeUndefined()
  })

  it('a due timer runs a tick', async () => {
    board = [card('a')]
    clock = at(0, 59)
    await ns.start()
    clock = at(1)
    live()!.fn()
    await ns.tick() // queued behind the timer's own tick
    expect(started()).toEqual(['a'])
  })

  describe('inShift', () => {
    it('is true for a card chat of the open shift', async () => {
      board = [card('a')]
      await ns.tick()
      expect(store.open()).not.toBeNull()
      expect(ns.inShift('c-a')).toBe(true)
      expect(ns.inShift('other')).toBe(false)
    })

    it('is true for a chat of an ended, unfiled shift', async () => {
      board = [card('a')]
      await ns.tick()
      running.add('c-a') // keeps the report waiting
      clock = at(7)
      await ns.tick()
      expect(store.open()).toBeNull()
      expect(store.shifts()[0].reportAt).toBeNull()
      expect(ns.inShift('c-a')).toBe(true)
    })

    it('is false once the report is filed', async () => {
      board = [card('a')]
      await ns.tick()
      clock = at(7)
      await ns.tick()
      expect(store.shifts()[0].reportAt).not.toBeNull()
      expect(ns.inShift('c-a')).toBe(false)
    })

    it('covers the chats of every unfiled shift, and not those of a filed one', async () => {
      board = [card('a')]
      await ns.tick()
      const tpl = store.shifts()[0]
      const rec = (id: string, chatId: string, reportAt: number | null): ShiftRecord => ({
        ...tpl,
        id,
        endedAt: at(7),
        reportAt,
        cards: [{ todoId: id, startedAt: at(1), chatIds: [chatId], attempts: false, ciSends: 0, nudged: false, messageIds: [] }]
      })
      await store.put(rec('s1', 'c-1', null))
      await store.put(rec('s2', 'c-2', null))
      await store.put(rec('s3', 'c-3', at(8)))
      expect(ns.inShift('c-1')).toBe(true)
      expect(ns.inShift('c-2')).toBe(true)
      expect(ns.inShift('c-3')).toBe(false)
    })

    it('is true from the first send, before the card stores its chat ids', async () => {
      board = [card('a')]
      const during: boolean[] = []
      ns = new NightShift({
        ...deps(),
        work: () =>
          ({
            taskCards: {
              move: async (id: string, _s: TodoStatus, o?: { shift?: ShiftStart }) => {
                const i = find(id)
                if (o?.shift) i.shift = o.shift.shift
                const via = o?.shift?.via(1)
                // The turn starts (SpendCaps asks) and ends before the start call returns and chatIds is stored.
                ns.isShiftMessage(`c-${id}`, via!.messageId)
                during.push(ns.inShift(`c-${id}`))
                i.status = 'todo'
                i.task = { agent: i.assignee!, chatId: `c-${id}`, at: clock, review: null }
              }
            }
          }) as never
      })
      await ns.tick()
      expect(during).toEqual([true])
      expect(ns.inShift('c-zzz')).toBe(false)
    })
  })

  it('refOf is the open shift for its chats and null otherwise; isShiftMessage matches its messages', async () => {
    board = [card('a'), card('b')]
    await ns.tick()
    const open = store.open()!
    const ref = ns.refOf('c-a')!
    expect(ref).toEqual({
      shiftId: open.id,
      startedAt: at(1),
      chatIds: new Set(['c-a', 'c-b']),
      budgetUsd: 20,
      limitUsd: 20,
      capped: false
    })
    expect(ns.refOf('other')).toBeNull()
    const m = open.cards[0].messageIds[0]
    expect(ns.isShiftMessage('c-a', m)).toBe(true)
    // ids are unique, so the chat does not matter
    expect(ns.isShiftMessage('c-b', m)).toBe(true)
    expect(ns.isShiftMessage('c-a', 'nope')).toBe(false)
    await ns.capHit(open.id, 21)
    expect(ns.refOf('c-a')!.capped).toBe(true)
    clock = at(7)
    await ns.tick()
    expect(ns.refOf('c-a')).toBeNull()
    expect(ns.isShiftMessage('c-a', m)).toBe(false)
  })

  it('view reports the settings, the queue, the spend and the next start', async () => {
    board = [card('lo', { priority: 'low' }), card('hi', { priority: 'urgent' }), card('none', { priority: undefined })]
    clock = at(18)
    expect(await ns.view()).toEqual({ settings: settings(), active: null, queue: ['hi', 'lo'], spentUsd: null, nextStart: at(1, 0, 30) })
    clock = at(1)
    await ns.tick()
    spentUsd = 4.1
    board.push(card('mid', { priority: 'medium' }))
    const v = await ns.view()
    expect(v.active!.id).toBe(store.open()!.id)
    expect(v.queue).toEqual(['mid'])
    expect(v.spentUsd).toBe(4.1)
  })

  it('awake is true from six hours before the window and while a shift is open or waits to file', async () => {
    clock = at(10)
    expect(await ns.awake()).toBe(false)
    clock = at(19)
    expect(await ns.awake()).toBe(true)
    await store.saveSettings(settings({ enabled: false }))
    expect(await ns.awake()).toBe(false)
    board = [card('a')]
    clock = at(15)
    await ns.startNow()
    expect(await ns.awake()).toBe(true)
    setStatus('a', 'progress')
    running.add('c-a')
    clock = at(15) + START_NOW_MS
    await ns.tick()
    expect(store.open()).toBeNull()
    expect(await ns.awake()).toBe(true)
  })

  it('a turn end of a shift chat runs a tick', async () => {
    board = [card('a', { priority: 'urgent' }), card('b', { priority: 'high' }), card('c', { priority: 'medium' })]
    await ns.tick()
    running.add('c-a').add('c-b')
    setStatus('a', 'progress')
    setStatus('b', 'progress')
    setStatus('a', 'review')
    running.delete('c-a')
    ns.turnEnded({ chatId: 'c-a', agent: 'dev', outcome: 'ok' })
    await ns.tick()
    expect(started()).toEqual(['a', 'b', 'c'])
    // a chat outside the shift is ignored
    const n = calls.length
    ns.turnEnded({ chatId: 'zzz', agent: 'dev', outcome: 'ok' })
    await ns.tick()
    expect(calls).toHaveLength(n)
  })

  it("a shift's message is known as the shift's from the moment it is made, before the start returns", async () => {
    board = [card('a'), card('set', { assignee: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })]
    await store.saveSettings(settings({ maxAtOnce: 5 }))
    await ns.tick()
    expect(inVia).toEqual([true, true, true])
    // a message of nobody's shift is not
    expect(ns.isShiftMessage('c-a', 'other')).toBe(false)
    // and the ids are forgotten once the shift closes
    clock = at(7)
    await ns.tick()
    expect(ns.isShiftMessage('c-a', store.shifts()[0].cards[0].messageIds[0])).toBe(false)
  })

  it('a failed read or listener never holds back the close or the report', async () => {
    board = [card('a')]
    await ns.tick()
    setStatus('a', 'review')
    itemsFail = true
    clock = at(2)
    await expect(ns.tick()).resolves.toBeUndefined()
    expect(logs.some((l) => l.includes('night shift starts failed') && l.includes('boom'))).toBe(true)
    // the close does not read the board; the report waits for a tick that can
    clock = at(7)
    await expect(ns.tick()).resolves.toBeUndefined()
    expect(store.shifts()[0]).toMatchObject({ endedAt: at(7), reportAt: null })
    expect(logs.some((l) => l.includes('filing a night shift report failed'))).toBe(true)
    itemsFail = false
    filedFails = true
    clock = at(7, 1)
    await expect(ns.tick()).resolves.toBeUndefined()
    expect(store.shifts()[0].reportAt).toBe(at(7, 1))
    expect(logs.some((l) => l.includes('listener down'))).toBe(true)
    // filed once: later ticks do not file it again
    clock = at(7, 2)
    await ns.tick()
    expect(filed).toHaveLength(1)
  })

  it('wakes at the end of the shift when that is under a minute away', async () => {
    board = [card('a')]
    await ns.tick()
    clock = at(7) - 30_000
    await ns.tick()
    expect(live()!.ms).toBe(30_000)
  })

  it('a retry of an attempt card the shift never took sends no shift messages', async () => {
    board = [card('set', { assignee: undefined, nightAttempts: { agents: ['dev', 'qa'], folder: '/w' } })]
    await ns.tick()
    delete find('set').shift
    inVia = []
    await ns.retry('set')
    expect(inVia).toEqual([])
  })
})

describe('reports in the Inbox', () => {
  // One started card, closed and filed at 07:00.
  async function fileOne(todo = 'a'): Promise<ShiftRecord> {
    board = [card(todo)]
    await ns.tick()
    setStatus(todo, 'review')
    spentUsd = 1.5
    clock = at(7, 0)
    await ns.tick()
    return store.shifts()[0]
  }

  it('a filed report is listed in inbox:messages', async () => {
    const rec = await fileOne()
    const list = await ns.reports()
    expect(list).toEqual([
      {
        kind: 'shift',
        id: rec.id,
        at: at(7),
        title: 'Night Shift · Sun 29 Nov',
        headline: '1 ready · $1.50',
        summary: rec.summary,
        costUsd: 1.5,
        cards: rec.cards.map((c) => ({ ...c, title: 'card a' }))
      }
    ])
  })

  it("gives each card its outcome now when asked live (a paired server reads the hub's report)", async () => {
    await fileOne('a')
    expect((await ns.reports({ live: true }))[0].cards[0]).toMatchObject({ title: 'card a', outcome: 'review' })
    expect((await ns.reports())[0].cards[0].outcome).toBeUndefined()
  })

  it('annotates each card with what the board says now: removed, or done with its title', async () => {
    const rec = await fileOne('a')
    find('a').removed = { at: clock, by: 'user' }
    expect((await ns.reports())[0].cards[0]).toEqual({ ...rec.cards[0], removed: true })
    board = [] // a tombstone pruned away reads the same
    expect((await ns.reports())[0].cards[0]).toMatchObject({ removed: true })
    board = [card('a', { status: 'done', done: { at: clock, by: 'user' } })]
    expect((await ns.reports())[0].cards[0]).toEqual({ ...rec.cards[0], title: 'card a', done: true })
    itemsFail = true // an unreadable board leaves the cards as stored
    expect((await ns.reports())[0].cards[0]).toEqual(rec.cards[0])
  })

  it('chatsOfShiftsFiledSince gives the chats of shifts filed from a time on, so a filed shift stays out of the summary', async () => {
    const rec = await fileOne()
    const chatIds = rec.cards.flatMap((c) => c.chatIds)
    expect(chatIds.length).toBeGreaterThan(0)
    expect([...ns.chatsOfShiftsFiledSince(at(7))].sort()).toEqual([...chatIds].sort())
    expect(ns.chatsOfShiftsFiledSince(at(7) + 1).size).toBe(0) // filed before the window: its chats count normally
  })

  it('reportsFiledSince lists filed reports from a time on, with their archive mark, deleted ones left out', async () => {
    const rec = await fileOne()
    expect(ns.reportsFiledSince(at(7))).toEqual([{ id: rec.id, at: at(7) }])
    expect(ns.reportsFiledSince(at(7) + 1)).toEqual([])
    await ns.setArchived(rec.id, true)
    expect(ns.reportsFiledSince(0)).toEqual([{ id: rec.id, at: at(7), archivedAt: expect.any(Number) }])
    await store.update(rec.id, (r) => ({ ...r, deletedAt: 1 }))
    expect(ns.reportsFiledSince(0)).toEqual([])
  })

  it('lists nothing before filing, and nothing for a shift that started no card', async () => {
    board = [card('a')]
    await ns.tick()
    expect(await ns.reports()).toEqual([])
  })

  it("titles the report with the shift's start day in the user's time zone", async () => {
    await fileOne() // started 00:00 UTC Sun, which is 01:00 in Berlin
    tz = 'Pacific/Auckland' // UTC+13: 13:00 Sun
    expect((await ns.reports())[0].title).toBe('Night Shift · Sun 29 Nov')
    tz = 'America/Los_Angeles' // UTC-8: 00:00 UTC Sun is Sat 16:00
    expect((await ns.reports())[0].title).toBe('Night Shift · Sat 28 Nov')
  })

  it('a card removed after the shift still lists without throwing', async () => {
    await fileOne('gone')
    board = []
    const list = await ns.reports()
    expect(list).toHaveLength(1)
    expect(list[0].cards.map((c) => c.todoId)).toEqual(['gone'])
    // The stored entry survives a reload too.
    const again = new NightShiftStore(file)
    await again.load()
    expect(again.shifts()[0].cards.map((c) => c.todoId)).toEqual(['gone'])
    await ns.setArchived(list[0].id, true)
    expect((await ns.reports())[0].archivedAt).toBe(clock)
  })

  it('archive and delete with undo work for a report id', async () => {
    const rec = await fileOne()
    await ns.setArchived(rec.id, true)
    expect((await ns.reports())[0].archivedAt).toBe(at(7))
    await ns.setArchived(rec.id, false)
    expect((await ns.reports())[0].archivedAt).toBeUndefined()

    await ns.remove(rec.id)
    expect(await ns.reports()).toEqual([])
    expect(store.get(rec.id)!.deletedAt).toBe(at(7))
    // A tombstone is gone for archive, and a second delete is a no-op.
    await expect(ns.setArchived(rec.id, true)).rejects.toThrow(MESSAGE_NOT_FOUND)
    await ns.remove(rec.id)
    clock += UNDO_MS - 1
    await ns.restore(rec.id)
    expect((await ns.reports()).map((r) => r.id)).toEqual([rec.id])
    expect(store.get(rec.id)!.deletedAt).toBeUndefined()
    // Restoring what is not deleted changes nothing.
    await ns.restore(rec.id)
    expect((await ns.reports())[0].cards).toHaveLength(1)
  })

  it('restore after the window throws TOO_LATE, and the cards and headline are stripped', async () => {
    const rec = await fileOne()
    await ns.remove(rec.id)
    clock += STRIP_AFTER_MS + 1
    await expect(ns.restore(rec.id)).rejects.toThrow(TOO_LATE)
    expect(await ns.reports()).toEqual([])
    // The tombstone stays (so the shift still counts as used) with its content gone.
    const t = store.get(rec.id)!
    expect(t.deletedAt).toBe(at(7))
    expect(t.cards).toEqual([])
    expect(t.summary).toBeNull()
    await expect(ns.restore(rec.id)).rejects.toThrow(TOO_LATE)
  })

  it('an unknown or unfiled id is MESSAGE_NOT_FOUND', async () => {
    await expect(ns.setArchived('nope', true)).rejects.toThrow(MESSAGE_NOT_FOUND)
    await expect(ns.remove('nope')).rejects.toThrow(MESSAGE_NOT_FOUND)
    await expect(ns.restore('nope')).rejects.toThrow(MESSAGE_NOT_FOUND)
    board = [card('a')]
    await ns.tick()
    const open = store.open()!
    await expect(ns.remove(open.id)).rejects.toThrow(MESSAGE_NOT_FOUND)
  })

  it('lists the newest report first', async () => {
    const rec = await fileOne()
    await store.put({ ...rec, id: 'older', startedAt: rec.startedAt - 86_400_000, reportAt: rec.reportAt! - 86_400_000 })
    expect((await ns.reports()).map((r) => r.id)).toEqual([rec.id, 'older'])
  })
})

describe('Night Shift and Autopilot night runs', () => {
  it('tells Autopilot when a shift opens, and lists its runs in the report', async () => {
    const opened: string[] = []
    const ns2 = new NightShift({
      ...deps(),
      opened: (r) => void opened.push(r.id),
      autopilotLines: (id) => [{ runId: 'r1', chatId: 'c1', title: 'Autopilot: add CSV export', headline: `Running in ${id}.` }]
    })
    await store.saveSettings(settings({ enabled: false }))
    board = []
    clock = at(15)
    const rec = await ns2.startNow()
    expect(opened).toEqual([rec.id])
    await ns2.stopShift()
    await ns2.tick()
    const report = (await ns2.reports()).find((r) => r.id === rec.id)
    expect(report?.autopilot).toEqual([
      { runId: 'r1', chatId: 'c1', title: 'Autopilot: add CSV export', headline: `Running in ${rec.id}.` }
    ])
  })
})
