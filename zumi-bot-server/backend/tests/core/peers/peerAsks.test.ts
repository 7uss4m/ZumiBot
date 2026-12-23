import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PEER_CAPS, PEER_V, type PeerAskBody, type PeerSideBody } from '@zumibot/shared/peers'
import { PEER_LIVE_MAX, PeerAskRegistry, PeerLimitError, type PeerFinal, type PeerStateReport } from '../../../src/core/peers/peerAsks'
import type { InboundPeer } from '../../../src/core/peers/peerStore'

const peer = (id: string): InboundPeer => ({
  id,
  label: `l-${id}`,
  mine: false,
  teleport: false,
  agents: ['Bob'],
  auto: false,
  sendWithoutOk: false,
  dailyCap: 20,
  addedAt: 0,
  lastUsedAt: null,
  asks: null
})
const body = (askId: string): PeerAskBody => ({
  v: PEER_V,
  askId,
  agent: 'Bob',
  message: 'hi',
  from: { agent: 'Ann', chatKey: 'a'.repeat(32) },
  chain: []
})
const sideBody = (sideId: string): PeerSideBody => ({
  v: PEER_V,
  sideId,
  agent: 'Bob',
  question: 'q?',
  from: { agent: 'Ann', chatKey: 'a'.repeat(32) }
})

interface Run {
  peerId: string
  askId: string
  signal: AbortSignal
  onState: (s: PeerStateReport) => void
  finish: (f: PeerFinal) => void
  fail: (e: unknown) => void
}

// A fake run: it ends when the test says so, or with `stopped` once its signal aborts (like the real one).
function setup() {
  const runs: Run[] = []
  const sides: Run[] = []
  const make = (list: Run[], p: InboundPeer, id: string, signal: AbortSignal, onState: Run['onState']) =>
    new Promise<PeerFinal>((resolve, reject) => {
      signal.addEventListener('abort', () => resolve({ state: 'stopped' }))
      list.push({ peerId: p.id, askId: id, signal, onState, finish: resolve, fail: reject })
    })
  const reg = new PeerAskRegistry({
    run: (p, b, signal, onState) => make(runs, p, b.askId, signal, onState),
    side: (p, b, signal, onState) => make(sides, p, b.sideId, signal, onState ?? (() => undefined)),
    bootId: 'boot1',
    timers: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) }
  })
  return { reg, runs, sides }
}

