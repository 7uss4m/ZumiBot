import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '@zumibot/shared/engine'
import type { ChatMeta } from '@zumibot/shared/types'
import { DAY_MS } from '@zumibot/shared/watches'
import { PROBE_SANDBOXED } from '../../src/core/chat/chatService'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { WatchService } from '../../src/core/routines/watchService'

const NOW = Date.UTC(2026, 11, 5, 8, 0, 0)
let dir: string
let store: RoutineStore
let metas: Record<string, Partial<ChatMeta>>
let engines: Record<string, Engine>
let isolation: Record<string, string>
let n: number
const rearm = vi.fn(async () => {})
const changed = vi.fn()

function service(zone = 'UTC'): WatchService {
  return new WatchService({
    store,
    chats: { get: async (id: string) => (metas[id] as ChatMeta | undefined) ?? null },
    engineOf: async (agent) => engines[agent] ?? 'claude',
    isolationOf: (agent) => isolation[agent] ?? 'off',
    timeZone: async () => zone,
    now: () => NOW,
    newId: () => `w${++n}`,
    rearm,
    changed
  })
}
const call = (over: Partial<{ name: string; prompt: string; time: string; days: number[]; endsInDays: number }> = {}) => ({
  op: 'watch' as const,
  name: 'Release',
  prompt: 'Check the release page',
  time: '09:30',
  ...over
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'watch-'))
  store = new RoutineStore(dir)
  metas = { c1: { id: 'c1' }, c2: { id: 'c2' } }
  engines = {}
  isolation = {}
  n = 0
  rearm.mockClear()
  changed.mockClear()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('WatchService.create', () => {
  it('stores a quiet daily routine bound to the chat and agent, then rearms and broadcasts', async () => {
    const text = await service().create('c1', 'ann', call({ days: [1, 3] }))
    const [r] = await store.list()
    expect(r).toMatchObject({
      id: 'w1',
      name: 'Release',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:30', days: [1, 3] } },
      target: { kind: 'chat', chatId: 'c1' },
      prompt: 'Check the release page',
      quiet: true,
      endsAt: NOW + 14 * DAY_MS,
      watch: { agent: 'ann', chatId: 'c1', createdAt: NOW },
      missedPolicy: 'run-once',
      limitPolicy: 'skip',
      sessionPolicy: 'continue'
    })
    expect(r!.nextRunAt).toBeGreaterThan(NOW)
    expect(r!.nextRunAt).toBeLessThanOrEqual(r!.endsAt!)
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(text).toContain('Release')
    expect(text).toContain('w1')
    expect(text).toContain('9:30 AM')
    expect(text).toContain('Dec 19')
  })

  it('every day by default, and an explicit end', async () => {
    await service().create('c1', 'ann', call({ endsInDays: 3 }))
    const [r] = await store.list()
    expect(r!.trigger).toMatchObject({ schedule: { days: [0, 1, 2, 3, 4, 5, 6] } })
    expect(r!.endsAt).toBe(NOW + 3 * DAY_MS)
  })

  it('refuses a missing, archived or read-only chat', async () => {
    metas.arch = { id: 'arch', archivedAt: 5 }
    metas.ask = { id: 'ask', asked: { from: 'bob', chatId: 'x', fromTitle: 't' } as never }
    for (const id of ['nope', 'arch', 'ask'])
      await expect(service().create(id, 'ann', call())).rejects.toThrow("This chat can't have watches")
    expect(await store.list()).toEqual([])
    expect(rearm).not.toHaveBeenCalled()
  })

  it('refuses an agent that is not on Claude', async () => {
    engines.cody = 'codex'
    await expect(service().create('c1', 'cody', call())).rejects.toThrow('Watches run on Claude agents only')
  })

  it('refuses a sandboxed agent with the probe sentence', async () => {
    isolation.ann = 'sandbox'
    await expect(service().create('c1', 'ann', call())).rejects.toThrow(PROBE_SANDBOXED)
  })

  it('refuses a bad time', async () => {
    await expect(service().create('c1', 'ann', call({ time: '25:00' }))).rejects.toThrow()
  })

  it('refuses the 6th in a chat and the 21st in total, counting only watches that are on', async () => {
    const s = service()
    for (let i = 0; i < 5; i++) await s.create('c1', 'ann', call({ name: `W${i}` }))
    await expect(s.create('c1', 'ann', call())).rejects.toThrow('This chat already has 5 watches on')
    // Another chat is not held back by it; the total stops at 20.
    for (const id of ['c2', 'c3', 'c4']) {
      metas[id] = { id }
      for (let i = 0; i < 5; i++) await s.create(id, 'ann', call({ name: `${id}-${i}` }))
    }
    metas.c5 = { id: 'c5' }
    await expect(s.create('c5', 'ann', call())).rejects.toThrow('You already have 20 watches on')
    // Stopping one frees a place.
    await s.stop('c1', 'w1')
    await expect(s.create('c5', 'ann', call())).resolves.toContain('Release')
  })

  it('creates at the cap one at a time even when called together', async () => {
    const s = service()
    const results = await Promise.allSettled(Array.from({ length: 7 }, () => s.create('c1', 'ann', call())))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5)
    expect((await store.list()).length).toBe(5)
  })
})

describe('WatchService.list and stop', () => {
  it("lists only this chat's watches that are on", async () => {
    const s = service()
    await s.create('c1', 'ann', call({ name: 'Mine' }))
    await s.create('c2', 'ann', call({ name: 'Theirs' }))
    await s.create('c1', 'ann', call({ name: 'Stopped' }))
    await s.stop('c1', 'w3')
    const text = await s.list('c1')
    expect(text).toContain('Mine')
    expect(text).toContain('w1')
    expect(text).not.toContain('Theirs')
    expect(text).not.toContain('Stopped')
    expect(await s.list('c9')).toBe('No watches in this chat')
  })

  it('shows the last verdict of a run when there is one', async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    await store.addRun({
      id: 'run1',
      routineId: 'w1',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c1',
      messageId: null,
      verdict: 'changed',
      summary: 'v2 is out',
      startedAt: NOW,
      endedAt: NOW
    })
    expect(await s.list('c1')).toContain('changed')
  })

  it("refuses to stop another chat's watch", async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    await expect(s.stop('c2', 'w1')).rejects.toThrow('No such watch in this chat')
    await expect(s.stop('c1', 'zzz')).rejects.toThrow('No such watch in this chat')
    expect((await store.get('w1'))!.enabled).toBe(true)
  })

  it('stop switches it off and keeps it', async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    rearm.mockClear()
    changed.mockClear()
    expect(await s.stop('c1', 'w1')).toContain('Release')
    expect(await store.get('w1')).toMatchObject({ enabled: false, nextRunAt: null })
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('does not stop a routine that is no watch, even by id', async () => {
    await store.put({
      id: 'plain',
      name: 'Plain',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target: { kind: 'chat', chatId: 'c1' },
      prompt: 'x',
      nextRunAt: null,
      createdAt: 1,
      updatedAt: 1
    })
    await expect(service().stop('c1', 'plain')).rejects.toThrow('No such watch in this chat')
  })
})
