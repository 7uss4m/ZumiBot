import { describe, expect, it } from 'vitest'
import { checkFleetAnswer, checkFleetKey, checkFleetReport, jsonBytes, parseFleetOpenTarget } from '@zumibot/shared/fleet'

const counts = { waiting: 0, unread: false, running: false, newMessages: false }
const ok = { v: 1, counts, waiting: [], chats: [], agents: [] }

describe('fleet contract', () => {
  it('checkFleetReport accepts a minimal report', () => {
    expect(checkFleetReport(ok)).toEqual({ report: ok, oversize: false })
  })
  it('checkFleetReport refuses a bad envelope', () => {
    for (const bad of [
      { ...ok, v: 1.5 },
      { ...ok, v: '1' },
      { ...ok, extra: 1 },
      { ...ok, waiting: {} },
      { ...ok, counts: { ...counts, waiting: -1 } },
      { ...ok, counts: { waiting: 0, unread: false, running: false } },
      { ...ok, waiting: [{ at: new Date() }] },
      { ...ok, waiting: [{ n: NaN }] },
      null,
      []
    ])
      expect(checkFleetReport(bad)).toBeNull()
  })
  it('checkFleetReport flags each cap as oversize', () => {
    const entry = (n: number) => ({ key: `k${n}`, since: n })
    expect(checkFleetReport({ ...ok, waiting: Array.from({ length: 101 }, (_, i) => entry(i)) })?.oversize).toBe(true)
    expect(checkFleetReport({ ...ok, waiting: [{ big: 'x'.repeat(256_001) }] })?.oversize).toBe(true)
    expect(checkFleetReport({ ...ok, chats: Array.from({ length: 9 }, () => ({ t: 'x'.repeat(250_000) })) })?.oversize).toBe(true)
  })
  it('jsonBytes measures plain JSON only', () => {
    expect(jsonBytes({ a: 'x' })).toBe(9)
    const cyc: Record<string, unknown> = {}
    cyc.self = cyc
    for (const v of [{ a: NaN }, cyc, new Date(), new Map(), () => 1]) expect(jsonBytes(v)).toBeNull()
  })
  it('jsonBytes refuses a shared reference, which structured clone keeps', () => {
    const s = { a: 1 }
    expect(jsonBytes([s, s])).toBeNull()
  })
  it('jsonBytes refuses a fan-out DAG fast instead of walking 2^d paths', () => {
    let n: unknown[] = []
    for (let i = 0; i < 60; i++) n = [n, n]
    const t = Date.now()
    expect(jsonBytes(n)).toBeNull()
    expect(checkFleetReport({ ...ok, chats: [n] })).toBeNull()
    expect(checkFleetAnswer(n)).toBeNull()
    expect(Date.now() - t).toBeLessThan(500)
  })
  it('jsonBytes refuses a sparse array fast, whatever its length', () => {
    const t = Date.now()
    expect(jsonBytes(new Array(2 ** 31))).toBeNull()
    expect(jsonBytes([1, , 3])).toBeNull() // eslint-disable-line no-sparse-arrays
    expect(checkFleetReport({ ...ok, agents: new Array(2 ** 31) })).toBeNull()
    expect(checkFleetAnswer(new Array(2 ** 31))).toBeNull()
    expect(Date.now() - t).toBeLessThan(500)
  })
  it('jsonBytes caps depth and never throws', () => {
    const nest = (d: number) => {
      let v: unknown = 1
      for (let i = 0; i < d; i++) v = [v]
      return v
    }
    expect(jsonBytes(nest(60))).toBe(60 * 2 + 1)
    expect(jsonBytes(nest(65))).toBeNull()
    expect(jsonBytes(nest(200_000))).toBeNull()
    expect(checkFleetAnswer(nest(200_000))).toBeNull()
    expect(
      jsonBytes({
        get a() {
          throw new Error('x')
        }
      })
    ).toBeNull()
  })
  it('jsonBytes accepts an own __proto__ key and a null-prototype object', () => {
    const own = JSON.parse('{"__proto__":{"a":1}}')
    expect(jsonBytes(own)).toBe('{"__proto__":{"a":1}}'.length)
    const bare = Object.create(null) as Record<string, unknown>
    bare.a = 1
    expect(jsonBytes(bare)).toBe(7)
  })
  it('jsonBytes accepts a report-sized value: 100 entries of 256 KB, and a million scalars', () => {
    expect(jsonBytes(Array.from({ length: 100 }, () => ({ t: 'x'.repeat(255_900) })))).toBeGreaterThan(25_000_000)
    expect(jsonBytes(Array.from({ length: 1_000_000 }, () => 1))).toBe(2_000_001)
  })
  it('checkFleetKey bounds keys', () => {
    expect(checkFleetKey('c1:i1')).toBe('c1:i1')
    for (const v of ['', 'x'.repeat(301), 'a\0b', 7]) expect(checkFleetKey(v)).toBeNull()
  })
  it('checkFleetAnswer caps size and plainness', () => {
    expect(checkFleetAnswer({ kind: 'handoff', decision: 'done' })).toEqual({ kind: 'handoff', decision: 'done' })
    expect(checkFleetAnswer({ text: 'x'.repeat(64_001) })).toBeNull()
    expect(checkFleetAnswer({ at: new Date() })).toBeNull()
  })
  it('parseFleetOpenTarget takes the four kinds, exact keys only', () => {
    expect(parseFleetOpenTarget({ kind: 'inbox' })).toEqual({ kind: 'inbox' })
    expect(parseFleetOpenTarget({ kind: 'run', workflowId: 'w1', runId: 'r1' })).toEqual({ kind: 'run', workflowId: 'w1', runId: 'r1' })
    expect(parseFleetOpenTarget({ kind: 'todo', todoId: 't1' })).toEqual({ kind: 'todo', todoId: 't1' })
    expect(parseFleetOpenTarget({ kind: 'chat', target: { chatId: 'c1', live: null } })).toEqual({
      kind: 'chat',
      target: { chatId: 'c1', live: null }
    })
    for (const bad of [
      { kind: 'todo', todoId: '' },
      { kind: 'run', workflowId: 'w', runId: 'r', x: 1 },
      { kind: 'chat', target: { chatId: 'c1' } }
    ])
      expect(parseFleetOpenTarget(bad)).toBeNull()
  })
})
