import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REMEMBER_HOLD_DAYS, rememberedTurn, type HeldFinding, type Remembered } from '@zumibot/shared/remembering'
import type { Routine } from '@zumibot/shared/routines'
import type { ChatMeta } from '@zumibot/shared/types'
import { DAY_MS } from '@zumibot/shared/watches'
import { RememberingStore } from '../../../src/core/remembering/rememberingStore'
import { DeliveryGate } from '../../../src/core/remembering/deliveryGate'

const HOUR_MS = 3_600_000
const MIN_MS = 60_000

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-delivery-gate-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

interface FakeTimer {
  id: number
  fn: () => void
  ms: number
  cleared: boolean
}

function makeChat(id: string, over: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id,
    agentName: 'scout',
    sessionId: 'sess-1',
    cwd: '/tmp',
    title: `Chat ${id}`,
    createdAt: Date.UTC(2026, 2, 1, 10, 0),
    updatedAt: Date.UTC(2026, 2, 1, 10, 0),
    inFlight: false,
    ...over
  }
}

function makeRemembered(over: Partial<Remembered> = {}): Remembered {
  return {
    subject: 'Solar rover launch',
    cared: 'whether the launch window opened',
    lastState: 'delayed until spring',
    askedAt: Date.UTC(2026, 2, 4, 15, 0),
    sourceItemId: 'item-1',
    seen: [],
    lastNewAt: Date.UTC(2026, 2, 4, 15, 0),
    ...over
  }
}

function makeRoutine(id: string, chatId: string, rem: Partial<Remembered> = {}, over: Partial<Routine> = {}): Routine {
  const createdAt = Date.UTC(2026, 2, 4, 15, 0)
  return {
    id,
    name: rem.subject ?? 'Solar rover launch',
    enabled: true,
    timeZone: 'UTC',
    trigger: { kind: 'schedule', schedule: { freq: 'weekly', day: 3, time: '12:00' } },
    target: { kind: 'chat', chatId },
    prompt: 'Check for launch window updates',
    quiet: true,
    watch: { agent: 'scout', chatId, createdAt, remembered: makeRemembered(rem) },
    nextRunAt: createdAt + 7 * DAY_MS,
    createdAt,
    updatedAt: createdAt,
    ...over
  }
}

function makeFinding(over: Partial<HeldFinding> = {}): HeldFinding {
  return {
    routineId: 'rt-1',
    runId: 'run-1',
    chatId: 'chat-1',
    body: 'Launch window opened for July 12. https://example.com/launch',
    foundAt: Date.UTC(2026, 5, 15, 14, 0),
    ...over
  }
}

