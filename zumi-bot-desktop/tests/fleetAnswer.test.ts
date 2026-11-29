import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetAnswerResult, Json } from '@zumibot/shared/fleet'
import { ANSWER_TIMEOUT_MS, INPUT_WINDOW_MS, createAnswerBroker, createInputClock, fleetRefusal } from '../src/main/fleetAnswer'

const now = 1_000_000
const base = {
  kind: 'answer' as 'answer' | 'open',
  senderId: 'A',
  homeId: 'A',
  selectedId: 'A',
  lastInputAt: now - 2999,
  now,
  serverId: 'B',
  known: (id: string) => ['A', 'B'].includes(id),
  key: 'c1:i1',
  answer: { kind: 'handoff', decision: 'done' } as unknown,
}

describe('fleetRefusal', () => {
  it('allows home, selected, recent input', () => {
    expect(fleetRefusal(base)).toBeNull()
    expect(fleetRefusal({ ...base, lastInputAt: now - INPUT_WINDOW_MS })).toBeNull()
  })

  it('refuses a non-home sender, an unselected home, stale or no input', () => {
    expect(fleetRefusal({ ...base, senderId: 'B' })).toBe('Not allowed.')
    expect(fleetRefusal({ ...base, selectedId: 'B' })).toBe('Not allowed.')
    expect(fleetRefusal({ ...base, selectedId: null })).toBe('Not allowed.')
    expect(fleetRefusal({ ...base, homeId: null })).toBe('Not allowed.')
    expect(fleetRefusal({ ...base, lastInputAt: now - 3001 })).toBe('Not allowed.')
    expect(fleetRefusal({ ...base, lastInputAt: null })).toBe('Not allowed.')
    // An input stamp from the future means the clock moved: refuse.
    expect(fleetRefusal({ ...base, lastInputAt: now + 1 })).toBe('Not allowed.')
  })

  it('checks the sender before saying whether a server exists', () => {
    expect(fleetRefusal({ ...base, senderId: 'B', serverId: 'Z' })).toBe('Not allowed.')
  })

  it('refuses unknown and own server', () => {
    expect(fleetRefusal({ ...base, serverId: 'Z' })).toBe('Unknown server.')
    expect(fleetRefusal({ ...base, serverId: 'A' })).toBe('Unknown server.')
    expect(fleetRefusal({ ...base, serverId: 7 })).toBe('Unknown server.')
    expect(fleetRefusal({ ...base, serverId: undefined })).toBe('Unknown server.')
  })

  it('refuses a bad key or answer', () => {
    expect(fleetRefusal({ ...base, key: '' })).toBe('Invalid answer.')
    expect(fleetRefusal({ ...base, key: 5 })).toBe('Invalid answer.')
    expect(fleetRefusal({ ...base, key: undefined })).toBe('Invalid answer.')
    expect(fleetRefusal({ ...base, answer: { t: 'x'.repeat(64_001) } })).toBe('Invalid answer.')
    expect(fleetRefusal({ ...base, answer: undefined })).toBe('Invalid answer.')
    // A JSON null answer is refused: real answers are objects.
    expect(fleetRefusal({ ...base, answer: null })).toBe('Invalid answer.')
    expect(fleetRefusal({ ...base, answer: () => 1 })).toBe('Invalid answer.')
  })

  it('refuses an answer with no key and no answer', () => {
    const { key: _k, answer: _a, ...bare } = base
    expect(fleetRefusal(bare)).toBe('Invalid answer.')
    expect(fleetRefusal({ ...base, key: undefined, answer: undefined })).toBe('Invalid answer.')
  })

  it('checks key and answer for any kind but open (fails closed on an unexpected kind)', () => {
    const { key: _k, answer: _a, ...bare } = base
    expect(fleetRefusal({ ...bare, kind: 'reply' as unknown as 'answer' })).toBe('Invalid answer.')
    expect(fleetRefusal({ ...bare, kind: undefined as unknown as 'answer' })).toBe('Invalid answer.')
  })

  it('allows an open, which has no key and no answer, and ignores them', () => {
    const { key: _k, answer: _a, ...rest } = base
    expect(fleetRefusal({ ...rest, kind: 'open' })).toBeNull()
    expect(fleetRefusal({ ...base, kind: 'open', key: '', answer: null })).toBeNull()
    // An open still needs the sender and server checks.
    expect(fleetRefusal({ ...rest, kind: 'open', senderId: 'B' })).toBe('Not allowed.')
    expect(fleetRefusal({ ...rest, kind: 'open', serverId: 'Z' })).toBe('Unknown server.')
  })
})

describe('input clock', () => {
  it('remembers the last input per view and forgets on demand', () => {
    const c = createInputClock()
    expect(c.last('A')).toBeNull()
    c.touch('A', 5)
    expect(c.last('A')).toBe(5)
    c.touch('A', 9)
    expect(c.last('A')).toBe(9)
    c.touch('B', 1)
    c.forget('A')
    expect(c.last('A')).toBeNull()
    expect(c.last('B')).toBe(1)
  })
})

