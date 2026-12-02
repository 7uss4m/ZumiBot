import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { emptyCoachFile, type CoachProposal } from '@zumibot/shared/coach'
import { CoachStore } from '../../src/core/coach/coachStore'
import { isWindows } from '../support/platform'

let dir: string
let path: string
let now: number

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-coach-'))
  path = join(dir, 'coach.json')
  now = 1_000_000
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const make = (): CoachStore => new CoachStore(path, () => now)
const prop = (id: string, o: Partial<CoachProposal> = {}): CoachProposal => ({
  id,
  chatId: 'c1',
  chatTitle: 't',
  agent: 'alpha',
  quote: 'q',
  rule: 'Use pnpm.',
  target: 'agent',
  scope: 'alpha',
  createdAt: now,
  status: 'pending',
  updatedAt: now,
  ...o
})
const add =
  (...ps: CoachProposal[]) =>
  (f: ReturnType<typeof emptyCoachFile>) => ({ ...f, proposals: [...f.proposals, ...ps] })

test('a missing file reads as empty', async () => {
  expect(await make().read()).toEqual(emptyCoachFile())
})

test('writes 0600 and reads back', async () => {
  const s = make()
  await s.mutate(add(prop('p1')))
  if (!isWindows) expect((await fs.stat(path)).mode & 0o777).toBe(0o600)
  const again = await make().read()
  expect(again.v).toBe(1)
  expect(again.proposals.map((p) => p.id)).toEqual(['p1'])
})

test('agents() is empty before read and follows writes', async () => {
  const s = make()
  await s.mutate(add(prop('p1')))
  const fresh = make()
  expect(fresh.agents()).toEqual([])
  await fresh.read()
  expect(fresh.agents()).toEqual(['alpha'])
  await fresh.mutate((f) => ({ ...f, agents: { beta: { on: true, since: 1 } } }))
  expect(fresh.agents().sort()).toEqual(['alpha', 'beta'])
})

test('agents lists names with pending proposals or entries, not decided ones alone', async () => {
  const s = make()
  await s.mutate(
    add(
      prop('p1', { agent: 'a' }),
      prop('p2', { agent: 'b', status: 'dismissed', decidedAt: now }),
      prop('p3', { agent: 'c', status: 'applied', decidedAt: now })
    )
  )
  await s.mutate((f) => ({ ...f, agents: { d: { on: false, since: 5 } } }))
  expect(s.agents().sort()).toEqual(['a', 'd'])
})

test('mutate returning null leaves the file absent', async () => {
  const s = make()
  const got = await s.mutate(() => null)
  expect(got).toEqual(emptyCoachFile())
  await expect(fs.stat(path)).rejects.toThrow()
})

