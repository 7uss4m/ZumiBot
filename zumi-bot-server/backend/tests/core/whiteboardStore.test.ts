import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { emptyBoard, WB_JSON_MAX, type Board } from '@zumibot/shared/whiteboard'
import { WhiteboardError, WhiteboardStore } from '../../src/core/whiteboard/whiteboardStore'
import { isWindows } from '../support/platform'

let dir: string
let now: number

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-whiteboard-'))
  now = 1_700_000_000_000
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const make = (): WhiteboardStore => new WhiteboardStore(join(dir, 'whiteboards'), () => now)

const sampleBoard = (label = 'API'): Board => ({
  v: 1,
  shapes: [{ id: 's1', kind: 'box', x: 10, y: 20, w: 160, h: 70, label, color: 2 }],
  arrows: [],
  by: 'user',
  updatedAt: 0
})

test('a missing file reads as an empty board', async () => {
  expect(await make().get('chat-1')).toEqual(emptyBoard())
})

test('refuses an unsafe chat id on every method', async () => {
  const s = make()
  for (const bad of ['', '../escape', 'a/b', 'a\\b', 'chat with space', '.hidden']) {
    await expect(s.get(bad)).rejects.toThrow(WhiteboardError)
    await expect(s.save(bad, sampleBoard())).rejects.toThrow(WhiteboardError)
    await expect(s.apply(bad, sampleBoard(), 'agent')).rejects.toThrow(WhiteboardError)
    await expect(s.remove(bad)).rejects.toThrow(WhiteboardError)
  }
})

test('save writes mode 0600, re-parses the board, and a fresh store reads it back', async () => {
  const s = make()
  const saved = await s.save('chat-1', {
    shapes: [
      { id: 's1', kind: 'rect', x: 10.4, y: 20.6, w: 160, h: 70, label: 'Gateway', color: 3, extra: 'dropped' },
      { id: 'bad', kind: 'nope' }
    ],
    arrows: [{ id: 'e1', from: 's1', to: 'missing' }]
  })
  expect(saved).toEqual({
    v: 1,
    shapes: [{ id: 's1', kind: 'box', x: 10, y: 21, w: 160, h: 70, label: 'Gateway', color: 3 }],
    arrows: [],
    by: 'user',
    updatedAt: now
  })
  const file = join(dir, 'whiteboards', 'chat-1.json')
  if (!isWindows) expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
  expect(await make().get('chat-1')).toEqual(saved)
})

test('save refuses an oversized or invalid board', async () => {
  const s = make()
  await expect(s.save('chat-1', { nope: true })).rejects.toThrow('Invalid whiteboard.')
  const huge = {
    shapes: Array.from({ length: 300 }, (_, i) => ({
      id: `s${i}`,
      kind: 'box',
      label: 'x'.repeat(Math.ceil(WB_JSON_MAX / 200))
    }))
  }
  await expect(s.save('chat-1', huge)).rejects.toThrow('Whiteboard is too big.')
})

test('apply merges incoming shapes and arrows by id and stamps by and updatedAt', async () => {
  const s = make()
  await s.save('chat-1', sampleBoard('Old'))
  now += 500
  const merged = await s.apply(
    'chat-1',
    {
      shapes: [
        { id: 's1', kind: 'box', x: 10, y: 20, w: 160, h: 70, label: 'Updated', color: 4 },
        { id: 's2', kind: 'ellipse', x: 240, y: 20, w: 140, h: 80, label: 'DB', color: 5 }
      ],
      arrows: [{ id: 'e1', from: 's1', to: 's2', label: 'SQL' }]
    },
    'architect'
  )
  expect(merged.by).toBe('architect')
  expect(merged.updatedAt).toBe(now)
  expect(merged.shapes.map((x) => [x.id, x.label])).toEqual([
    ['s1', 'Updated'],
    ['s2', 'DB']
  ])
  expect(merged.arrows).toEqual([{ id: 'e1', from: 's1', to: 's2', label: 'SQL' }])
})

test('apply offsets auto-placed new shapes to the right of existing shapes and keeps reused shape geometry', async () => {
  const s = make()
  await s.save('chat-1', {
    shapes: [{ id: 's1', kind: 'box', x: 100, y: 50, w: 200, h: 90, label: 'User Box', color: 1 }],
    arrows: []
  })
  now += 500
  const merged = await s.apply(
    'chat-1',
    {
      shapes: [
        { id: 's1', kind: 'box', label: 'Agent Renamed', color: 3 },
        { id: 's2', kind: 'box', label: 'Agent New 1' },
        { id: 's3', kind: 'box', label: 'Agent New 2' }
      ],
      arrows: [{ id: 'e1', from: 's2', to: 's3', label: 'next' }]
    },
    'architect'
  )
  const byId = new Map(merged.shapes.map((x) => [x.id, x]))
  expect(byId.get('s1')).toMatchObject({ x: 100, y: 50, w: 200, h: 90, label: 'Agent Renamed', color: 3 })
  // Existing maxX = 100 + 200 = 300, gap = 80 -> 380; minY = 50.
  expect(byId.get('s2')).toMatchObject({ x: 380, y: 50, label: 'Agent New 1' })
  expect(byId.get('s3')).toMatchObject({ x: 620, y: 50, label: 'Agent New 2' })
})

test('a corrupt file is moved aside to .corrupt-<ms> and reads as empty', async () => {
  const wbDir = join(dir, 'whiteboards')
  await fs.mkdir(wbDir, { recursive: true })
  const file = join(wbDir, 'chat-1.json')
  await fs.writeFile(file, '{corrupt')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})

  const s = make()
  expect(await s.get('chat-1')).toEqual(emptyBoard())
  const aside = `${file}.corrupt-${now}`
  expect(await fs.readFile(aside, 'utf8')).toBe('{corrupt')
  if (!isWindows) expect((await fs.stat(aside)).mode & 0o777).toBe(0o600)
  await expect(fs.stat(file)).rejects.toThrow()
  expect(JSON.stringify(log.mock.calls)).not.toContain('{corrupt')
  expect(JSON.stringify(log.mock.calls)).not.toContain(dir)
  log.mockRestore()
})

test('remove deletes the board file and ignores a missing file', async () => {
  const s = make()
  await s.remove('chat-1')
  await s.save('chat-1', sampleBoard())
  await s.remove('chat-1')
  expect(await s.get('chat-1')).toEqual(emptyBoard())
  await expect(fs.stat(join(dir, 'whiteboards', 'chat-1.json'))).rejects.toThrow()
})

test('a non-ENOENT read error rethrows without moving the file', async () => {
  const s = make()
  await s.save('chat-1', sampleBoard())
  const spy = vi.spyOn(fs, 'readFile').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
  await expect(s.get('chat-1')).rejects.toMatchObject({ code: 'EACCES' })
  spy.mockRestore()
  expect((await s.get('chat-1')).shapes.map((x) => x.id)).toEqual(['s1'])
})
