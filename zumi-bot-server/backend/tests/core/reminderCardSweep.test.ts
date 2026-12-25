import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { isOpen, type Reminder } from '@zumibot/shared/reminders'
import { createCardSweep } from '../../src/core/reminders/cardSweep'
import { ReminderService } from '../../src/core/reminders/reminderService'
import { ChatStore } from '../../src/core/store/chatStore'
import { wireTodos, type TodosNeeds } from '../../src/wiring/todos'

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
}

describe('createCardSweep', () => {
  it('a call runs a sweep and closes with the open ids', async () => {
    const closed: string[][] = []
    const sweep = createCardSweep({
      openCardIds: async () => new Set(['a', 'b']),
      close: async (read) => (closed.push([...(await read())]), 0),
      log: () => {}
    })
    await sweep.run()
    expect(closed).toEqual([['a', 'b']])
  })

  it('two board changes during one sweep cause exactly one more sweep', async () => {
    let reads = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const sweep = createCardSweep({
      openCardIds: async () => {
        reads++
        if (reads === 1) await gate
        return new Set()
      },
      close: async (read) => (await read(), 0),
      log: () => {}
    })
    sweep()
    await flush()
    sweep()
    sweep()
    release()
    await flush()
    expect(reads).toBe(2)
  })

  it('a failed read is logged without text and the next sweep still runs', async () => {
    const logs: string[] = []
    let fail = true
    const sweep = createCardSweep({
      openCardIds: async () => {
        if (fail) throw new Error('secret card title')
        return new Set()
      },
      close: async (read) => (await read(), 0),
      log: (l) => logs.push(l)
    })
    await sweep.run()
    expect(logs).toEqual(['reminders: card sweep failed'])
    fail = false
    await sweep.run()
    expect(logs).toHaveLength(1)
  })

  it('a synchronous throw cannot wedge it', async () => {
    const logs: string[] = []
    let n = 0
    const sweep = createCardSweep({
      openCardIds: () => {
        if (n++ === 0) throw new Error('boom')
        return Promise.resolve(new Set<string>())
      },
      close: async (read) => (await read(), 0),
      log: (l) => logs.push(l)
    })
    await sweep.run()
    await sweep.run()
    expect(logs).toEqual(['reminders: card sweep failed'])
    expect(n).toBe(2)
  })
})

describe('the board sweep (wireTodos)', () => {
  let dir: string
  let store: ChatStore
  let items: Map<string, Reminder>
  let reminders: ReminderService
  let events: unknown[]
  let logs: string[]
  let undos: (() => Promise<void>)[]
  let errSpy: typeof console.error
  let closeThrows: boolean

  const seed = (id: string, cardId: string): void => {
    items.set(id, {
      id,
      text: 'private reminder text',
      at: Date.now() + 3_600_000,
      target: { kind: 'card', id: cardId },
      setBy: 'user',
      via: 'card',
      createdAt: 1,
      firedAt: null,
      late: false,
      snoozes: 0,
      done: null,
      updatedAt: 1
    })
  }

  const wire = async () => {
    const needs: TodosNeeds = {
      chats: store,
      files: { copyFiles: async () => {}, removeChat: async () => {} } as unknown as TodosNeeds['files'],
      tmp: { ensure: async () => dir },
      nightShiftStore: { open: () => [], settings: () => ({}) } as unknown as TodosNeeds['nightShiftStore'],
      fireChatEvent: () => {},
      scrubOf: () => new Map(),
      setTodoPush: () => {},
      watches: () => ({}) as never,
      timeZone: async () => 'UTC',
      reminders: {
        add: () => Promise.reject(new Error('unused')),
        closeCardsNotIn: (readOpen) => {
          if (closeThrows) return Promise.reject(new Error('disk full'))
          return reminders.closeCardsNotIn(readOpen)
        }
      }
    }
    const ctx = {
      config: { mode: 'local' as const, origin: '' },
      out: () => {},
      broadcast: (e: unknown) => void events.push(e),
      undo: { push: (_l: string, fn: () => Promise<void>) => void undos.push(fn), unwind: async () => {} }
    }
    return wireTodos(ctx as unknown as Parameters<typeof wireTodos>[0], needs)
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-cardsweep-'))
    store = new ChatStore(dir)
    items = new Map()
    events = []
    logs = []
    undos = []
    closeThrows = false
    reminders = new ReminderService({
      store: {
        list: () => [...items.values()].map((r) => structuredClone(r)),
        get: (id) => (items.has(id) ? structuredClone(items.get(id)!) : null),
        put: async (r) => void items.set(r.id, structuredClone(r)),
        update: async (id, fn) => {
          const cur = items.get(id)
          const next = cur ? fn(structuredClone(cur)) : null
          if (!next) return null
          items.set(id, structuredClone(next))
          return structuredClone(next)
        }
      },
      deliver: () => {},
      changed: () => {},
      now: Date.now,
      newId: () => 'x',
      setTimer: () => ({ clear: () => {} })
    })
    errSpy = console.error
    console.error = (...a: unknown[]) => void logs.push(a.join(' '))
  })
  afterEach(async () => {
    console.error = errSpy
    for (const u of undos) await u()
    await fs.rm(dir, { recursive: true, force: true })
  })

  const newCard = async (todos: Awaited<ReturnType<typeof wire>>['todos'], text: string): Promise<string> => {
    await todos.userAdd(text)
    return (await todos.list(null)).items.find((i) => i.text === text)!.id
  }

  it('sweep closes reminders of a card an agent ticked', async () => {
    const { todos, sweepCards } = await wire()
    const open = await newCard(todos, 'Keep open')
    const ticked = await newCard(todos, 'Tick me')
    const removed = await newCard(todos, 'Remove me')
    seed('r-open', open)
    seed('r-ticked', ticked)
    seed('r-removed', removed)
    await todos.agentCheck('chat', 'alpha', 'turn-1', [ticked], true)
    await todos.agentRemove('chat', 'alpha', 'turn-1', [removed])
    await sweepCards.run()
    expect(items.get('r-ticked')!.done).toMatchObject({ how: 'target-closed' })
    expect(items.get('r-removed')!.done).toMatchObject({ how: 'target-closed' })
    expect(isOpen(items.get('r-open')!)).toBe(true)
  })

  it('a card moved to the Done column closes its reminders too', async () => {
    const { todos, sweepCards } = await wire()
    const id = await newCard(todos, 'Move me')
    seed('r1', id)
    await todos.userStatus(id, 'done')
    await sweepCards.run()
    expect(items.get('r1')!.done).toMatchObject({ how: 'target-closed' })
  })

  it('sweep failure is logged, onChanged still broadcasts', async () => {
    const { todos, sweepCards } = await wire()
    const id = await newCard(todos, 'Tick me')
    seed('r1', id)
    closeThrows = true
    events.length = 0
    logs.length = 0
    await todos.userCheck([id], true)
    await sweepCards.run()
    expect(events).toEqual([{ event: 'todos:changed', payload: { rev: expect.any(Number) } }])
    expect(logs).toContain('reminders: card sweep failed')
    expect(logs.join('\n')).not.toMatch(/private|disk full/)
    expect(isOpen(items.get('r1')!)).toBe(true)
  })

  it('recover-time sweep closes reminders of missing cards', async () => {
    const { todos, sweepCards } = await wire()
    const id = await newCard(todos, 'Still here')
    seed('r-here', id)
    seed('r-missing', 'card-removed-while-off')
    await sweepCards.run()
    expect(isOpen(items.get('r-here')!)).toBe(true)
    expect(items.get('r-missing')!.done).toMatchObject({ how: 'target-closed' })
  })
})
