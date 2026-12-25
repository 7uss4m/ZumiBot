import { describe, expect, it, vi } from 'vitest'
import { CHECK_REFUSALS, checkResultText } from '@zumibot/shared/chatCheck'
import type { TurnEnd } from '@zumibot/shared/notify'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { CheckLoop } from '../../../src/core/checks/checkLoop'
import type { RunEndEvent } from '../../../src/core/processes/processService'

const settle = () => new Promise((r) => setTimeout(r, 5))

function setup(over: Partial<ChatMeta> = {}, goalFailed?: (chatId: string, final: boolean) => Promise<string | null>) {
  const meta: ChatMeta = {
    id: 'c1',
    agentName: 'dev',
    sessionId: null,
    cwd: '/w',
    title: 't',
    createdAt: 0,
    updatedAt: 0,
    inFlight: false,
    check: { command: 'npm test', rounds: 2 },
    ...over
  }
  const items: ChatItem[] = [
    { type: 'user', id: 'u1', text: 'fix it', ts: 1 },
    { type: 'assistant', id: 'a1', text: 'done', ts: 2 } as ChatItem
  ]
  let n = 0
  let running = false
  const settled = vi.fn()
  const onEnded = vi.fn()
  const start = vi.fn(async () => `p_${String(++n).padStart(10, '0')}`)
  const stop = vi.fn(async () => {})
  const submit = vi.fn(async (_c: string, text: string, run: { processId: string }) => {
    // The hidden message lands in the chat as a run item, then the agent replies.
    items.push({ type: 'user', id: `r${n}`, text, ts: 3, run } as ChatItem)
    items.push({ type: 'assistant', id: `a${n}b`, text: 'fixed', ts: 4 } as ChatItem)
  })
  const loop = new CheckLoop({
    get: async () => meta,
    items: async () => items,
    patch: async (_id, fn) => {
      const p = fn(meta)
      if (p === null) return null
      Object.assign(meta, p)
      return meta
    },
    start,
    stop,
    submit,
    running: () => running,
    ...(goalFailed ? { goalFailed } : {}),
    settled,
    ended: onEnded,
    now: () => 100
  })
  const turn = (o: Partial<TurnEnd> = {}): TurnEnd => ({ chatId: 'c1', agent: 'dev', outcome: 'ok', ...o })
  const ended = (code: number | null, o: Partial<RunEndEvent> = {}): RunEndEvent => ({
    chatId: 'c1',
    id: meta.checkState?.processId ?? 'p_x',
    messageId: 'a1',
    command: 'npm test',
    cwd: '/w',
    agent: 'dev',
    startedAt: 1,
    endedAt: 2,
    end: code === null ? null : { kind: 'exit', code },
    outcome: code === 0 ? 'ok' : 'error',
    error: null,
    output: 'out\n',
    cut: false,
    check: true,
    ...o
  })
  return { loop, meta, items, start, stop, submit, turn, ended, settled, onEnded, setRunning: (v: boolean) => (running = v) }
}