async function setup(initialNow = Date.UTC(2026, 5, 15, 14, 0)) {
  let now = initialNow
  let quiet: unknown | null = null
  let tz = 'UTC'
  let budgetExceeded = false
  let nextTimerId = 1
  const timers = new Map<number, FakeTimer>()
  const clearedIds: number[] = []
  const routines = new Map<string, Routine>()
  const chats = new Map<string, ChatMeta>()
  const posted: Array<{ routineId: string; runId: string; text: string; heldDuringPost: HeldFinding[] }> = []

  const store = new RememberingStore(dir, () => now)
  await store.load()
  await store.setSettings({ enabled: true, weeklyBudgetUsd: 2 })

  let quietImpl: () => Promise<unknown | null> = async () => quiet
  let postImpl: (routineId: string, runId: string, text: string) => Promise<boolean> = async (routineId, runId, text) => {
    posted.push({ routineId, runId, text, heldDuringPost: store.held() })
    return true
  }

  const gate = new DeliveryGate({
    store,
    routines: { get: async (id) => routines.get(id) ?? null },
    chats: { get: async (id) => chats.get(id) ?? null },
    postHeld: (routineId, runId, text) => postImpl(routineId, runId, text),
    quietNow: () => quietImpl(),
    timeZone: async () => tz,
    overBudget: async () => budgetExceeded,
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextTimerId++
      timers.set(id, { id, fn, ms, cleared: false })
      return id
    },
    clearTimer: (t) => {
      const id = t as number
      clearedIds.push(id)
      const entry = timers.get(id)
      if (entry) {
        entry.cleared = true
        timers.delete(id)
      }
    }
  })

  const activeTimers = () => [...timers.values()]
  const fireTimer = async (): Promise<number> => {
    const active = activeTimers()
    expect(active).toHaveLength(1)
    const t = active[0]!
    timers.delete(t.id)
    now += t.ms
    let pending: Promise<void> | null = null
    const orig = gate.tick.bind(gate)
    gate.tick = () => {
      pending = orig()
      return pending
    }
    try {
      t.fn()
    } finally {
      gate.tick = orig
    }
    expect(pending).not.toBeNull()
    await pending
    return t.ms
  }

  return {
    gate,
    store,
    routines,
    chats,
    posted,
    clearedIds,
    activeTimers,
    fireTimer,
    getNow: () => now,
    setNow: (ms: number) => {
      now = ms
    },
    advance: (ms: number) => {
      now += ms
    },
    setQuiet: (v: unknown | null) => {
      quiet = v
    },
    setQuietImpl: (fn: () => Promise<unknown | null>) => {
      quietImpl = fn
    },
    setTimeZone: (v: string) => {
      tz = v
    },
    setOverBudget: (v: boolean) => {
      budgetExceeded = v
    },
    setPostImpl: (fn: (routineId: string, runId: string, text: string) => Promise<boolean>) => {
      postImpl = fn
    }
  }
}

