import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_NIGHT_SHIFT, SHIFTS_KEPT, type ShiftRecord } from '@zumibot/shared/nightShift'
import { NIGHT_SHIFT_FILE, NightShiftStore } from '../../../src/core/nightShift/nightShiftStore'

const rec = (id: string, over: Partial<ShiftRecord> = {}): ShiftRecord => ({
  id,
  startedAt: Number(id.replace(/\D/g, '')) || 1,
  endsAt: 1_000_000,
  endedAt: 5,
  budgetUsd: 20,
  limitUsd: 20,
  cards: [],
  capHitAt: null,
  reportAt: null,
  summary: null,
  costUsd: null,
  ...over
})

let file: string
beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), 'nightshift-')), NIGHT_SHIFT_FILE)
})

describe('NightShiftStore', () => {
  it('starts on defaults with no shifts when the file is missing', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    expect(s.settings()).toEqual(DEFAULT_NIGHT_SHIFT)
    expect(s.shifts()).toEqual([])
    expect(s.open()).toBeNull()
  })

  it('round-trips settings and a record through the file', async () => {
    const a = new NightShiftStore(file)
    await a.load()
    await a.saveSettings({ ...DEFAULT_NIGHT_SHIFT, enabled: true, maxAtOnce: 4 })
    await a.put(rec('s1'))
    const b = new NightShiftStore(file)
    await b.load()
    expect(b.settings()).toEqual({ ...DEFAULT_NIGHT_SHIFT, enabled: true, maxAtOnce: 4 })
    expect(b.get('s1')).toEqual(rec('s1'))
    expect(JSON.parse(await readFile(file, 'utf8')).v).toBe(1)
  })

  it('writes the file 0600', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await s.put(rec('s1'))
    // Windows has no Unix mode bits.
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('keeps the newest SHIFTS_KEPT and drops the oldest on the next put', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    for (let i = 1; i <= SHIFTS_KEPT + 1; i++) await s.put(rec(`s${i}`))
    expect(s.shifts()).toHaveLength(SHIFTS_KEPT)
    expect(s.get('s1')).toBeNull()
    expect(s.shifts()[0].id).toBe(`s${SHIFTS_KEPT + 1}`)
  })

  it('counts a deleted tombstone toward the kept shifts', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await s.put(rec('s1', { deletedAt: 9 }))
    for (let i = 2; i <= SHIFTS_KEPT + 1; i++) await s.put(rec(`s${i}`))
    expect(s.get('s1')).toBeNull()
  })

  it('loads defaults from a corrupt file without throwing', async () => {
    await writeFile(file, '{not json')
    const s = new NightShiftStore(file)
    await expect(s.load()).resolves.toBeUndefined()
    expect(s.settings()).toEqual(DEFAULT_NIGHT_SHIFT)
    expect(s.shifts()).toEqual([])
  })

  it('falls back to default settings when the settings object is broken, keeping the shifts', async () => {
    await writeFile(file, JSON.stringify({ v: 1, settings: { start: 'nope' }, shifts: [rec('s1')] }))
    const s = new NightShiftStore(file)
    await s.load()
    expect(s.settings()).toEqual(DEFAULT_NIGHT_SHIFT)
    expect(s.get('s1')).not.toBeNull()
  })

  it('drops a shift record missing id, startedAt or endsAt', async () => {
    const { id: _i, ...noId } = rec('s9')
    const { startedAt: _s, ...noStart } = rec('s8')
    const { endsAt: _e, ...noEnd } = rec('s7')
    await writeFile(file, JSON.stringify({ v: 1, shifts: [noId, noStart, noEnd, rec('s1')] }))
    const s = new NightShiftStore(file)
    await s.load()
    expect(s.shifts().map((r) => r.id)).toEqual(['s1'])
  })

  it('fills fields an older record lacks with safe values', async () => {
    await writeFile(file, JSON.stringify({ v: 1, shifts: [{ id: 's1', startedAt: 1, endsAt: 2 }] }))
    const s = new NightShiftStore(file)
    await s.load()
    expect(s.get('s1')).toMatchObject({ endedAt: null, cards: [], capHitAt: null, reportAt: null, summary: null, costUsd: null })
  })

  it('defaults what a stored card lacks and drops cards that are not objects', async () => {
    const cards = [
      { todoId: 'a', startedAt: 5 },
      'junk',
      null,
      7,
      { chatIds: ['x'] },
      { todoId: 'b', startedAt: 1, chatIds: ['c1', 3], messageIds: 'no', ciSends: 2, nudged: true, skipped: 'Why', pr: { state: 'opened' } }
    ]
    await writeFile(file, JSON.stringify({ v: 1, shifts: [{ id: 's1', startedAt: 1, endsAt: 2, cards }] }))
    const s = new NightShiftStore(file)
    await s.load()
    expect(s.get('s1')!.cards).toEqual([
      { todoId: 'a', startedAt: 5, chatIds: [], attempts: false, ciSends: 0, nudged: false, messageIds: [] },
      {
        todoId: 'b',
        startedAt: 1,
        chatIds: ['c1'],
        attempts: false,
        ciSends: 2,
        nudged: true,
        messageIds: [],
        skipped: 'Why',
        pr: { state: 'opened' }
      }
    ])
  })

  it('coerces archivedAt, deletedAt and startedBy; a wrong type is dropped', async () => {
    await writeFile(
      file,
      JSON.stringify({
        v: 1,
        shifts: [
          { id: 's1', startedAt: 1, endsAt: 2, archivedAt: 'x', deletedAt: null, startedBy: 'robot' },
          { id: 's2', startedAt: 2, endsAt: 3, archivedAt: 9, deletedAt: 10, startedBy: 'now' }
        ]
      })
    )
    const s = new NightShiftStore(file)
    await s.load()
    const a = s.get('s1')!
    expect(a.archivedAt).toBeUndefined()
    expect(a.deletedAt).toBeUndefined()
    expect(a.startedBy).toBeUndefined()
    expect(s.get('s2')).toMatchObject({ archivedAt: 9, deletedAt: 10, startedBy: 'now' })
  })

  it('open() returns only the record with endedAt null', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await s.put(rec('s1'))
    expect(s.open()).toBeNull()
    await s.put(rec('s2', { endedAt: null }))
    expect(s.open()?.id).toBe('s2')
  })

  it('lists newest first and replaces a record with the same id', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await s.put(rec('s1'))
    await s.put(rec('s2'))
    await s.put(rec('s1', { costUsd: 3 }))
    expect(s.shifts().map((r) => r.id)).toEqual(['s2', 's1'])
    expect(s.get('s1')?.costUsd).toBe(3)
  })

  it('update() applies fn, persists, and returns null for an unknown id', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await s.put(rec('s1'))
    expect((await s.update('s1', (r) => ({ ...r, costUsd: 7 })))?.costUsd).toBe(7)
    expect(await s.update('nope', (r) => r)).toBeNull()
    const b = new NightShiftStore(file)
    await b.load()
    expect(b.get('s1')?.costUsd).toBe(7)
  })

  it('ownIds() lists every kept id', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await s.put(rec('s1'))
    await s.put(rec('s2'))
    expect([...s.ownIds()].sort()).toEqual(['s1', 's2'])
  })

  it('serializes concurrent puts so the file ends with all of them', async () => {
    const s = new NightShiftStore(file)
    await s.load()
    await Promise.all([s.put(rec('s1')), s.put(rec('s2')), s.put(rec('s3'))])
    const b = new NightShiftStore(file)
    await b.load()
    expect(b.shifts()).toHaveLength(3)
  })
})