describe('CheckLoop', () => {
  it('runs the check after a turn, on the reply', async () => {
    const { loop, meta, start, turn } = setup()
    loop.turnEnded(turn())
    await settle()
    expect(start).toHaveBeenCalledWith('c1', 'dev', 'a1', 'npm test')
    expect(meta.checkState).toEqual({ status: 'running', round: 0, processId: 'p_0000000001', at: 100 })
  })

  it('a pass sends nothing', async () => {
    const { loop, meta, submit, turn, ended, settled } = setup()
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(0))
    await settle()
    expect(submit).not.toHaveBeenCalled()
    expect(meta.checkState?.status).toBe('passed')
    expect(settled).toHaveBeenCalledWith('c1', 'passed')
  })

  it('a failure goes back to the agent, round by round, until the rounds run out', async () => {
    const { loop, meta, submit, start, turn, ended, settled } = setup()
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(1))
    await settle()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]![1]).toBe(
      checkResultText({ command: 'npm test', output: 'out\n', cut: false, end: { kind: 'exit', code: 1 }, round: 1, rounds: 2 })
    )
    expect(submit.mock.calls[0]![2]).toEqual({ processId: 'p_0000000001' })
    expect(meta.checkState).toMatchObject({ status: 'failing', round: 1 })
    // The agent's answer to the result is a retry turn: the count goes on.
    loop.turnEnded(turn())
    await settle()
    expect(start).toHaveBeenCalledTimes(2)
    expect(meta.checkState).toMatchObject({ status: 'running', round: 1, processId: 'p_0000000002' })
    loop.runEnded(ended(1))
    await settle()
    expect(submit).toHaveBeenCalledTimes(2)
    expect(meta.checkState).toMatchObject({ status: 'failing', round: 2 })
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(1))
    await settle()
    expect(submit).toHaveBeenCalledTimes(2)
    expect(meta.checkState).toMatchObject({ status: 'gaveUp', round: 2 })
    // Only the end for good is told: a failing round is not.
    expect(settled.mock.calls).toEqual([['c1', 'gaveUp']])
  })

  it('a failure opens the goal again and carries its note; giving up ends it', async () => {
    const goalFailed = vi.fn(async (_c: string, final: boolean) => (final ? null : 'GOAL NOTE'))
    const { loop, meta, items, submit, turn, ended } = setup({ check: { command: 'npm test', rounds: 1 } }, goalFailed)
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(1))
    await settle()
    expect(goalFailed).toHaveBeenLastCalledWith('c1', false)
    expect(submit.mock.calls[0]![1]).toMatch(/\n\nGOAL NOTE$/)
    // The goal sends a nudge in between: that turn still counts as a retry, so the rounds stay bounded.
    items.push({ type: 'user', id: 'g1', text: 'nudge', ts: 5, run: { processId: 'u1', goal: true } } as ChatItem)
    items.push({ type: 'assistant', id: 'g1a', text: 'Goal reached.', ts: 6 } as ChatItem)
    loop.turnEnded(turn())
    await settle()
    expect(meta.checkState).toMatchObject({ status: 'running', round: 1 })
    loop.runEnded(ended(1))
    await settle()
    expect(goalFailed).toHaveBeenLastCalledWith('c1', true)
    expect(meta.checkState?.status).toBe('gaveUp')
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('a pass leaves the goal alone', async () => {
    const goalFailed = vi.fn(async () => null)
    const { loop, turn, ended } = setup({}, goalFailed)
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(0))
    await settle()
    expect(goalFailed).not.toHaveBeenCalled()
  })

  it("the user's own message starts the count over", async () => {
    const { loop, meta, items, turn, ended } = setup()
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(1))
    await settle()
    items.push({ type: 'user', id: 'u2', text: 'try again', ts: 9 }, { type: 'assistant', id: 'a9', text: 'ok', ts: 10 } as ChatItem)
    loop.turnEnded(turn())
    await settle()
    expect(meta.checkState).toMatchObject({ status: 'running', round: 0 })
  })

  it('a new turn stops a check still running, and its late end is ignored', async () => {
    const { loop, meta, stop, submit, turn, ended } = setup()
    loop.turnEnded(turn())
    await settle()
    const first = meta.checkState!.processId!
    loop.turnEnded(turn())
    await settle()
    expect(stop).toHaveBeenCalledWith('c1', first)
    loop.runEnded(ended(1, { id: first }))
    await settle()
    expect(submit).not.toHaveBeenCalled()
    expect(meta.checkState?.status).toBe('running')
  })

  it('a check ending while a turn runs, or stopped by the user, sends nothing', async () => {
    const { loop, meta, submit, turn, ended, setRunning } = setup()
    loop.turnEnded(turn())
    await settle()
    setRunning(true)
    loop.runEnded(ended(1))
    await settle()
    expect(submit).not.toHaveBeenCalled()
    expect(meta.checkState?.status).toBe('stopped')
    setRunning(false)
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(null, { end: { kind: 'stopped', by: 'user' } }))
    await settle()
    expect(submit).not.toHaveBeenCalled()
    expect(meta.checkState?.status).toBe('stopped')
  })

  it('follows only an ok turn of a single chat', async () => {
    for (const [over, t] of [
      [{}, { outcome: 'stopped' }],
      [{}, { outcome: 'error' }],
      [{}, { workflow: true }],
      [{}, { asked: true }],
      [{ check: undefined }, {}],
      [{ group: { members: ['a'], role: '' } as unknown as ChatMeta['group'] }, {}],
      [{ archivedAt: 5 }, {}]
    ] as [Partial<ChatMeta>, Partial<TurnEnd>][]) {
      const { loop, start, turn } = setup(over)
      loop.turnEnded(turn(t))
      await settle()
      expect(start).not.toHaveBeenCalled()
    }
  })

  it('ignores the end of a process that is no check', async () => {
    const { loop, submit, turn, ended } = setup()
    loop.turnEnded(turn())
    await settle()
    loop.runEnded(ended(1, { check: undefined }))
    await settle()
    expect(submit).not.toHaveBeenCalled()
  })

  describe('set', () => {
    it('refuses a bad check and a room', async () => {
      await expect(setup().loop.set('c1', { command: '', rounds: 3 })).rejects.toThrow()
      await expect(setup().loop.set('c1', { command: 'x', rounds: 0 })).rejects.toThrow(CHECK_REFUSALS.rounds)
      const room = setup({ group: { members: ['a'], role: '' } as unknown as ChatMeta['group'] })
      await expect(room.loop.set('c1', { command: 'x', rounds: 1 })).rejects.toThrow(CHECK_REFUSALS.room)
    })

    it('a new command clears the state and stops the running check; new rounds alone keep it', async () => {
      const { loop, meta, stop, turn } = setup()
      loop.turnEnded(turn())
      await settle()
      await loop.set('c1', { command: 'npm test', rounds: 5 })
      expect(meta.check).toEqual({ command: 'npm test', rounds: 5 })
      expect(meta.checkState?.status).toBe('running')
      expect(stop).not.toHaveBeenCalled()
      await loop.set('c1', { command: 'npm run lint', rounds: 5 })
      expect(meta.checkState).toBeUndefined()
      expect(stop).toHaveBeenCalledWith('c1', 'p_0000000001')
      await loop.set('c1', null)
      expect(meta.check).toBeUndefined()
    })
  })
})