test('mutate runs in order, each seeing the one before', async () => {
  const s = make()
  await Promise.all([s.mutate(add(prop('p1'))), s.mutate(add(prop('p2'))), s.mutate(add(prop('p3')))])
  expect((await make().read()).proposals.map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
})

test('a failing mutate does not stop the queue', async () => {
  const s = make()
  const bad = s.mutate(() => {
    throw new Error('boom')
  })
  await expect(bad).rejects.toThrow('boom')
  await s.mutate(add(prop('p1')))
  expect((await make().read()).proposals).toHaveLength(1)
})

test('every write prunes: old decided proposals and expired undo text go', async () => {
  const s = make()
  const day = 86_400_000
  await s.mutate(
    add(
      prop('old', { status: 'dismissed', decidedAt: now - 91 * day, createdAt: now - 91 * day }),
      prop('applied', {
        status: 'applied',
        decidedAt: now - 2 * day,
        applied: { target: 'agent', path: '/p', before: 'a', after: 'b', at: now - 2 * day }
      })
    )
  )
  const f = await make().read()
  expect(f.proposals.map((p) => p.id)).toEqual(['applied'])
  expect(f.proposals[0].applied).toEqual({ target: 'agent', path: '/p', at: now - 2 * day })
})

test('renameAgent moves proposals, scopes equal to the old name, and the agents entry', async () => {
  const s = make()
  await s.mutate((f) => ({
    ...f,
    proposals: [
      prop('p1'),
      prop('p2', { status: 'dismissed', decidedAt: now }),
      prop('p3', { scope: '/repo/CLAUDE.md', target: 'project' }),
      prop('p4', { agent: 'other', scope: 'other' })
    ],
    agents: { alpha: { on: true, since: 7 }, other: { on: true, since: 8 } }
  }))
  now += 50
  await s.renameAgent('alpha', 'gamma')
  const f = await make().read()
  const by = (id: string) => f.proposals.find((p) => p.id === id)!
  expect([by('p1').agent, by('p1').scope]).toEqual(['gamma', 'gamma'])
  expect(by('p2').agent).toBe('gamma')
  expect([by('p3').agent, by('p3').scope]).toEqual(['gamma', '/repo/CLAUDE.md'])
  expect([by('p4').agent, by('p4').scope]).toEqual(['other', 'other'])
  // Sync's winner is the later updatedAt: a moved proposal must beat the other machine's old copy.
  expect(by('p1').updatedAt).toBe(now)
  expect(by('p4').updatedAt).toBe(now - 50)
  expect(f.agents).toEqual({ gamma: { on: true, since: 7 }, other: { on: true, since: 8 } })
  expect(s.agents().sort()).toEqual(['gamma', 'other'])
})

test('renameAgent with nothing to move writes nothing', async () => {
  const s = make()
  await s.renameAgent('alpha', 'gamma')
  await expect(fs.stat(path)).rejects.toThrow()
})

test('forgetAgents drops pending proposals and agents entries of those names, keeps decided ones', async () => {
  const s = make()
  await s.mutate((f) => ({
    ...f,
    proposals: [
      prop('p1'),
      prop('p2', { status: 'dismissed', decidedAt: now }),
      prop('p3', { status: 'applied', decidedAt: now }),
      prop('p4', { agent: 'other', scope: 'other' })
    ],
    agents: { alpha: { on: true, since: 7 }, other: { on: true, since: 8 } }
  }))
  await s.forgetAgents(['alpha'])
  const f = await make().read()
  expect(f.proposals.map((p) => p.id)).toEqual(['p2', 'p3', 'p4'])
  expect(Object.keys(f.agents)).toEqual(['other'])
})

test('a file that is not ours is moved aside and reads empty', async () => {
  await fs.writeFile(path, '{not json')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = make()
  expect(await s.read()).toEqual(emptyCoachFile())
  expect(await fs.readFile(`${path}.bad-${now}`, 'utf8')).toBe('{not json')
  if (!isWindows) expect((await fs.stat(`${path}.bad-${now}`)).mode & 0o777).toBe(0o600)
  await expect(fs.stat(path)).rejects.toThrow()
  // The log line carries no file content or path.
  expect(JSON.stringify(log.mock.calls)).not.toContain('not json')
  expect(JSON.stringify(log.mock.calls)).not.toContain(dir)
  await s.mutate(add(prop('p1')))
  expect((await make().read()).proposals.map((p) => p.id)).toEqual(['p1'])
  expect(await fs.readFile(`${path}.bad-${now}`, 'utf8')).toBe('{not json')
  log.mockRestore()
})

test('valid JSON of the wrong shape is kept aside too, and a file with no agents reads as none', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await fs.writeFile(path, JSON.stringify({ v: 1, proposals: 'x' }))
  expect(await make().read()).toEqual(emptyCoachFile())
  expect(await fs.readFile(`${path}.bad-${now}`, 'utf8')).toContain('"proposals":"x"')
  await fs.writeFile(path, JSON.stringify({ v: 1, proposals: [prop('p1')] }))
  const f = await make().read()
  expect(f.agents).toEqual({})
  expect(f.proposals).toHaveLength(1)
  log.mockRestore()
})

test('a read error other than a missing file rethrows and leaves the file and memory alone', async () => {
  const s = make()
  await s.mutate(add(prop('p1')))
  const before = await fs.readFile(path, 'utf8')
  const spy = vi.spyOn(fs, 'readFile').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
  await expect(s.read()).rejects.toMatchObject({ code: 'EACCES' })
  await expect(s.mutate(add(prop('p2')))).rejects.toMatchObject({ code: 'EACCES' })
  expect(s.agents()).toEqual(['alpha']) // memory unchanged
  spy.mockRestore()
  expect(await fs.readFile(path, 'utf8')).toBe(before)
  const names = await fs.readdir(dir)
  expect(names.filter((n) => n.includes('.bad-'))).toEqual([])
  // The queue is not stuck, and nothing was lost.
  expect((await s.read()).proposals.map((p) => p.id)).toEqual(['p1'])
})

test('junk proposal entries are dropped on read', async () => {
  const junk = [
    null,
    5,
    'x',
    [],
    {},
    { ...prop('a'), id: 7 },
    { ...prop('b'), agent: undefined },
    { ...prop('c'), rule: null },
    { ...prop('d'), createdAt: 'x' },
    { ...prop('e'), updatedAt: undefined }
  ]
  await fs.writeFile(path, JSON.stringify({ v: 1, proposals: [...junk, prop('ok')], agents: {} }))
  const s = make()
  expect((await s.read()).proposals.map((p) => p.id)).toEqual(['ok'])
  await s.mutate((f) => f) // a later write does not throw on the junk either
})

test('what read returns is a copy: changing it does not change the store', async () => {
  const s = make()
  await s.mutate(add(prop('p1')))
  const f = await s.read()
  f.proposals.length = 0
  expect(s.agents()).toEqual(['alpha'])
  expect((await s.read()).proposals).toHaveLength(1)
})
