import { describe, expect, it } from 'vitest'
import { SWITCH_ENGINES } from '@zumibot/shared/engine'
import type { ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'
import { continueOn, engineReturnPatch, holdPatch, switchPatch, undoSwitch, type ContinueOnDeps } from '../../src/core/chat/engineSwitch'
import { CHAT_BUSY, NOT_WAITING } from '../../src/core/chat/limitResumes'

const chat = (extra: Partial<ChatMeta> = {}): ChatMeta =>
  ({
    id: 'c1',
    agentName: 'coder',
    sessionId: 'sess-claude',
    cwd: '/work',
    title: 'Old work',
    createdAt: 1,
    updatedAt: 1,
    inFlight: false,
    ...extra
  }) as ChatMeta

describe.each(SWITCH_ENGINES)('switchPatch to %s', (target) => {
  it('keeps the chat, clears the session so the next turn reseeds, and remembers when Claude may run it again', () => {
    expect(switchPatch(chat({ next: { at: 'p' } }), target, 9_000)).toEqual({
      engine: target,
      engineReturn: { at: 9_000, once: true },
      sessionId: null,
      sessionEngine: undefined,
      next: { seed: true },
      context: undefined
    })
  })

  it('omits the return time when the reset is unknown, and still reseeds a chat Claude never gave a session', () => {
    expect(switchPatch(chat({ sessionId: null }), target, undefined)).toEqual({
      engine: target,
      engineReturn: { once: true },
      sessionId: null,
      sessionEngine: undefined,
      next: { seed: true },
      context: undefined
    })
  })

  it('does nothing for a room or a chat already on that engine', () => {
    expect(switchPatch(chat({ group: { members: [] } as never }), target, 1)).toBeNull()
    expect(switchPatch(chat({ engine: target }), target, 1)).toBeNull()
  })
})

it('switchPatch moves a chat on from one engine to another, dropping the first engine thread', () => {
  const onCodex = chat({ engine: 'codex', engineReturn: { at: 5_000 }, sessionId: 'thread', sessionEngine: 'codex' })
  expect(switchPatch(onCodex, 'agy', 5_000)).toEqual({
    engine: 'agy',
    engineReturn: { at: 5_000, once: true },
    sessionId: null,
    sessionEngine: undefined,
    next: { seed: true },
    context: undefined
  })
})

describe('undoSwitch', () => {
  it('restores the Claude session and drops the override', () => {
    const src = chat({ sessionId: 'sess-claude', next: { at: 'p' } })
    const switched = chat({ ...switchPatch(src, 'agy', 9_000) })
    expect(undoSwitch(switched, src, 'agy')).toEqual({
      engine: undefined,
      engineReturn: undefined,
      sessionId: 'sess-claude',
      sessionEngine: undefined,
      next: { at: 'p' },
      context: undefined
    })
  })

  it('puts a moved-on chat back on the engine it had moved to, with its thread and return time', () => {
    const src = chat({ engine: 'codex', engineReturn: { at: 5_000 }, sessionId: 'thread', sessionEngine: 'codex' })
    const switched = chat({ ...src, ...switchPatch(src, 'agy', 5_000) })
    expect(undoSwitch(switched, src, 'agy')).toEqual({
      engine: 'codex',
      engineReturn: { at: 5_000 },
      sessionId: 'thread',
      sessionEngine: 'codex',
      next: undefined,
      context: undefined
    })
  })

  it('does nothing once the chat is no longer that switch, or its turn has started', () => {
    expect(undoSwitch(chat(), chat(), 'codex')).toBeNull()
    const src = chat({ sessionId: 'sess-claude' })
    expect(undoSwitch(chat({ engine: 'codex', engineReturn: { at: 9_000 }, sessionId: null }), src, 'codex')).toBeNull()
    // Another switch took over meanwhile.
    expect(undoSwitch(chat({ engine: 'codex', engineReturn: { once: true } }), src, 'agy')).toBeNull()
  })
})

describe.each(SWITCH_ENGINES)('engineReturnPatch and holdPatch on %s', (engine) => {
  const moved = (at?: number): ChatMeta =>
    chat({ engine, sessionId: 'thread', sessionEngine: engine, engineReturn: { ...(at !== undefined ? { at } : {}) } })

  it('stays while the button turn has not started, even after the limit time', () => {
    const held = moved(5_000)
    held.engineReturn = { at: 5_000, once: true }
    expect(engineReturnPatch(held, 9_000)).toBeNull()
    expect(holdPatch(held)).toEqual({ engineReturn: { at: 5_000 } })
    const unknown = moved()
    unknown.engineReturn = { once: true }
    expect(engineReturnPatch(unknown, 9_000)).toBeNull()
    expect(holdPatch(unknown)).toEqual({ engineReturn: {} })
    expect(holdPatch(moved(5_000))).toBeNull()
  })

  it('reseeds on Claude once the limit time has passed', () => {
    expect(engineReturnPatch(moved(5_000), 5_000)).toEqual({
      engine: undefined,
      engineReturn: undefined,
      sessionId: null,
      sessionEngine: undefined,
      next: { seed: true },
      context: undefined
    })
  })

  it('stays before that time, or when no time was stored', () => {
    expect(engineReturnPatch(moved(5_000), 4_999)).toBeNull()
    expect(engineReturnPatch(moved(), 9_000)).toBeNull()
    expect(engineReturnPatch(chat(), 9_000)).toBeNull()
  })
})

describe('continueOn', () => {
  const limitItems = (resetsAt: number): ChatItem[] => [
    { type: 'user', id: 'u1', text: 'go', ts: 1 } as ChatItem,
    { type: 'error', id: 'e1', text: 'limit', ts: 2, limit: { resetsAt } } as unknown as ChatItem
  ]
  const harness = (start: ChatMeta, o: { items?: ChatItem[]; running?: boolean; continueNow?: () => Promise<void> } = {}) => {
    let cur = start
    const pushes: ChatPush[] = []
    const sent: string[] = []
    const d: ContinueOnDeps = {
      store: {
        get: async () => cur,
        loadItems: async () => o.items ?? [],
        patchInPlace: async (_id, f) => {
          const p = f(cur)
          if (!p) return null
          cur = { ...cur, ...p }
          return cur
        }
      } as ContinueOnDeps['store'],
      push: (p) => pushes.push(p),
      isRunning: () => o.running ?? false,
      continueNow: async (id) => {
        sent.push(id)
        await o.continueNow?.()
      },
      now: () => 1_000
    }
    return { d, pushes, sent, cur: () => cur }
  }

  it('switches a waiting chat to the picked engine, returning at the wait time, and continues at once', async () => {
    const h = harness(chat({ resume: { at: 7_000 } as ChatMeta['resume'] }))
    const meta = await continueOn(h.d, h.cur(), 'agy')
    expect(meta).toMatchObject({ engine: 'agy', engineReturn: { at: 7_000, once: true }, sessionId: null })
    expect(h.sent).toEqual(['c1'])
    expect(h.pushes).toHaveLength(1)
  })

  it('takes the return time from the last turn limit when nothing waits, and sends nothing', async () => {
    const h = harness(chat(), { items: limitItems(8) })
    const meta = await continueOn(h.d, h.cur(), 'codex')
    expect(meta.engine).toBe('codex')
    expect(meta.engineReturn?.at).toBeGreaterThan(0)
    expect(h.sent).toEqual([])
  })

  it('keeps the first return time when a moved chat moves on to another engine', async () => {
    const h = harness(chat({ engine: 'codex', engineReturn: { at: 5_000 }, sessionId: 'thread', sessionEngine: 'codex' }), {
      items: limitItems(99_999)
    })
    const meta = await continueOn(h.d, h.cur(), 'agy')
    expect(meta).toMatchObject({ engine: 'agy', engineReturn: { at: 5_000, once: true }, sessionId: null })
  })

  it('refuses a busy chat before any write', async () => {
    for (const start of [chat({ inFlight: true }), chat({ compacting: true } as Partial<ChatMeta>)]) {
      const h = harness(start)
      await expect(continueOn(h.d, h.cur(), 'agy')).rejects.toThrow(CHAT_BUSY)
      expect(h.cur().engine).toBeUndefined()
    }
    const h = harness(chat(), { running: true })
    await expect(continueOn(h.d, h.cur(), 'codex')).rejects.toThrow(CHAT_BUSY)
    expect(h.pushes).toEqual([])
  })

  it('refuses the engine the chat already runs on', async () => {
    const h = harness(chat({ engine: 'agy', engineReturn: {} }))
    await expect(continueOn(h.d, h.cur(), 'agy')).rejects.toThrow('This chat already runs on Antigravity.')
  })

  it('undoes the switch when the continue finds the chat busy before the turn started', async () => {
    const src = chat({
      engine: 'codex',
      engineReturn: { at: 5_000 },
      sessionId: 'thread',
      sessionEngine: 'codex',
      resume: { at: 5_000 } as ChatMeta['resume']
    })
    const h = harness(src, {
      continueNow: async () => {
        throw new Error(CHAT_BUSY)
      }
    })
    await expect(continueOn(h.d, h.cur(), 'agy')).rejects.toThrow(CHAT_BUSY)
    expect(h.cur()).toMatchObject({ engine: 'codex', engineReturn: { at: 5_000 }, sessionId: 'thread', sessionEngine: 'codex' })
  })

  it('leaves the switch when the wait already ended', async () => {
    const h = harness(chat({ resume: { at: 7_000 } as ChatMeta['resume'] }), {
      continueNow: async () => {
        throw new Error(NOT_WAITING)
      }
    })
    const meta = await continueOn(h.d, h.cur(), 'agy')
    expect(meta.engine).toBe('agy')
  })
})
