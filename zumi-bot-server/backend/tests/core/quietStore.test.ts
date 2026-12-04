import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { DEFAULT_QUIET_HOURS, type QuietHoursInput } from '@zumibot/shared/notify'
import { QuietStore } from '../../src/core/notify/quietStore'

let dir: string
const hoursFile = () => join(dir, 'quiet-hours.json')
const summaryFile = () => join(dir, 'quiet-summary.json')
const exists = (f: string) =>
  fs.access(f).then(
    () => true,
    () => false
  )
const input: QuietHoursInput = { enabled: true, start: '22:30', end: '06:45', days: [1, 2, 3] }

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-quiet-store-'))
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

describe('QuietStore quiet hours', () => {
  it('a missing file reads as DEFAULT_QUIET_HOURS', async () => {
    expect(await new QuietStore(dir).settings()).toEqual(DEFAULT_QUIET_HOURS)
    expect(DEFAULT_QUIET_HOURS.enabled).toBe(false)
  })

  it('a damaged file reads as disabled', async () => {
    const store = new QuietStore(dir)
    await fs.writeFile(hoursFile(), '{ not json')
    expect((await store.settings()).enabled).toBe(false)
    await fs.writeFile(hoursFile(), JSON.stringify({ enabled: true, start: '25:00', end: '07:00', days: [] }))
    expect(await store.settings()).toEqual(DEFAULT_QUIET_HOURS)
  })

  it('a read error that is not "missing" is rethrown, never read as no data', async () => {
    await fs.mkdir(hoursFile()) // readFile throws EISDIR
    await expect(new QuietStore(dir).settings()).rejects.toThrow()
  })

  it('save stamps updatedAt and reads back', async () => {
    const store = new QuietStore(dir)
    const saved = await store.save(input, 1234)
    expect(saved).toEqual({ ...input, updatedAt: 1234 })
    expect(await new QuietStore(dir).settings()).toEqual({ ...input, updatedAt: 1234 })
  })

  it('save keeps the days sorted', async () => {
    expect((await new QuietStore(dir).save({ ...input, days: [3, 1, 2] }, 1)).days).toEqual([1, 2, 3])
  })

  it('save rejects bad HH:MM, empty days and days outside 0-6, and writes nothing', async () => {
    const store = new QuietStore(dir)
    const bad: unknown[] = [
      { ...input, start: '7:00' },
      { ...input, end: '24:00' },
      { ...input, start: '12:60' },
      { ...input, days: [] },
      { ...input, days: [7] },
      { ...input, days: [-1] },
      { ...input, days: [1, 1] },
      { ...input, days: [1.5] },
      { ...input, enabled: 'yes' },
      null
    ]
    for (const b of bad) await expect(store.save(b as QuietHoursInput, 1)).rejects.toThrow(TypeError)
    expect(await exists(hoursFile())).toBe(false)
  })

  it('save calls the onChange listener after the write', async () => {
    const store = new QuietStore(dir)
    let seen: unknown = null
    store.onChange(() => void (seen = 'called'))
    await store.save(input, 5)
    expect(seen).toBe('called')
  })

  it('a throwing listener does not fail a save that was written', async () => {
    const store = new QuietStore(dir)
    store.onChange(() => {
      throw new Error('boom')
    })
    await expect(store.save(input, 5)).resolves.toEqual({ ...input, updatedAt: 5 })
    expect((await new QuietStore(dir).settings()).updatedAt).toBe(5)
  })

  it('reads days sorted, like save', async () => {
    await fs.writeFile(hoursFile(), JSON.stringify({ ...input, days: [3, 1, 2], updatedAt: 4 }))
    expect((await new QuietStore(dir).settings()).days).toEqual([1, 2, 3])
  })
})

describe('QuietStore last summary', () => {
  it('lastSummaryAt is 0 when none, and is kept in quiet-summary.json, not quiet-hours.json', async () => {
    const store = new QuietStore(dir)
    expect(await store.lastSummaryAt()).toBe(0)
    await store.setLastSummaryAt(777)
    expect(await store.lastSummaryAt()).toBe(777)
    expect(JSON.parse(await fs.readFile(summaryFile(), 'utf8'))).toEqual({ lastSummaryAt: 777 })
    expect(await exists(hoursFile())).toBe(false)
    await store.save(input, 9)
    expect(JSON.parse(await fs.readFile(hoursFile(), 'utf8'))).not.toHaveProperty('lastSummaryAt')
    expect(await store.lastSummaryAt()).toBe(777)
  })

  it('a damaged summary file reads as 0', async () => {
    await fs.writeFile(summaryFile(), 'nope')
    expect(await new QuietStore(dir).lastSummaryAt()).toBe(0)
    await fs.writeFile(summaryFile(), JSON.stringify({ lastSummaryAt: 'x' }))
    expect(await new QuietStore(dir).lastSummaryAt()).toBe(0)
  })
})