describe('proof check lifecycle', () => {
  it('reports a pass once, including duplicate process ends', async () => {
    const s = setup()
    s.loop.turnEnded(s.turn())
    await settle()
    const event = s.ended(0)
    s.loop.runEnded(event)
    s.loop.runEnded(event)
    await settle()
    expect(s.onEnded.mock.calls).toEqual([['c1', 'passed', false]])
  })
  it('reports refused starts without changing settled', async () => {
    const s = setup()
    s.start.mockRejectedValueOnce(new Error('refused'))
    expect(await s.loop.rerun('c1')).toBe(false)
    expect(s.onEnded.mock.calls).toEqual([['c1', 'notRun', true]])
    expect(s.settled).not.toHaveBeenCalled()
  })
  it('keeps rerun on follow-up rounds', async () => {
    const s = setup()
    expect(await s.loop.follows(s.turn())).toBe(true)
    expect(await s.loop.rerun('c1')).toBe(true)
    s.loop.runEnded(s.ended(1))
    await settle()
    s.loop.turnEnded(s.turn())
    await settle()
    s.loop.runEnded(s.ended(0))
    await settle()
    expect(s.onEnded.mock.calls).toEqual([['c1', 'passed', true]])
  })
  it.each([null, { command: 'other', rounds: 2 }])('reports clearing or replacing once', async (check) => {
    const s = setup()
    s.loop.turnEnded(s.turn())
    await settle()
    const event = s.ended(0)
    await s.loop.set('c1', check)
    s.loop.runEnded(event)
    await settle()
    expect(s.onEnded.mock.calls).toEqual([['c1', 'notRun', false]])
  })
  it('does not report a check superseded by a running turn', async () => {
    const s = setup()
    s.loop.turnEnded(s.turn())
    await settle()
    s.setRunning(true)
    s.loop.runEnded(s.ended(0))
    await settle()
    expect(s.onEnded).not.toHaveBeenCalled()
  })
})
