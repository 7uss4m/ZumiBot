import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Board } from '@zumibot/shared/whiteboard'
import { mergeHandlerAreas } from '../../src/rpc/handlers'
import { createWhiteboardHandlers } from '../../src/rpc/handlers/whiteboardHandlers'
import { wireWhiteboard } from '../../src/wiring/whiteboard'

const board = (label = 'Box'): Board => ({
  v: 1,
  shapes: [{ id: 's1', kind: 'box', x: 0, y: 0, w: 160, h: 70, label, color: 1 }],
  arrows: [],
  by: 'user',
  updatedAt: 0
})

let dir: string
let broadcasts: { event: string; payload: unknown }[]
let knownChats: Set<string>

const makeHandlers = () => {
  const { whiteboard } = wireWhiteboard(
    {
      dataDir: dir,
      broadcast: (e) => broadcasts.push(e)
    },
    {
      chats: {
        get: async (id) => (knownChats.has(id) ? ({ id } as ChatMeta) : null)
      }
    }
  )
  return mergeHandlerAreas([createWhiteboardHandlers({ whiteboard })])
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-wb-rpc-'))
  broadcasts = []
  knownChats = new Set(['c1'])
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('whiteboard handlers', () => {
  it('validates arguments before reaching the store', async () => {
    const h = makeHandlers()
    await expect(h['whiteboard:get'](42)).rejects.toThrow(TypeError)
    await expect(h['whiteboard:get']('')).rejects.toThrow('chatId must not be empty')
    await expect(h['whiteboard:save']('c1', null)).rejects.toThrow('board must be an object')
    await expect(h['whiteboard:save']('c1', [])).rejects.toThrow('board must be an object')
    await expect(h['whiteboard:apply']('c1', board(), '')).rejects.toThrow('by must be 1 to 100 characters')
    await expect(h['whiteboard:apply']('c1', board(), 'a'.repeat(101))).rejects.toThrow(TypeError)
    expect(broadcasts).toEqual([])
  })

  it('refuses an unknown chat on get, save, and apply', async () => {
    const h = makeHandlers()
    await expect(h['whiteboard:get']('gone')).rejects.toThrow('That chat is gone.')
    await expect(h['whiteboard:save']('gone', board())).rejects.toThrow('That chat is gone.')
    await expect(h['whiteboard:apply']('gone', board(), 'agent')).rejects.toThrow('That chat is gone.')
    expect(broadcasts).toEqual([])
  })

  it('gets, saves, applies, and broadcasts only chatId on changes', async () => {
    const h = makeHandlers()
    const initial = (await h['whiteboard:get']('c1')) as Board
    expect(initial.shapes).toEqual([])
    expect(broadcasts).toEqual([])

    const saved = (await h['whiteboard:save']('c1', board('Start'))) as Board
    expect(saved.shapes).toHaveLength(1)
    expect(saved.shapes[0]!.label).toBe('Start')
    expect(broadcasts).toEqual([{ event: 'whiteboard:changed', payload: { chatId: 'c1' } }])

    const applied = (await h['whiteboard:apply'](
      'c1',
      { shapes: [{ id: 's2', kind: 'note', x: 200, y: 0, w: 180, h: 120, label: 'Note', color: 2 }], arrows: [] },
      'architect'
    )) as Board
    expect(applied.by).toBe('architect')
    expect(applied.shapes.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(broadcasts).toEqual([
      { event: 'whiteboard:changed', payload: { chatId: 'c1' } },
      { event: 'whiteboard:changed', payload: { chatId: 'c1' } }
    ])
  })
})
