import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Transfers } from '../../../src/core/teleport/transfers'

let dir: string
let now = 1
let logs: string[]
const mk = (free = 1e12) => new Transfers({ dir, now: () => now, log: (l) => logs.push(l), free: async () => free })
const base = { id: 'trip', kind: 'take', peer: 'p', chatId: 'c', phase: 'receiving', prev: null } as const

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'transfers-'))
  logs = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

it('adds pieces only at the end and checks the digest', async () => {
  const t = mk()
  await t.create(base)
  expect(await t.append('trip', 1, Buffer.from('abc'))).toEqual({ ok: false, size: 0 })
  expect(await t.append('trip', 0, Buffer.from('abc'))).toEqual({ ok: true, size: 3 })
  expect(await t.append('trip', 0, Buffer.from('abc'))).toEqual({ ok: false, size: 3 })
  expect((await t.piece('trip', 1)).toString()).toBe('bc')
  expect(await t.verify('trip', '0'.repeat(64))).toBe(false)
  expect(await t.verify('trip', createHash('sha256').update('abc').digest('hex'))).toBe(true)
})

it('lets only one of two changes of a phase win, and takes no piece once cancelled', async () => {
  const t = mk()
  await t.create(base)
  const [a, b] = await Promise.all([
    t.update('trip', { phase: 'placing' }, ['receiving']),
    t.update('trip', { phase: 'cancelled' }, ['receiving'])
  ])
  expect(a?.phase).toBe('placing')
  expect(b).toBeNull()
  await t.update('trip', { phase: 'cancelled' })
  expect((await t.append('trip', 0, Buffer.from('x'))).ok).toBe(false)
})

it('is read back after a restart, sweeps strays and keeps recovery data', async () => {
  const t = mk()
  await t.create(base)
  await t.append('trip', 0, Buffer.from('abc'))
  await t.create({ ...base, id: 'old' })
  await t.update('old', { phase: 'done' })
  await mkdir(join(dir, 'place-x'))
  await writeFile(join(dir, 'place-x/recovery.json'), '{}')
  await mkdir(join(dir, 'capture-y'))
  const again = mk()
  await again.load()
  expect(again.get('trip')?.phase).toBe('receiving')
  expect(await again.size('trip')).toBe(3)
  expect((await readdir(dir)).sort()).toEqual(['old', 'place-x', 'trip'])
  expect(logs).toHaveLength(1)
  now += 31 * 24 * 3600_000
  await mk().load()
  expect((await readdir(dir)).sort()).toEqual(['place-x', 'trip'])
})

it('says when a package does not fit', async () => {
  expect(await mk(10).fits(1)).toBe(false)
  expect(await mk().fits(1)).toBe(true)
})
