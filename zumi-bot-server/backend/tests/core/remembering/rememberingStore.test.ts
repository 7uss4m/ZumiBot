import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_REMEMBERING, type HeldFinding } from '@zumibot/shared/remembering'
import { DAY_MS } from '@zumibot/shared/watches'
import { REMEMBERING_FILE, RememberingStore } from '../../../src/core/remembering/rememberingStore'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-remembering-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

const BASE_NOW = Date.UTC(2026, 5, 15, 14, 0)
const filePath = () => join(dir, REMEMBERING_FILE)
const fresh = async (clock: () => number = () => BASE_NOW) => {
  const s = new RememberingStore(dir, clock)
  await s.load()
  return s
}

const sampleHeld = (over: Partial<HeldFinding> = {}): HeldFinding => ({
  routineId: 'rt-1',
  runId: 'run-1',
  chatId: 'chat-1',
  body: 'A new update came out.',
  foundAt: Date.UTC(2026, 5, 15, 10, 0),
  ...over
})

describe('RememberingStore', () => {
  it('reads defaults from a fresh directory', async () => {
    const s = await fresh()
    expect(s.settings()).toEqual(DEFAULT_REMEMBERING)
    expect(s.readPoint('chat-1')).toBeNull()
    expect(s.deliveries()).toEqual([])
    expect(s.held()).toEqual([])
    expect(s.spend(Date.UTC(2026, 5, 15, 12, 0))).toBe(0)
  })

  it('round-trips settings, read points, deliveries, held findings, and spend through load()', async () => {
    const now = Date.UTC(2026, 5, 15, 14, 0)
    const s = await fresh()
    await s.setSettings({ enabled: true, weeklyBudgetUsd: 3.5 })
    await s.setReadPoint('chat-1', 'item-42')
    await s.addDelivery({ chatId: 'chat-1', at: now - 2 * DAY_MS })
    await s.hold(sampleHeld({ foundAt: now - 1000 }))
    await s.addSpend(0.75, now - DAY_MS)

    const raw = JSON.parse(await fs.readFile(filePath(), 'utf8'))
    expect(raw).toEqual({
      v: 1,
      settings: { enabled: true, weeklyBudgetUsd: 3.5 },
      readPoints: { 'chat-1': 'item-42' },
      deliveries: [{ chatId: 'chat-1', at: now - 2 * DAY_MS }],
      held: [sampleHeld({ foundAt: now - 1000 })],
      spend: [{ usd: 0.75, at: now - DAY_MS }]
    })

    const reloaded = await fresh()
    expect(reloaded.settings()).toEqual({ enabled: true, weeklyBudgetUsd: 3.5 })
    expect(reloaded.readPoint('chat-1')).toBe('item-42')
    expect(reloaded.readPoint('other')).toBeNull()
    expect(reloaded.deliveries()).toEqual([{ chatId: 'chat-1', at: now - 2 * DAY_MS }])
    expect(reloaded.held()).toEqual([sampleHeld({ foundAt: now - 1000 })])
    expect(reloaded.spend(now)).toBeCloseTo(0.75)
  })

  it('writes remembering.json with mode 0o600', async () => {
    const s = await fresh()
    await s.setSettings({ enabled: true, weeklyBudgetUsd: 2 })
    if (process.platform !== 'win32') {
      expect((await fs.stat(filePath())).mode & 0o777).toBe(0o600)
    }
  })

  it('reads defaults and moves broken JSON aside like approvalStore', async () => {
    await fs.writeFile(filePath(), '{broken json')
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const s = await fresh()
    expect(s.settings()).toEqual(DEFAULT_REMEMBERING)
    expect(s.deliveries()).toEqual([])
    expect(s.held()).toEqual([])
    expect(errSpy).toHaveBeenCalled()

    const moved = (await fs.readdir(dir)).filter((f) => f.startsWith(`${REMEMBERING_FILE}.corrupt-`))
    expect(moved).toHaveLength(1)
    expect(await fs.readFile(join(dir, moved[0]!), 'utf8')).toBe('{broken json')

    // Subsequent writes succeed and create a fresh valid file.
    await s.setReadPoint('chat-1', 'item-1')
    expect((await fresh()).readPoint('chat-1')).toBe('item-1')
  })

  it('moves aside JSON with wrong root shape or unknown version', async () => {
    await fs.writeFile(filePath(), JSON.stringify([1, 2, 3]))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const s = await fresh()
    expect(s.settings()).toEqual(DEFAULT_REMEMBERING)
    const moved = (await fs.readdir(dir)).filter((f) => f.startsWith(`${REMEMBERING_FILE}.corrupt-`))
    expect(moved).toHaveLength(1)
  })

  it('drops malformed field entries while preserving valid ones in a v1 file', async () => {
    const now = Date.UTC(2026, 5, 15, 14, 0)
    await fs.writeFile(
      filePath(),
      JSON.stringify({
        v: 1,
        settings: { enabled: true, weeklyBudgetUsd: -1 },
        readPoints: { c1: 'i1', c2: 99 },
        deliveries: [{ chatId: 'c1', at: now }, 'bad', { chatId: '', at: now }],
        held: [sampleHeld({ foundAt: now }), { routineId: 'only-id' }],
        spend: [
          { usd: 0.5, at: now },
          { usd: -2, at: now }
        ]
      })
    )
    const s = await fresh()
    expect(s.settings()).toEqual({ enabled: true, weeklyBudgetUsd: DEFAULT_REMEMBERING.weeklyBudgetUsd })
    expect(s.readPoint('c1')).toBe('i1')
    expect(s.readPoint('c2')).toBeNull()
    expect(s.deliveries()).toEqual([{ chatId: 'c1', at: now }])
    expect(s.held()).toEqual([sampleHeld({ foundAt: now })])
    expect(s.spend(now)).toBeCloseTo(0.5)
  })

  it('does not overwrite an existing file when read fails with a non-ENOENT error', async () => {
    await (await fresh()).setReadPoint('chat-1', 'item-1')
    const before = await fs.readFile(filePath(), 'utf8')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const eio = Object.assign(new Error('io'), { code: 'EIO' })
    const spy = vi.spyOn(fs, 'readFile').mockRejectedValue(eio)

    const s = await fresh()
    expect(s.settings()).toEqual(DEFAULT_REMEMBERING)
    await expect(s.setReadPoint('chat-2', 'item-2')).rejects.toThrow()
    spy.mockRestore()
    expect(await fs.readFile(filePath(), 'utf8')).toBe(before)
  })

  it('spend(now) sums rolling 7 days, ignores entries 7 days old or older, and prunes spend older than 7 days on write', async () => {
    const now = BASE_NOW
    const s = await fresh(() => now)
    await s.addSpend(1.5, now - 8 * DAY_MS)
    await s.addSpend(0.8, now - 7 * DAY_MS - 1)
    await s.addSpend(0.9, now - 7 * DAY_MS)
    await s.addSpend(0.4, now - 7 * DAY_MS + 1)
    await s.addSpend(0.35, now - DAY_MS)
    await s.addSpend(0.25, now)

    expect(s.spend(now)).toBeCloseTo(1.0)
    const raw = JSON.parse(await fs.readFile(filePath(), 'utf8'))
    expect(raw.spend).toEqual([
      { usd: 0.9, at: now - 7 * DAY_MS },
      { usd: 0.4, at: now - 7 * DAY_MS + 1 },
      { usd: 0.35, at: now - DAY_MS },
      { usd: 0.25, at: now }
    ])
    const reloaded = await fresh(() => now)
    expect(reloaded.spend(now)).toBeCloseTo(1.0)
  })

  it('prunes deliveries older than 60 days against now() at the exact cutoff', async () => {
    const now = BASE_NOW
    const s = await fresh(() => now)
    await s.addDelivery({ chatId: 'old', at: now - 61 * DAY_MS })
    await s.addDelivery({ chatId: 'just-older', at: now - 60 * DAY_MS - 1 })
    await s.addDelivery({ chatId: 'exact-cutoff', at: now - 60 * DAY_MS })
    expect(s.deliveries()).toEqual([{ chatId: 'exact-cutoff', at: now - 60 * DAY_MS }])

    await s.addDelivery({ chatId: 'recent', at: now })

    expect(s.deliveries()).toEqual([
      { chatId: 'exact-cutoff', at: now - 60 * DAY_MS },
      { chatId: 'recent', at: now }
    ])
    const reloaded = await fresh(() => now)
    expect(reloaded.deliveries()).toEqual([
      { chatId: 'exact-cutoff', at: now - 60 * DAY_MS },
      { chatId: 'recent', at: now }
    ])
  })

  it('prunes stale deliveries and spend when the clock advances past their windows', async () => {
    let clock = BASE_NOW
    const s = await fresh(() => clock)
    await s.addDelivery({ chatId: 'c1', at: BASE_NOW })
    await s.addSpend(0.5, BASE_NOW)

    clock = BASE_NOW + 60 * DAY_MS + 1
    await s.setReadPoint('c1', 'item-after-advance')

    expect(s.deliveries()).toEqual([])
    const raw = JSON.parse(await fs.readFile(filePath(), 'utf8'))
    expect(raw.deliveries).toEqual([])
    expect(raw.spend).toEqual([])
  })

  it('does not let a future-dated entry remove a 59-day-old delivery or a 6-day-old spend entry', async () => {
    const now = BASE_NOW
    const s = await fresh(() => now)
    await s.addDelivery({ chatId: 'kept-59d', at: now - 59 * DAY_MS })
    await s.addDelivery({ chatId: 'future', at: now + 30 * DAY_MS })
    await s.addSpend(0.6, now - 6 * DAY_MS)
    await s.addSpend(0.2, now + 30 * DAY_MS)

    expect(s.deliveries()).toEqual([
      { chatId: 'kept-59d', at: now - 59 * DAY_MS },
      { chatId: 'future', at: now + 30 * DAY_MS }
    ])
    const raw = JSON.parse(await fs.readFile(filePath(), 'utf8'))
    expect(raw.spend).toEqual([
      { usd: 0.6, at: now - 6 * DAY_MS },
      { usd: 0.2, at: now + 30 * DAY_MS }
    ])
  })

  it('supports hold, unhold, and clearHeld across reloads', async () => {
    const s = await fresh()
    const h1 = sampleHeld({ runId: 'r1', chatId: 'c1', foundAt: 100 })
    const h2 = sampleHeld({ runId: 'r2', chatId: 'c2', foundAt: 200 })
    await s.hold(h1)
    await s.hold(h2)
    // Holding the same runId replaces the prior entry instead of duplicating it.
    await s.hold({ ...h1, body: 'Updated body' })
    expect(s.held()).toEqual([h2, { ...h1, body: 'Updated body' }])

    await s.unhold('r2')
    expect((await fresh()).held()).toEqual([{ ...h1, body: 'Updated body' }])

    await s.clearHeld()
    expect(s.held()).toEqual([])
    expect((await fresh()).held()).toEqual([])
  })

  it('forgetChat drops its read point and held findings without touching other chats or deliveries', async () => {
    const now = Date.UTC(2026, 5, 15, 14, 0)
    const s = await fresh()
    await s.setReadPoint('c1', 'item-1')
    await s.setReadPoint('c2', 'item-2')
    await s.hold(sampleHeld({ runId: 'r1', chatId: 'c1' }))
    await s.hold(sampleHeld({ runId: 'r2', chatId: 'c1' }))
    await s.hold(sampleHeld({ runId: 'r3', chatId: 'c2' }))
    await s.addDelivery({ chatId: 'c1', at: now })

    await s.forgetChat('c1')

    expect(s.readPoint('c1')).toBeNull()
    expect(s.readPoint('c2')).toBe('item-2')
    expect(s.held().map((h) => h.runId)).toEqual(['r3'])
    // Deliveries stay so deleting a chat does not reset the weekly cap.
    expect(s.deliveries()).toEqual([{ chatId: 'c1', at: now }])

    const reloaded = await fresh()
    expect(reloaded.readPoint('c1')).toBeNull()
    expect(reloaded.readPoint('c2')).toBe('item-2')
    expect(reloaded.held().map((h) => h.runId)).toEqual(['r3'])
    expect(reloaded.deliveries()).toEqual([{ chatId: 'c1', at: now }])
  })

  it('setReadPoints sets many read points in one write', async () => {
    const s = await fresh()
    await s.setReadPoint('c0', 'old')
    const writes = vi.spyOn(fs, 'rename')
    await s.setReadPoints(
      new Map([
        ['c0', 'new'],
        ['c1', 'i1'],
        ['c2', 'i2']
      ])
    )
    expect(writes).toHaveBeenCalledTimes(1)
    writes.mockRestore()
    const reloaded = await fresh()
    expect([reloaded.readPoint('c0'), reloaded.readPoint('c1'), reloaded.readPoint('c2')]).toEqual(['new', 'i1', 'i2'])
  })

  it('serializes concurrent writes on one chain so no update is lost', async () => {
    const now = Date.UTC(2026, 5, 15, 14, 0)
    const s = await fresh()
    await Promise.all([
      s.setSettings({ enabled: true, weeklyBudgetUsd: 4 }),
      s.setReadPoint('c1', 'i1'),
      s.setReadPoint('c2', 'i2'),
      s.addDelivery({ chatId: 'c1', at: now }),
      s.hold(sampleHeld({ runId: 'r1', chatId: 'c1', foundAt: now })),
      s.addSpend(0.5, now)
    ])

    const reloaded = await fresh()
    expect(reloaded.settings()).toEqual({ enabled: true, weeklyBudgetUsd: 4 })
    expect(reloaded.readPoint('c1')).toBe('i1')
    expect(reloaded.readPoint('c2')).toBe('i2')
    expect(reloaded.deliveries()).toEqual([{ chatId: 'c1', at: now }])
    expect(reloaded.held()).toHaveLength(1)
    expect(reloaded.spend(now)).toBeCloseTo(0.5)
  })

  it('returns copies so caller mutations do not affect stored state', async () => {
    const now = Date.UTC(2026, 5, 15, 14, 0)
    const s = await fresh()
    await s.addDelivery({ chatId: 'c1', at: now })
    await s.hold(sampleHeld({ runId: 'r1', chatId: 'c1', foundAt: now }))

    const settings = s.settings()
    settings.enabled = true
    const deliveries = s.deliveries()
    deliveries[0]!.chatId = 'mutated'
    deliveries.push({ chatId: 'extra', at: now })
    const held = s.held()
    held[0]!.body = 'mutated'

    expect(s.settings().enabled).toBe(false)
    expect(s.deliveries()).toEqual([{ chatId: 'c1', at: now }])
    expect(s.held()[0]!.body).toBe('A new update came out.')
  })
})