describe('answer broker', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const a: Json = { kind: 'handoff', decision: 'done' }
  const labels: Record<string, string> = { B: 'Mac', C: 'VPS' }
  function setup(live = true) {
    const sent: Array<[string, number, string, Json]> = []
    const broker = createAnswerBroker({
      send: (serverId, reqId, key, answer) => {
        sent.push([serverId, reqId, key, answer])
        return live
      },
      label: (id) => labels[id] ?? id,
    })
    return { broker, sent }
  }
  const settled = (p: Promise<FleetAnswerResult>) => {
    const box: { r?: FleetAnswerResult } = {}
    void p.then((r) => (box.r = r))
    return box
  }

  it("resolves on the owner's result", async () => {
    const { broker, sent } = setup()
    const p = broker.ask('B', 'k', a)
    expect(sent).toEqual([['B', 1, 'k', a]])
    broker.settle('B', 1, { ok: true })
    await expect(p).resolves.toEqual({ ok: true })
    // A late second settle changes nothing, and a timer is not left to fire.
    broker.settle('B', 1, { ok: false, error: 'late' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts request ids up from 1', () => {
    const { broker, sent } = setup()
    void broker.ask('B', 'k1', a)
    void broker.ask('C', 'k2', a)
    expect(sent.map((s) => s[1])).toEqual([1, 2])
  })

  it('ignores a settle from another server or with a bad id', async () => {
    const { broker } = setup()
    const box = settled(broker.ask('B', 'k', a))
    broker.settle('C', 1, { ok: true })
    broker.settle('B', '1', { ok: true })
    broker.settle('B', 2, { ok: true })
    broker.settle('B', undefined, { ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(box.r).toBeUndefined()
    broker.settle('B', 1, { ok: false, error: 'Already answered or gone' })
    await vi.advanceTimersByTimeAsync(0)
    expect(box.r).toEqual({ ok: false, error: 'Already answered or gone' })
  })

  it('turns a malformed result into no answer', async () => {
    const { broker, sent } = setup()
    const raws: unknown[] = [{ ok: 'yes' }, { ok: false }, { ok: false, error: 3 }, null, 'ok', [], { error: 'x' }]
    for (const raw of raws) {
      const p = broker.ask('B', 'k', a)
      broker.settle('B', sent[sent.length - 1]![1], raw)
      await expect(p).resolves.toEqual({ ok: false, error: 'No answer from Mac' })
    }
  })

  it('cuts an error string to 200 chars and keeps only the known fields', async () => {
    const { broker } = setup()
    const p = broker.ask('B', 'k', a)
    broker.settle('B', 1, { ok: false, error: 'e'.repeat(500), extra: 1 })
    await expect(p).resolves.toEqual({ ok: false, error: 'e'.repeat(200) })
    const p2 = broker.ask('B', 'k', a)
    broker.settle('B', 2, { ok: true, extra: 1 })
    await expect(p2).resolves.toEqual({ ok: true })
  })

  it('times out after 15 s', async () => {
    const { broker } = setup()
    const box = settled(broker.ask('B', 'k', a))
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS - 1)
    expect(box.r).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(box.r).toEqual({ ok: false, error: 'No answer from Mac' })
    expect(vi.getTimerCount()).toBe(0)
    // A result after the timeout changes nothing.
    broker.settle('B', 1, { ok: true })
    expect(box.r).toEqual({ ok: false, error: 'No answer from Mac' })
  })

  it('takes its timeout from the dependencies', async () => {
    const broker = createAnswerBroker({ send: () => true, label: () => 'Mac', timeoutMs: 50 })
    const box = settled(broker.ask('B', 'k', a))
    await vi.advanceTimersByTimeAsync(50)
    expect(box.r).toEqual({ ok: false, error: 'No answer from Mac' })
  })

  it('dropServer settles pending answers at once', async () => {
    const { broker } = setup()
    const b1 = settled(broker.ask('B', 'k1', a))
    const b2 = settled(broker.ask('B', 'k2', a))
    const c1 = settled(broker.ask('C', 'k3', a))
    broker.dropServer('B')
    await vi.advanceTimersByTimeAsync(0)
    expect(b1.r).toEqual({ ok: false, error: 'No answer from Mac' })
    expect(b2.r).toEqual({ ok: false, error: 'No answer from Mac' })
    expect(c1.r).toBeUndefined()
    // Only C's timer is left, and a result for a dropped request is ignored.
    expect(vi.getTimerCount()).toBe(1)
    broker.settle('B', 1, { ok: true })
    broker.settle('C', 3, { ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(c1.r).toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fails at once when there is no view', async () => {
    const { broker } = setup(false)
    await expect(broker.ask('B', 'k', a)).resolves.toEqual({ ok: false, error: 'No answer from Mac' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still resolves when the label lookup throws', async () => {
    const broker = createAnswerBroker({
      send: () => false,
      label: () => {
        throw new Error('gone')
      },
    })
    await expect(broker.ask('B', 'k', a)).resolves.toEqual({ ok: false, error: 'No answer from B' })
  })

  it('fails at once when sending throws', async () => {
    const broker = createAnswerBroker({
      send: () => {
        throw new Error('view destroyed')
      },
      label: () => 'Mac',
    })
    await expect(broker.ask('B', 'k', a)).resolves.toEqual({ ok: false, error: 'No answer from Mac' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts a result that arrives while send is still running', async () => {
    let broker!: ReturnType<typeof createAnswerBroker>
    broker = createAnswerBroker({
      send: (serverId, reqId) => {
        broker.settle(serverId, reqId, { ok: true })
        return true
      },
      label: () => 'Mac',
    })
    await expect(broker.ask('B', 'k', a)).resolves.toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)
  })
})
