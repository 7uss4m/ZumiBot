import { describe, expect, it, vi } from 'vitest'
import type { TurnEnd } from '@zumibot/shared/notify'
import { GOAL_CHECK_LEFT, goalPrompt } from '@zumibot/shared/reachGoal'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { GoalLoop } from '../../../src/core/goals/goalLoop'

function setup(over: Partial<ChatMeta> = {}, max?: number) {
  const meta: ChatMeta = {
    id: 'c1',
    agentName: 'dev',
    sessionId: null,
    cwd: '/w',
    title: 't',
    createdAt: 0,
    updatedAt: 0,
    inFlight: false,
    ...over
  }
  const items: ChatItem[] = [
    {
      type: 'user',
      id: 'u1',
      text: '/reach-goal all tests pass',
      ts: 1,
      command: { agent: 'dev', name: 'reach-goal', prompt: goalPrompt('all tests pass'), builtin: true }
    } as ChatItem
  ]
  const reply = (text: string) => items.push({ type: 'assistant', id: `a${items.length}`, text, ts: 2 } as ChatItem)
  const submit = vi.fn(async (_c: string, text: string, run: { processId: string; goal?: true }) => {
    items.push({ type: 'user', id: `n${items.length}`, text, ts: 3, run } as ChatItem)
  })
  const loop = new GoalLoop({
    get: async () => meta,
    items: async () => items,
    patch: async (_id, fn) => {
      const p = fn(meta)
      if (p) Object.assign(meta, p)
    },
    submit,
    now: () => 100
  })
  if (max !== undefined) meta.goal = undefined
  const turn = (o: Partial<TurnEnd> = {}): TurnEnd => ({ chatId: 'c1', agent: 'dev', outcome: 'ok', ...o })
  return { loop, meta, items, reply, submit, turn }
}