// A run's end reaches the registry through a few promise ticks.
const settle = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('PeerAskRegistry', () => {
  it('start answers working with the boot id and no chat id yet', () => {
    const { reg } = setup()
    expect(reg.start(peer('p1'), body('a1'))).toEqual({ v: PEER_V, bootId: 'boot1', state: 'working', pending: 0, chatId: '' })
  })

  it('a second start with the same askId does not run twice', () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    const again = reg.start(peer('p1'), body('a1'))
    expect(runs).toHaveLength(1)
    expect(again.state).toBe('working')
  })

  it('the same askId from another peer is another ask', () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    reg.start(peer('p2'), body('a1'))
    expect(runs).toHaveLength(2)
  })

  it('a poll returns at once when the state changed since the last answer', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].onState({ state: 'waiting', pending: 1, chatId: 'c9' })
    const p = await reg.poll('p1', 'a1', 25)
    expect(p).toMatchObject({ state: 'waiting', pending: 1, chatId: 'c9' })
  })

  it('a waiting poll wakes on a change', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    let got: unknown = 'none'
    void reg.poll('p1', 'a1', 25).then((p) => (got = p))
    await vi.advanceTimersByTimeAsync(5000)
    expect(got).toBe('none')
    runs[0].onState({ state: 'waiting', pending: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(got).toMatchObject({ state: 'waiting', pending: 1, chatId: '' })
  })

  it('a poll with no change returns the same state after the wait, clamped to the cap', async () => {
    const { reg } = setup()
    reg.start(peer('p1'), body('a1'))
    let got: unknown = 'none'
    void reg.poll('p1', 'a1', 9999).then((p) => (got = p))
    await vi.advanceTimersByTimeAsync(PEER_CAPS.waitS * 1000 - 1)
    expect(got).toBe('none')
    await vi.advanceTimersByTimeAsync(1)
    expect(got).toMatchObject({ state: 'working', pending: 0 })
  })

  it('a poll with a wait of 0 or less answers at once', async () => {
    const { reg } = setup()
    reg.start(peer('p1'), body('a1'))
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'working' })
    expect(await reg.poll('p1', 'a1', -5)).toMatchObject({ state: 'working' })
    expect(await reg.poll('p1', 'a1', Number.NaN)).toMatchObject({ state: 'working' })
  })

  it('a change that repeats the same state still counts once, then the next poll waits', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].onState({ state: 'waiting', pending: 1 })
    await reg.poll('p1', 'a1', 25)
    let got: unknown = 'none'
    void reg.poll('p1', 'a1', 25).then((p) => (got = p))
    await vi.advanceTimersByTimeAsync(1000)
    expect(got).toBe('none')
    await vi.advanceTimersByTimeAsync(25_000)
    expect(got).toMatchObject({ state: 'waiting' })
  })

  it('an update that changes nothing does not wake a poll', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    let got: unknown = 'none'
    void reg.poll('p1', 'a1', 25).then((p) => (got = p))
    runs[0].onState({ state: 'working', pending: 0 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(got).toBe('none')
    await vi.advanceTimersByTimeAsync(25_000)
    expect(got).not.toBe('none')
  })

  it('an unknown id gives null, and so does another peer id', async () => {
    const { reg } = setup()
    reg.start(peer('p1'), body('a1'))
    expect(await reg.poll('p1', 'nope', 0)).toBeNull()
    expect(await reg.poll('p2', 'a1', 0)).toBeNull()
    expect(await reg.pollSide('p1', 'a1', 0)).toBeNull()
  })

  it("another peer cannot stop a peer's ask", async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    reg.stop('p2', 'a1')
    expect(runs[0].signal.aborted).toBe(false)
    reg.stop('p1', 'a1')
    expect(runs[0].signal.aborted).toBe(true)
    await settle()
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'stopped' })
  })

  it('maps each final to a poll', async () => {
    const { reg, runs } = setup()
    const cases: [PeerFinal, object][] = [
      [
        { state: 'done', reply: 'yes' },
        { state: 'done', reply: 'yes' }
      ],
      [{ state: 'stopped' }, { state: 'stopped' }],
      [{ state: 'failed' }, { state: 'failed' }],
      [{ state: 'busy' }, { state: 'busy' }],
      [
        { state: 'limited', resetsAt: 1234 },
        { state: 'limited', resetsAt: 1234 }
      ],
      [{ refusal: 'notExposed' }, { state: 'failed', refusal: 'notExposed' }]
    ]
    for (const [i, [fin, want]] of cases.entries()) {
      reg.start(peer('p1'), body(`a${i}`))
      runs[i].finish(fin)
      const p = await reg.poll('p1', `a${i}`, 25)
      expect(p).toMatchObject({ v: PEER_V, bootId: 'boot1', chatId: '', ...want })
    }
  })

  it('limited without a reset time leaves resetsAt out', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].finish({ state: 'limited', resetsAt: null })
    await settle()
    const p = await reg.poll('p1', 'a1', 0)
    expect(p).toMatchObject({ state: 'limited' })
    expect(p).not.toHaveProperty('resetsAt')
  })

  it('a final keeps the chat id the run reported', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].onState({ state: 'working', pending: 0, chatId: 'c1' })
    runs[0].finish({ state: 'done', reply: 'ok' })
    await settle()
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'done', chatId: 'c1' })
  })

  it('a final wakes a waiting poll, and a late update does not undo it', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    let got: unknown = 'none'
    void reg.poll('p1', 'a1', 25).then((p) => (got = p))
    runs[0].finish({ state: 'done', reply: 'ok' })
    await vi.advanceTimersByTimeAsync(0)
    expect(got).toMatchObject({ state: 'done', reply: 'ok' })
    runs[0].onState({ state: 'waiting', pending: 2 })
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'done' })
  })

  it('a run that throws is failed, and the error does not leak', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].fail(new Error('secret path /home/x'))
    await settle()
    const p = await reg.poll('p1', 'a1', 0)
    expect(p).toMatchObject({ state: 'failed' })
    expect(JSON.stringify(p)).not.toContain('secret')
  })

  it('a run that throws at once is failed too', async () => {
    const reg = new PeerAskRegistry({
      run: () => {
        throw new Error('boom')
      },
      side: () => Promise.resolve({ state: 'done', reply: '' }),
      bootId: 'b'
    })
    reg.start(peer('p1'), body('a1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'failed' })
  })

  it('stops a run nobody has polled for the idle time', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1)
    expect(runs[0].signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(runs[0].signal.aborted).toBe(true)
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'stopped' })
  })

  it('a poll resets the idle clock', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1000)
    await reg.poll('p1', 'a1', 0)
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1000)
    expect(runs[0].signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(runs[0].signal.aborted).toBe(true)
  })

  it('a held waiting ask that keeps being polled is never stopped', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].onState({ state: 'waiting', pending: 1 })
    let polls = 0
    const loop = async () => {
      for (;;) {
        const p = await reg.poll('p1', 'a1', 25)
        if (!p || p.state !== 'waiting') return
        polls++
      }
    }
    void loop()
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs * 2)
    expect(polls).toBeGreaterThan(40)
    expect(runs[0].signal.aborted).toBe(false)
  })

  it('a side ask held for the owner reads waiting, with its chat, and working again at 0', async () => {
    const { reg, sides } = setup()
    reg.startSide(peer('p1'), sideBody('s1'))
    sides[0].onState({ state: 'waiting', pending: 1, chatId: 'c4' })
    expect(await reg.pollSide('p1', 's1', 0)).toMatchObject({ state: 'waiting', pending: 1, chatId: 'c4' })
    sides[0].onState({ state: 'working', pending: 0 })
    expect(await reg.pollSide('p1', 's1', 0)).toMatchObject({ state: 'working', pending: 0 })
    // An ask of the same id is another entry: its state is untouched.
    expect(await reg.poll('p1', 's1', 0)).toBeNull()
  })
  it('stopPeer aborts every ask and side ask of that peer and forgets them', async () => {
    const { reg, runs, sides } = setup()
    reg.start(peer('p1'), body('a1'))
    reg.start(peer('p1'), body('a2'))
    reg.startSide(peer('p1'), sideBody('s1'))
    reg.start(peer('p2'), body('a1'))
    let waiter: unknown = 'none'
    void reg.poll('p1', 'a1', 25).then((p) => (waiter = p))
    reg.stopPeer('p1')
    expect(runs.map((r) => r.signal.aborted)).toEqual([true, true, false])
    expect(sides[0].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(waiter).toBeNull()
    expect(await reg.poll('p1', 'a1', 0)).toBeNull()
    expect(await reg.pollSide('p1', 's1', 0)).toBeNull()
    expect(await reg.poll('p2', 'a1', 0)).toMatchObject({ state: 'working' })
  })

  it('close aborts everything', async () => {
    const { reg, runs, sides } = setup()
    reg.start(peer('p1'), body('a1'))
    reg.start(peer('p2'), body('a2'))
    reg.startSide(peer('p1'), sideBody('s1'))
    reg.close()
    expect(runs.every((r) => r.signal.aborted)).toBe(true)
    expect(sides[0].signal.aborted).toBe(true)
    expect(await reg.poll('p1', 'a1', 0)).toBeNull()
  })

  it('keeps a finished ask 10 minutes after its final poll answer, then forgets it', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].finish({ state: 'done', reply: 'ok' })
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1000)
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'done' })
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1)
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'done' })
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs)
    expect(await reg.poll('p1', 'a1', 0)).toBeNull()
  })

  it('a later poll of a finished ask does not push the forget time out', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].finish({ state: 'done', reply: 'ok' })
    await settle()
    await reg.poll('p1', 'a1', 0)
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1000)
    await reg.poll('p1', 'a1', 0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await reg.poll('p1', 'a1', 0)).toBeNull()
  })

  it('forgets a finished ask nobody polled the idle time after it finished', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].finish({ state: 'done', reply: 'ok' })
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs)
    expect(await reg.poll('p1', 'a1', 0)).toBeNull()
  })

  it('a finished ask is not aborted by the idle rule', async () => {
    const { reg, runs } = setup()
    reg.start(peer('p1'), body('a1'))
    runs[0].finish({ state: 'done', reply: 'ok' })
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1)
    expect(runs[0].signal.aborted).toBe(false)
  })

  it('close wakes a held poll with null', async () => {
    const { reg } = setup()
    reg.start(peer('p1'), body('a1'))
    let got: unknown = 'none'
    void reg.poll('p1', 'a1', 25).then((p) => (got = p))
    await settle()
    expect(got).toBe('none')
    reg.close()
    await settle()
    expect(got).toBeNull()
  })

  it('a start after close answers failed and never runs', () => {
    const { reg, runs, sides } = setup()
    reg.close()
    expect(reg.start(peer('p1'), body('a1'))).toMatchObject({ state: 'failed', bootId: 'boot1' })
    expect(reg.startSide(peer('p1'), sideBody('s1'))).toMatchObject({ state: 'failed' })
    expect(runs).toHaveLength(0)
    expect(sides).toHaveLength(0)
  })

  it('a run that ignores its abort is dropped after the grace time', async () => {
    const reg = new PeerAskRegistry({
      run: () => new Promise<PeerFinal>(() => undefined),
      side: () => new Promise<PeerFinal>(() => undefined),
      bootId: 'b'
    })
    reg.start(peer('p1'), body('a1'))
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs)
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'working' })
    await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs - 1000)
    // Polling in the grace time does not save a stuck run.
    expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'working' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await reg.poll('p1', 'a1', 0)).toBeNull()
  })

  it.each([[undefined], [null], ['done'], [42], [{ state: 'weird' }], [{ state: 'done' }]])(
    'a run that resolves to %j ends failed',
    async (bad) => {
      const reg = new PeerAskRegistry({
        run: () => Promise.resolve(bad as PeerFinal),
        side: () => Promise.resolve(bad as PeerFinal),
        bootId: 'b'
      })
      reg.start(peer('p1'), body('a1'))
      reg.startSide(peer('p1'), sideBody('s1'))
      await settle()
      expect(await reg.poll('p1', 'a1', 0)).toMatchObject({ state: 'failed' })
      expect(await reg.pollSide('p1', 's1', 0)).toMatchObject({ state: 'failed' })
    }
  )

  describe('side asks', () => {
    it('start, poll and final', async () => {
      const { reg, sides } = setup()
      expect(reg.startSide(peer('p1'), sideBody('s1'))).toMatchObject({ state: 'working', pending: 0, chatId: '', bootId: 'boot1' })
      reg.startSide(peer('p1'), sideBody('s1'))
      expect(sides).toHaveLength(1)
      sides[0].finish({ state: 'done', reply: 'answer' })
      expect(await reg.pollSide('p1', 's1', 25)).toMatchObject({ state: 'done', reply: 'answer' })
    })

    it('an ask id and a side id do not collide', async () => {
      const { reg, runs, sides } = setup()
      reg.start(peer('p1'), body('x'))
      reg.startSide(peer('p1'), sideBody('x'))
      expect(runs).toHaveLength(1)
      expect(sides).toHaveLength(1)
      reg.stopSide('p1', 'x')
      expect(sides[0].signal.aborted).toBe(true)
      expect(runs[0].signal.aborted).toBe(false)
    })

    it('another peer cannot poll a side ask, and an idle one is stopped', async () => {
      const { reg, sides } = setup()
      reg.startSide(peer('p1'), sideBody('s1'))
      expect(await reg.pollSide('p2', 's1', 0)).toBeNull()
      await vi.advanceTimersByTimeAsync(PEER_CAPS.idleMs)
      expect(sides[0].signal.aborted).toBe(true)
    })
  })
})

describe('per-peer live cap', () => {
  it('throws PeerLimitError past PEER_LIVE_MAX asks and sides together, for that peer only', async () => {
    const { reg } = setup()
    for (let i = 0; i < PEER_LIVE_MAX - 1; i++) reg.start(peer('p1'), body(`a${i}`))
    reg.startSide(peer('p1'), sideBody('s0'))
    expect(() => reg.start(peer('p1'), body('over'))).toThrow(PeerLimitError)
    expect(() => reg.startSide(peer('p1'), sideBody('over'))).toThrow(PeerLimitError)
    // A retry finds its entry and is no new one.
    expect(reg.start(peer('p1'), body('a0')).state).toBe('working')
    expect(reg.start(peer('p2'), body('a0')).state).toBe('working')
    reg.close()
  })

  it('has room again once the peer is cleared', () => {
    const { reg } = setup()
    for (let i = 0; i < PEER_LIVE_MAX; i++) reg.start(peer('p1'), body(`a${i}`))
    reg.stopPeer('p1')
    expect(reg.start(peer('p1'), body('again')).state).toBe('working')
    reg.close()
  })
})
