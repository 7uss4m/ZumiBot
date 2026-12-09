import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { emptyRatingsFile, RATING_TOMBSTONE_MS, type ReplyRating } from '@zumibot/shared/ratings'
import { RatingStore } from '../../src/core/ratings/ratingStore'
import { isWindows } from '../support/platform'

let dir: string
let path: string
let now: number

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-ratings-'))
  path = join(dir, 'ratings.json')
  now = 1_000_000_000_000
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const make = (): RatingStore => new RatingStore(path, () => now)
const rec = (itemId: string, o: Partial<ReplyRating> = {}): ReplyRating => ({
  chatId: 'c1',
  itemId,
  agent: 'alpha',
  rating: 'down',
  reply: 'hi',
  createdAt: now,
  updatedAt: now,
  ...o
})
const add =
  (...rs: ReplyRating[]) =>
  (f: ReturnType<typeof emptyRatingsFile>) => ({ ...f, ratings: [...f.ratings, ...rs] })

test('a missing file reads as empty', async () => {
  expect(await make().read()).toEqual(emptyRatingsFile())
})

test('a mutate writes mode 0600 and a re-read returns the same data', async () => {
  const s = make()
  await s.mutate(add(rec('i1', { note: 'too long', prompt: 'ask' })))
  if (!isWindows) expect((await fs.stat(path)).mode & 0o777).toBe(0o600)
  const again = await make().read()
  expect(again).toEqual({ v: 1, ratings: [rec('i1', { note: 'too long', prompt: 'ask' })] })
})

test('bad JSON is moved aside and the store starts empty', async () => {
  await fs.writeFile(path, '{bad')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = make()
  expect(await s.read()).toEqual(emptyRatingsFile())
  expect(await fs.readFile(`${path}.bad-${now}`, 'utf8')).toBe('{bad')
  if (!isWindows) expect((await fs.stat(`${path}.bad-${now}`)).mode & 0o777).toBe(0o600)
  await expect(fs.stat(path)).rejects.toThrow()
  expect(JSON.stringify(log.mock.calls)).not.toContain('{bad')
  expect(JSON.stringify(log.mock.calls)).not.toContain(dir)
  log.mockRestore()
})

test('a junk entry is dropped, good ones are kept, and duplicate keys keep the later updatedAt', async () => {
  const junk = [
    null,
    5,
    'x',
    [],
    {},
    { ...rec('a'), chatId: '' },
    { ...rec('b'), itemId: '' },
    { ...rec('c'), agent: 7 },
    { ...rec('d'), reply: null },
    { ...rec('e'), rating: 'meh' },
    { ...rec('f'), createdAt: 'x' },
    { ...rec('g'), updatedAt: null },
    { ...rec('h'), note: 123 },
    { ...rec('j'), prompt: false }
  ]
  const older = rec('dup', { rating: 'up', updatedAt: now - 10 })
  const newer = rec('dup', { rating: 'down', updatedAt: now })
  await fs.writeFile(path, JSON.stringify({ v: 1, ratings: [...junk, older, rec('ok'), newer] }))
  const got = await make().read()
  expect(got.ratings.map((r) => [r.itemId, r.rating])).toEqual([
    ['dup', 'down'],
    ['ok', 'down']
  ])
})

test('renameAgent moves only from, bumps updatedAt, and writes nothing when there is no match', async () => {
  const s = make()
  await s.renameAgent('alpha', 'gamma')
  await expect(fs.stat(path)).rejects.toThrow()

  await s.mutate(add(rec('i1', { agent: 'alpha', ratedAt: now }), rec('i2', { agent: 'other' })))
  now += 50
  await s.renameAgent('alpha', 'gamma')
  const f = await make().read()
  // ratedAt stays: Coach must not read a moved rating again.
  expect(f.ratings.find((r) => r.itemId === 'i1')).toMatchObject({ agent: 'gamma', updatedAt: now, ratedAt: now - 50 })
  expect(f.ratings.find((r) => r.itemId === 'i2')).toMatchObject({ agent: 'other', updatedAt: now - 50 })
})

test('the prune runs on write: an old tombstone is gone', async () => {
  const s = make()
  await s.mutate(
    add(
      rec('old-tomb', { rating: null, reply: '', updatedAt: now - RATING_TOMBSTONE_MS - 1 }),
      rec('recent-tomb', { rating: null, reply: '', updatedAt: now - 10 }),
      rec('live')
    )
  )
  const f = await make().read()
  expect(f.ratings.map((r) => r.itemId)).toEqual(['recent-tomb', 'live'])
})

test('a non-ENOENT read error rethrows without moving the file', async () => {
  const s = make()
  await s.mutate(add(rec('i1')))
  const spy = vi.spyOn(fs, 'readFile').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
  await expect(s.read()).rejects.toMatchObject({ code: 'EACCES' })
  spy.mockRestore()
  expect((await s.read()).ratings.map((r) => r.itemId)).toEqual(['i1'])
})