describe('GoalLoop', () => {
  it('a reply that reaches the goal on the first try ends it, with no nudge', async () => {
    const { loop, meta, reply, submit, turn } = setup()
    reply('All green.\nGoal reached.')
    expect(await loop.turnEnded(turn())).toBe(false)
    expect(submit).not.toHaveBeenCalled()
    expect(meta.goal).toMatchObject({ id: 'u1', text: 'all tests pass', tries: 1, status: 'reached' })
  })

  it('not yet: a hidden nudge sends the agent back, until it says reached', async () => {
    const { loop, meta, reply, submit, turn } = setup()
    reply('Goal not reached yet: 3 tests fail.')
    expect(await loop.turnEnded(turn())).toBe(true)
    expect(meta.goal).toMatchObject({ tries: 1, status: 'working', left: '3 tests fail' })
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![1]).toContain('try 2 of 15')
    expect(submit.mock.calls[0]![2]).toEqual({ processId: 'u1', goal: true })
    reply('Goal reached.')
    expect(await loop.turnEnded(turn())).toBe(false)
    expect(meta.goal).toMatchObject({ tries: 2, status: 'reached' })
    expect(meta.goal?.left).toBeUndefined()
  })

  describe('checkFailed', () => {
    it('opens a reached goal again, and the next reply is judged as a try', async () => {
      const { loop, meta, reply, turn } = setup()
      reply('Goal reached.')
      await loop.turnEnded(turn())
      const open = await loop.checkFailed('c1', false)
      expect(open).toMatchObject({ status: 'working', tries: 1, left: GOAL_CHECK_LEFT })
      expect(meta.goal).toMatchObject({ status: 'working', tries: 1 })
      reply('Fixed it.\nGoal reached.')
      expect(await loop.turnEnded(turn())).toBe(false)
      expect(meta.goal).toMatchObject({ status: 'reached', tries: 2 })
    })

    it('ends the goal as not reached when the check gives up or no tries are left', async () => {
      const a = setup()
      a.reply('Goal reached.')
      await a.loop.turnEnded(a.turn())
      expect(await a.loop.checkFailed('c1', true)).toBeNull()
      expect(a.meta.goal).toMatchObject({ status: 'gaveUp', left: GOAL_CHECK_LEFT })
      const b = setup({ goal: { id: 'u1', text: 'x', tries: 15, max: 15, status: 'reached', at: 1 } })
      expect(await b.loop.checkFailed('c1', false)).toBeNull()
      expect(b.meta.goal?.status).toBe('gaveUp')
    })

    it('leaves a goal that is not reached alone', async () => {
      for (const status of ['working', 'gaveUp', 'stopped'] as const) {
        const { loop, meta } = setup({ goal: { id: 'u1', text: 'x', tries: 1, max: 15, status, at: 1 } })
        expect(await loop.checkFailed('c1', false)).toBeNull()
        expect(meta.goal?.status).toBe(status)
      }
      expect(await setup().loop.checkFailed('c1', false)).toBeNull()
    })
  })

  it('gives up after the last try', async () => {
    const { loop, meta, reply, submit, turn } = setup()
    for (let i = 0; i < 15; i++) {
      reply('Goal not reached yet: still red.')
      await loop.turnEnded(turn())
    }
    expect(submit).toHaveBeenCalledTimes(14)
    expect(meta.goal).toMatchObject({ tries: 15, status: 'gaveUp', left: 'still red' })
    reply('anything')
    expect(await loop.turnEnded(turn())).toBe(false)
    expect(submit).toHaveBeenCalledTimes(14)
  })

  it('a stopped or failed turn stops the goal', async () => {
    for (const outcome of ['stopped', 'error'] as const) {
      const { loop, meta, reply, submit, turn } = setup()
      reply('partial')
      expect(await loop.turnEnded(turn({ outcome }))).toBe(false)
      expect(submit).not.toHaveBeenCalled()
      expect(meta.goal?.status).toBe('stopped')
    }
  })

  it('Stop ends a working goal and a later turn sends nothing; Dismiss removes an ended one', async () => {
    const { loop, meta, reply, submit, turn } = setup()
    reply('Goal not reached yet: x')
    await loop.turnEnded(turn())
    await loop.stop('c1')
    expect(meta.goal?.status).toBe('stopped')
    reply('Goal not reached yet: x')
    expect(await loop.turnEnded(turn())).toBe(false)
    expect(submit).toHaveBeenCalledTimes(1)
    await loop.stop('c1')
    expect(meta.goal).toBeUndefined()
  })

  it('a new /reach-goal replaces an ended goal', async () => {
    const { loop, meta, items, reply, turn } = setup()
    reply('Goal reached.')
    await loop.turnEnded(turn())
    items.push({
      type: 'user',
      id: 'u2',
      text: '/reach-goal lint is clean',
      ts: 9,
      command: { agent: 'dev', name: 'reach-goal', prompt: goalPrompt('lint is clean'), builtin: true }
    } as ChatItem)
    reply('Goal not reached yet: 4 warnings')
    expect(await loop.turnEnded(turn())).toBe(true)
    expect(meta.goal).toMatchObject({ id: 'u2', text: 'lint is clean', tries: 1, status: 'working' })
  })

  it('leaves chats with no goal, rooms, asks and workflows alone', async () => {
    const plain = setup()
    plain.items.splice(0, 1, { type: 'user', id: 'u1', text: 'hi', ts: 1 } as ChatItem)
    plain.reply('hello')
    expect(await plain.loop.turnEnded(plain.turn())).toBe(false)
    expect(plain.meta.goal).toBeUndefined()
    const room = setup({ group: { members: ['a'], role: '' } as unknown as ChatMeta['group'] })
    room.reply('Goal not reached yet: x')
    expect(await room.loop.turnEnded(room.turn())).toBe(false)
    for (const t of [{ asked: true }, { workflow: true }, { council: true }] as Partial<TurnEnd>[]) {
      const s = setup()
      s.reply('Goal not reached yet: x')
      expect(await s.loop.turnEnded(s.turn(t))).toBe(false)
      expect(s.submit).not.toHaveBeenCalled()
    }
  })
})

it('private goal replies never reach another turn while ordinary replies do', async () => {
  const sent: string[] = []
  for (const privateChat of [true, false]) {
    const { loop, items, turn, submit } = setup(privateChat ? { private: true } : {})
    const user = items[0]!
    if (user.type === 'user') user.text = `/reach-goal ${privateChat ? 'PRIVATE_GOAL' : 'OPEN_GOAL'}`
    items.push({ type: 'assistant', id: 'reply', ts: 2, text: `Goal not reached yet: ${privateChat ? 'PRIVATE_GOAL' : 'OPEN_GOAL'}` })
    await loop.turnEnded(turn())
    sent.push(...submit.mock.calls.map((c) => c[1]))
  }
  expect(sent.join('\n')).not.toContain('PRIVATE_GOAL')
  expect(sent.join('\n')).toContain('OPEN_GOAL')
})
