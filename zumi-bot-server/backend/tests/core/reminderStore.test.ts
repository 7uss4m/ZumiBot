import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REMINDER_TOMBSTONE_MS, type Reminder } from '@zumibot/shared/reminders'
import { REMINDERS_FILE, ReminderStore } from '../../src/core/reminders/reminderStore'

const DAY = 86_400_000
const NOW = 1_800_000_000_000

const rem = (id: string, over: Partial<Reminder> = {}): Reminder => ({
  id,
  text: `text ${id}`,
  at: NOW + 60_000,
  target: { kind: 'none' },
  setBy: 'user',
  via: 'composer',
  createdAt: NOW,
  firedAt: null,
  late: false,
  snoozes: 0,
  done: null,
  updatedAt: NOW,
  ...over
})

let dir: string
let file: string

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'reminders-'))
  file = join(dir, REMINDERS_FILE)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const store = () => new ReminderStore(file, { now: () => NOW })

describe('ReminderStore', () => {
  it('load of a missing file is empty and makes no file', async () => {
    const s = store()
    await s.load()
    expect(s.list()).toEqual([])
    expect(s.rev()).toBe(0)
    expect(await fs.readdir(dir)).toEqual([])
  })

  it("put then a new store's load reads it back; the file mode is 0o600", async () => {
    const s = store()
    await s.load()
    await s.put(rem('a'))
    expect(s.get('a')).toEqual(rem('a'))
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    const s2 = store()
    await s2.load()
    expect(s2.list()).toEqual([rem('a')])
    expect(s2.rev()).toBe(1)
    expect(s2.get('nope')).toBeNull()
  })

  it('a corrupt file is moved to reminders.json.bak-<now> and reads empty', async () => {
    await fs.writeFile(file, '{ not json')
    const s = store()
    await s.load()
    expect(s.list()).toEqual([])
    expect(await fs.readFile(`${file}.bak-${NOW}`, 'utf8')).toBe('{ not json')
    await expect(fs.stat(file)).rejects.toThrow()
  })

  it('a file that is not an object with an items array is corrupt too', async () => {
    await fs.writeFile(file, JSON.stringify({ v: 1, rev: 3, items: 'x' }))
    const s = store()
    await s.load()
    expect(s.list()).toEqual([])
    await expect(fs.stat(`${file}.bak-${NOW}`)).resolves.toBeTruthy()
  })

  it('an item failing isReminder is dropped on load, the rest kept', async () => {
    await fs.writeFile(file, JSON.stringify({ v: 1, rev: 4, items: [rem('a'), { id: 'b' }, 7, rem('c')] }))
    const s = store()
    await s.load()
    expect(s.list().map((r) => r.id)).toEqual(['a', 'c'])
    expect(s.rev()).toBe(4)
  })

  it('a tombstone older than 30 days is pruned at load; one 29 days old is kept', async () => {
    const old = rem('old', { done: { at: NOW - REMINDER_TOMBSTONE_MS - 1, how: 'done' } })
    const fresh = rem('fresh', { done: { at: NOW - 29 * DAY, how: 'cancelled' } })
    const before = JSON.stringify({ v: 1, rev: 2, items: [old, fresh] })
    await fs.writeFile(file, before)
    const s = store()
    await s.load()
    expect(s.list().map((r) => r.id)).toEqual(['fresh'])
    // Pruning writes nothing until the next mutation.
    expect(await fs.readFile(file, 'utf8')).toBe(before)
  })

  it('writes keep order: put a, then update a, then the file holds the update; rev is 2', async () => {
    const s = store()
    await s.load()
    const p = s.put(rem('a'))
    const u = s.update('a', (r) => ({ ...r, text: 'changed', snoozes: 1 }))
    await Promise.all([p, u])
    const body = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(body.v).toBe(1)
    expect(body.rev).toBe(2)
    expect(body.items).toEqual([{ ...rem('a'), text: 'changed', snoozes: 1 }])
    expect(s.rev()).toBe(2)
  })

  it('update returning null, or of an unknown id, changes and writes nothing', async () => {
    const s = store()
    await s.load()
    await s.put(rem('a'))
    expect(await s.update('a', () => null)).toBeNull()
    expect(await s.update('zzz', (r) => r)).toBeNull()
    expect(s.get('a')).toEqual(rem('a'))
    expect(s.rev()).toBe(1)
    expect(JSON.parse(await fs.readFile(file, 'utf8')).rev).toBe(1)
  })

  it('put replaces an item with the same id; update returns the new item', async () => {
    const s = store()
    await s.load()
    await s.put(rem('a'))
    await s.put(rem('a', { text: 'again' }))
    expect(s.list()).toHaveLength(1)
    const r = await s.update('a', (x) => ({ ...x, late: true }))
    expect(r?.late).toBe(true)
    expect(s.get('a')?.text).toBe('again')
  })

  it('list returns copies, so a caller cannot change the store', async () => {
    const s = store()
    await s.load()
    await s.put(rem('a'))
    s.list()[0]!.text = 'hacked'
    s.get('a')!.text = 'hacked'
    expect(s.get('a')?.text).toBe('text a')
  })

  it('a failed write rejects its caller but the next write still runs', async () => {
    const s = new ReminderStore(join(dir, 'missing-dir', 'sub', REMINDERS_FILE), { now: () => NOW })
    await s.load()
    await fs.mkdir(join(dir, 'missing-dir'))
    await fs.writeFile(join(dir, 'missing-dir', 'sub'), 'a file, not a folder')
    await expect(s.put(rem('a'))).rejects.toThrow()
    await fs.rm(join(dir, 'missing-dir', 'sub'))
    await s.put(rem('b'))
    expect(JSON.parse(await fs.readFile(join(dir, 'missing-dir', 'sub', REMINDERS_FILE), 'utf8')).items.map((r: Reminder) => r.id)).toEqual(
      ['a', 'b']
    )
  })
})