describe('DeliveryGate', () => {
  it('posts immediately with rememberedTurn when deliverable, records delivery, and arms no timer', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    const r = makeRoutine('rt-1', 'chat-1')
    h.routines.set('rt-1', r)
    h.chats.set('chat-1', makeChat('chat-1'))

    const f = makeFinding({ foundAt: h.getNow() })
    await h.gate.found(f)

    expect(h.posted).toHaveLength(1)
    expect(h.posted[0]!.routineId).toBe('rt-1')
    expect(h.posted[0]!.runId).toBe('run-1')
    expect(h.posted[0]!.text).toBe(rememberedTurn(r.watch!.remembered!, f.body, 'UTC'))
    expect(h.store.held()).toEqual([])
    expect(h.store.deliveries()).toEqual([{ chatId: 'chat-1', at: h.getNow() }])
    expect(h.activeTimers()).toEqual([])
  })

  it('one weekly slot left + two findings -> posts oldest, holds second, posts second once window frees (Review Focus 2)', async () => {
    const t0 = Date.UTC(2026, 5, 15, 14, 15)
    const h = await setup(t0)
    // One prior delivery 6 days + 22 hours ago -> 1 weekly slot left; frees in 2 hours.
    const priorAt = t0 - (7 * DAY_MS - 2 * HOUR_MS)
    await h.store.addDelivery({ chatId: 'chat-prior', at: priorAt })

    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1', { subject: 'Older story' }))
    h.routines.set('rt-2', makeRoutine('rt-2', 'chat-2', { subject: 'Newer story' }))
    h.chats.set('chat-1', makeChat('chat-1'))
    h.chats.set('chat-2', makeChat('chat-2'))

    // Hold both before ticking (newer added first to verify oldest-first ordering).
    await h.store.hold(makeFinding({ routineId: 'rt-2', runId: 'run-2', chatId: 'chat-2', foundAt: t0 - 1_000 }))
    await h.store.hold(makeFinding({ routineId: 'rt-1', runId: 'run-1', chatId: 'chat-1', foundAt: t0 - 5_000 }))

    await h.gate.tick()

    expect(h.posted.map((p) => p.runId)).toEqual(['run-1'])
    expect(h.store.held().map((x) => x.runId)).toEqual(['run-2'])
    expect(h.store.deliveries()).toHaveLength(2)
    // Next hour boundary from 14:15 UTC is 15:00 UTC (45 min).
    expect(h.activeTimers()).toHaveLength(1)
    expect(h.activeTimers()[0]!.ms).toBe(45 * MIN_MS)

    // 15:00 UTC -> prior delivery still < 7 days old -> stays held, re-arms for 1 hour.
    await h.fireTimer()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-1'])
    expect(h.store.held().map((x) => x.runId)).toEqual(['run-2'])
    expect(h.activeTimers()[0]!.ms).toBe(HOUR_MS)

    // 16:00 UTC -> still 15 min before priorAt + 7d -> stays held.
    await h.fireTimer()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-1'])
    expect(h.activeTimers()[0]!.ms).toBe(HOUR_MS)

    // 17:00 UTC -> past priorAt + 7d -> window freed, second finding posts!
    await h.fireTimer()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-1', 'run-2'])
    expect(h.store.held()).toEqual([])
    expect(h.store.deliveries().map((d) => d.chatId)).toEqual(['chat-prior', 'chat-1', 'chat-2'])
    expect(h.activeTimers()).toEqual([])
  })

  it('drops held findings that are 14 days old without posting', async () => {
    const t0 = Date.UTC(2026, 5, 1, 14, 0)
    const h = await setup(t0)
    h.setOverBudget(true)
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.routines.set('rt-2', makeRoutine('rt-2', 'chat-2'))
    h.chats.set('chat-1', makeChat('chat-1'))
    h.chats.set('chat-2', makeChat('chat-2'))

    await h.gate.found(makeFinding({ routineId: 'rt-1', runId: 'run-old', chatId: 'chat-1', foundAt: t0 }))
    await h.gate.found(makeFinding({ routineId: 'rt-2', runId: 'run-fresh', chatId: 'chat-2', foundAt: t0 + DAY_MS }))
    expect(h.store.held()).toHaveLength(2)

    // Advance exactly 14 days from t0 -> run-old is 14 days old (dropped), run-fresh is 13 days old (kept & posted).
    h.setNow(t0 + REMEMBER_HOLD_DAYS * DAY_MS)
    h.setOverBudget(false)
    await h.gate.tick()

    expect(h.posted.map((p) => p.runId)).toEqual(['run-fresh'])
    expect(h.store.held()).toEqual([])
    expect(h.store.deliveries().map((d) => d.chatId)).toEqual(['chat-2'])
    expect(h.activeTimers()).toEqual([])
  })

  it('holds at 22:00 and releases at 09:00 in the user time zone (including non-whole-hour offsets)', async () => {
    // 2026-06-15 16:45 UTC is 22:15 Asia/Kolkata (UTC+05:30).
    const h = await setup(Date.UTC(2026, 5, 15, 16, 45))
    h.setTimeZone('Asia/Kolkata')
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ foundAt: h.getNow() }))
    expect(h.posted).toEqual([])
    expect(h.store.held()).toHaveLength(1)
    // Next hour boundary in Asia/Kolkata is 23:00 IST (17:30 UTC), 45 min away.
    expect(h.activeTimers()).toHaveLength(1)
    expect(h.activeTimers()[0]!.ms).toBe(45 * MIN_MS)

    // Step through 23:00, 00:00, ..., 08:00 IST (10 ticks) -> stays held every hour.
    for (let i = 0; i < 10; i++) {
      await h.fireTimer()
      expect(h.posted).toEqual([])
      expect(h.store.held()).toHaveLength(1)
      expect(h.activeTimers()[0]!.ms).toBe(HOUR_MS)
    }

    // 11th timer fires at 09:00 IST (03:30 UTC) -> posts!
    await h.fireTimer()
    expect(h.getNow()).toBe(Date.UTC(2026, 5, 16, 3, 30))
    expect(h.posted).toHaveLength(1)
    expect(h.store.held()).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('holds during quiet hours and releases once quiet hours end', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.setQuiet({ start: h.getNow() - HOUR_MS, end: h.getNow() + HOUR_MS })
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ foundAt: h.getNow() }))
    expect(h.posted).toEqual([])
    expect(h.store.held()).toHaveLength(1)
    expect(h.activeTimers()).toHaveLength(1)

    h.setQuiet(null)
    await h.fireTimer()
    expect(h.posted).toHaveLength(1)
    expect(h.store.held()).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('holds while over budget and releases once budget allows', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.setOverBudget(true)
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ foundAt: h.getNow() }))
    expect(h.posted).toEqual([])
    expect(h.store.held()).toHaveLength(1)
    expect(h.activeTimers()).toHaveLength(1)

    h.setOverBudget(false)
    await h.fireTimer()
    expect(h.posted).toHaveLength(1)
    expect(h.store.held()).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('drops findings for deleted chats or routines, but still posts to archived chats (Review Focus 5)', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.setOverBudget(true)
    h.routines.set('rt-del-chat', makeRoutine('rt-del-chat', 'chat-del'))
    h.routines.set('rt-del-rt', makeRoutine('rt-del-rt', 'chat-ok'))
    h.routines.set('rt-arch', makeRoutine('rt-arch', 'chat-arch'))
    h.chats.set('chat-del', makeChat('chat-del'))
    h.chats.set('chat-ok', makeChat('chat-ok'))
    h.chats.set('chat-arch', makeChat('chat-arch', { archivedAt: Date.UTC(2026, 5, 10, 12, 0) }))

    await h.gate.found(makeFinding({ routineId: 'rt-del-chat', runId: 'run-del-chat', chatId: 'chat-del', foundAt: h.getNow() }))
    await h.gate.found(makeFinding({ routineId: 'rt-del-rt', runId: 'run-del-rt', chatId: 'chat-ok', foundAt: h.getNow() + 1 }))
    await h.gate.found(makeFinding({ routineId: 'rt-arch', runId: 'run-arch', chatId: 'chat-arch', foundAt: h.getNow() + 2 }))
    expect(h.store.held()).toHaveLength(3)

    // Chat deleted, routine deleted, archived chat still archived.
    h.chats.delete('chat-del')
    h.routines.delete('rt-del-rt')
    h.setOverBudget(false)
    await h.gate.tick()

    expect(h.posted.map((p) => p.runId)).toEqual(['run-arch'])
    expect(h.store.held()).toEqual([])
    expect(h.store.deliveries().map((d) => d.chatId)).toEqual(['chat-arch'])
    expect(h.activeTimers()).toEqual([])
  })

  it('skips a chat with a turn in flight without blocking other chats, and retries on next tick', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.routines.set('rt-2', makeRoutine('rt-2', 'chat-2'))
    h.chats.set('chat-1', makeChat('chat-1', { inFlight: true }))
    h.chats.set('chat-2', makeChat('chat-2', { inFlight: false }))

    await h.store.hold(makeFinding({ routineId: 'rt-1', runId: 'run-1', chatId: 'chat-1', foundAt: h.getNow() - 5_000 }))
    await h.store.hold(makeFinding({ routineId: 'rt-2', runId: 'run-2', chatId: 'chat-2', foundAt: h.getNow() - 1_000 }))

    await h.gate.tick()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-2'])
    expect(h.store.held().map((x) => x.runId)).toEqual(['run-1'])
    expect(h.activeTimers()).toHaveLength(1)

    // Turn finishes -> next tick posts run-1.
    h.chats.set('chat-1', makeChat('chat-1', { inFlight: false }))
    await h.gate.tick()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-2', 'run-1'])
    expect(h.store.held()).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('clear() empties held and clears timer, and a later found() while off is ignored (Review Focus 3)', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.setQuiet({ start: h.getNow() - HOUR_MS, end: h.getNow() + HOUR_MS })
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ runId: 'run-1', foundAt: h.getNow() }))
    expect(h.store.held()).toHaveLength(1)
    expect(h.activeTimers()).toHaveLength(1)

    // User switches remembering off while a finding is held and a probe is still running.
    await h.store.setSettings({ enabled: false, weeklyBudgetUsd: 2 })
    await h.gate.clear()
    expect(h.store.held()).toEqual([])
    expect(h.activeTimers()).toEqual([])

    // The in-flight probe finishes with a changed finding after switch-off -> ignored.
    h.setQuiet(null)
    await h.gate.found(makeFinding({ runId: 'run-2', foundAt: h.getNow() + 1_000 }))
    expect(h.store.held()).toEqual([])
    expect(h.posted).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('removes held record before calling postHeld and serializes overlapping tick() and found() without double-posting', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.routines.set('rt-2', makeRoutine('rt-2', 'chat-2'))
    h.chats.set('chat-1', makeChat('chat-1'))
    h.chats.set('chat-2', makeChat('chat-2'))

    await h.store.hold(makeFinding({ routineId: 'rt-1', runId: 'run-1', chatId: 'chat-1', foundAt: h.getNow() }))

    let releasePost!: () => void
    let postStarted!: () => void
    const started = new Promise<void>((r) => {
      postStarted = r
    })
    const gatePost = new Promise<void>((r) => {
      releasePost = r
    })

    h.setPostImpl(async (routineId, runId, text) => {
      const heldDuringPost = h.store.held()
      h.posted.push({ routineId, runId, text, heldDuringPost })
      if (runId === 'run-1') {
        postStarted()
        await gatePost
      }
      return true
    })

    const t1 = h.gate.tick()
    await started

    // Held record for run-1 must already be gone before postHeld resolves (and before postHeld was entered).
    expect(h.posted[0]!.heldDuringPost).toEqual([])
    expect(h.store.held()).toEqual([])

    // Trigger overlapping tick() and found() while run-1's postHeld is still in flight.
    const t2 = h.gate.tick()
    const f2 = h.gate.found(makeFinding({ routineId: 'rt-2', runId: 'run-2', chatId: 'chat-2', foundAt: h.getNow() + 100 }))

    releasePost()
    await Promise.all([t1, t2, f2])

    expect(h.posted.map((p) => p.runId)).toEqual(['run-1', 'run-2'])
    expect(h.store.held()).toEqual([])
    expect(h.store.deliveries().map((d) => d.chatId)).toEqual(['chat-1', 'chat-2'])
  })

  it('does not record a delivery when postHeld returns false', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))
    h.setPostImpl(async () => false)

    await h.gate.found(makeFinding({ foundAt: h.getNow() }))

    expect(h.store.held()).toEqual([])
    expect(h.store.deliveries()).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('a postHeld throw logs ids only and the tick goes on to the next finding', async () => {
    const t0 = Date.UTC(2026, 5, 15, 14, 0)
    const h = await setup(t0)
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.routines.set('rt-2', makeRoutine('rt-2', 'chat-2'))
    h.chats.set('chat-1', makeChat('chat-1'))
    h.chats.set('chat-2', makeChat('chat-2'))
    await h.store.hold(makeFinding({ routineId: 'rt-1', runId: 'run-1', chatId: 'chat-1', body: 'secret body', foundAt: t0 - 5_000 }))
    await h.store.hold(makeFinding({ routineId: 'rt-2', runId: 'run-2', chatId: 'chat-2', foundAt: t0 - 1_000 }))
    h.setPostImpl(async (routineId, runId, text) => {
      if (runId === 'run-1') throw new Error(`boom ${text}`)
      h.posted.push({ routineId, runId, text, heldDuringPost: h.store.held() })
      return true
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await h.gate.tick()
    const logged = log.mock.calls.flat().map(String).join(' ')
    log.mockRestore()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-2'])
    expect(logged).toContain('rt-1')
    expect(logged).toContain('run-1')
    expect(logged).not.toContain('secret body')
    expect(logged).not.toContain('boom')
  })

  it('stop() clears the armed timer and prevents re-arming', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 22, 0))
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ foundAt: h.getNow() }))
    expect(h.activeTimers()).toHaveLength(1)
    const armedId = h.activeTimers()[0]!.id

    h.gate.stop()
    expect(h.clearedIds).toContain(armedId)
    expect(h.activeTimers()).toEqual([])

    await h.gate.tick()
    expect(h.activeTimers()).toEqual([])
  })

  it('respects the 30-day per-chat gap without blocking another chat', async () => {
    const t0 = Date.UTC(2026, 5, 15, 14, 0)
    const h = await setup(t0)
    // Delivered to chat-1 ten days ago: weekly cap is clear, but chat-1 is still inside the 30-day gap.
    await h.store.addDelivery({ chatId: 'chat-1', at: t0 - 10 * DAY_MS })

    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.routines.set('rt-2', makeRoutine('rt-2', 'chat-2'))
    h.chats.set('chat-1', makeChat('chat-1'))
    h.chats.set('chat-2', makeChat('chat-2'))

    await h.store.hold(makeFinding({ routineId: 'rt-1', runId: 'run-1', chatId: 'chat-1', foundAt: t0 - 5_000 }))
    await h.store.hold(makeFinding({ routineId: 'rt-2', runId: 'run-2', chatId: 'chat-2', foundAt: t0 - 1_000 }))

    await h.gate.tick()
    expect(h.posted.map((p) => p.runId)).toEqual(['run-2'])
    expect(h.store.held().map((x) => x.runId)).toEqual(['run-1'])
    expect(h.activeTimers()).toHaveLength(1)
  })

  it('still delivers the final finding of a routine switched off by WATCH: done', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.routines.set('rt-done', makeRoutine('rt-done', 'chat-1', {}, { enabled: false, nextRunAt: null }))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ routineId: 'rt-done', runId: 'run-done', chatId: 'chat-1', foundAt: h.getNow() }))
    expect(h.posted.map((p) => p.runId)).toEqual(['run-done'])
    expect(h.store.held()).toEqual([])
  })

  it('aborts an in-flight tick if clear() is called mid-tick', async () => {
    const h = await setup(Date.UTC(2026, 5, 15, 14, 0))
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))
    await h.store.hold(makeFinding({ runId: 'run-1', foundAt: h.getNow() }))

    let releaseQuiet!: () => void
    let quietStarted!: () => void
    const started = new Promise<void>((r) => {
      quietStarted = r
    })
    const quietGate = new Promise<void>((r) => {
      releaseQuiet = r
    })
    h.setQuietImpl(async () => {
      quietStarted()
      await quietGate
      return null
    })

    const tickP = h.gate.tick()
    await started

    await h.store.setSettings({ enabled: false, weeklyBudgetUsd: 2 })
    const clearP = h.gate.clear()
    releaseQuiet()

    await Promise.all([tickP, clearP])
    expect(h.posted).toEqual([])
    expect(h.store.held()).toEqual([])
    expect(h.activeTimers()).toEqual([])
  })

  it('arms to the exact millisecond of the next local hour boundary', async () => {
    // 08:59:59.250 UTC -> 750ms until 09:00:00.000 UTC.
    const h = await setup(Date.UTC(2026, 5, 15, 8, 59, 59, 250))
    h.routines.set('rt-1', makeRoutine('rt-1', 'chat-1'))
    h.chats.set('chat-1', makeChat('chat-1'))

    await h.gate.found(makeFinding({ foundAt: h.getNow() }))
    expect(h.posted).toEqual([])
    expect(h.activeTimers()).toHaveLength(1)
    expect(h.activeTimers()[0]!.ms).toBe(750)

    await h.fireTimer()
    expect(h.getNow()).toBe(Date.UTC(2026, 5, 15, 9, 0, 0, 0))
    expect(h.posted).toHaveLength(1)
    expect(h.activeTimers()).toEqual([])
  })
})
