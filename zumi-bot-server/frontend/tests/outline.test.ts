import { describe, expect, it, vi } from 'vitest'
import type { OutlineRow } from '@zumibot/shared/outline'
import type { ChatItem } from '@zumibot/shared/types'
import {
  OUTLINE_GONE,
  activeRow,
  createOutlineStore,
  focusAfter,
  joinRows,
  lastAbove,
  listReplaced,
  outlineDays,
  prefixStale
} from '../src/state/outline'

const row = (id: string, at: number, ts = at): OutlineRow => ({ id, at, ts, text: id })
const u = (id: string): ChatItem => ({ type: 'user', id, text: id, ts: 1 })
const a = (id: string): ChatItem => ({ type: 'assistant', id, text: id, ts: 1 })
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('joining the server rows and the loaded ones', () => {
  it('takes the server rows before the loaded items, and the loaded ones from there', () => {
    const server = [row('u1', 0), row('u2', 40), row('old', 70)]
    expect(joinRows(server, [row('u3', 70), row('u4', 90)], 60)?.map((r) => r.id)).toEqual(['u1', 'u2', 'u3', 'u4'])
  })
  it('needs no server rows for a chat loaded from its start, and has none until they come', () => {
    expect(joinRows(null, [row('u1', 0)], 0)?.map((r) => r.id)).toEqual(['u1'])
    expect(joinRows(null, [row('u1', 80)], 60)).toBeNull()
  })
  it('sees that the server rows are of another branch', () => {
    const server = [row('u1', 0), row('u2', 40), row('u3', 70)]
    expect(prefixStale(server, [row('u3', 70), row('u4', 90)], 60)).toBe(false)
    expect(prefixStale(server, [row('v3', 70)], 60)).toBe(true)
    expect(prefixStale(server, [row('v3', 68)], 60)).toBe(true)
    // Only newer than what the server had: no reason to ask again.
    expect(prefixStale(server, [row('u9', 95)], 90)).toBe(false)
    expect(prefixStale(server, [], 60)).toBe(false)
    expect(prefixStale(null, [row('u3', 70)], 60)).toBe(false)
  })
  it('tells a replaced list (a version switch, a reload) from older pages and new messages', () => {
    const items = [u('u5'), a('a5')]
    expect(listReplaced('u5', [...items, u('u6')])).toBe(false)
    expect(listReplaced('u5', [u('u4'), ...items])).toBe(false)
    expect(listReplaced('u5', [u('x'), a('y')])).toBe(true)
    expect(listReplaced(undefined, items)).toBe(false)
  })
})

describe('the active row', () => {
  const rows = [row('u1', 0), row('u2', 50), row('u3', 62)]
  const items = [a('a2'), a('a2b'), u('u3'), a('a3'), u('auto'), a('a4')]
  it('is the message on screen', () => expect(activeRow(rows, items, 60, 'u3')).toBe('u3'))
  it('is the prompt that started the reply on screen, even when it is not loaded', () => {
    expect(activeRow(rows, items, 60, null)).toBe('u2')
  })
  it('is my nearest message above one the outline leaves out', () => expect(activeRow(rows, items, 60, 'auto')).toBe('u3'))
  it('is the first message at the very top of the chat', () => {
    expect(activeRow([row('u1', 1)], [a('a0'), u('u1')], 0, null)).toBe('u1')
  })
  it('is none in a chat with no rows', () => expect(activeRow([], items, 60, null)).toBeNull())
})

describe('lastAbove', () => {
  it('finds the last message above the line, reading only a few of them', () => {
    const top = vi.fn((i: number) => i * 100)
    expect(lastAbove(1000, top, 54321)).toBe(543)
    expect(top.mock.calls.length).toBeLessThanOrEqual(11)
    expect(lastAbove(1000, top, -1)).toBe(-1)
    expect(lastAbove(0, top, 5)).toBe(-1)
    expect(lastAbove(3, top, 9999)).toBe(2)
  })
})

describe('days and keys', () => {
  it('groups rows by calendar day in the zone, with the clock on each', () => {
    const now = Date.UTC(2026, 11, 23, 12)
    const days = outlineDays(
      [row('a', 0, Date.UTC(2025, 2, 4, 9)), row('b', 1, now - 86_400_000), row('c', 2, now - 60_000), row('d', 3, now)],
      now,
      'UTC'
    )
    expect(days.map((d) => [d.label, d.rows.map((r) => `${r.row.id} ${r.time}`)])).toEqual([
      ['Mar 4, 2025', ['a 09:00']],
      ['Yesterday', ['b 12:00']],
      ['Today', ['c 11:59', 'd 12:00']]
    ])
  })
  it('moves with the arrow keys and stops at the ends', () => {
    const ids = ['a', 'b', 'c']
    expect(focusAfter(ids, 'a', 'ArrowDown')).toBe('b')
    expect(focusAfter(ids, 'c', 'ArrowDown')).toBe('c')
    expect(focusAfter(ids, 'a', 'ArrowUp')).toBe('a')
    expect(focusAfter(ids, 'b', 'End')).toBe('c')
    expect(focusAfter(ids, 'b', 'Home')).toBe('a')
    expect(focusAfter(ids, 'b', 'x')).toBeNull()
    expect(focusAfter([], null, 'ArrowDown')).toBeNull()
  })
})

describe('the outline store', () => {
  it('drops a late answer for a chat that was left', async () => {
    const first = deferred<OutlineRow[]>()
    const fetch = vi.fn((id: string) => (id === 'c1' ? first.promise : Promise.resolve([row('of-c2', 0)])))
    const s = createOutlineStore({ fetch })
    s.open('c1')
    s.open('c2')
    await flush()
    first.resolve([row('of-c1', 0)])
    await flush()
    expect(s.getState()).toMatchObject({ chatId: 'c2', rows: [row('of-c2', 0)] })
  })

  it('asks once per opening, and keeps the newest of two answers', async () => {
    const answers = [deferred<OutlineRow[]>(), deferred<OutlineRow[]>()]
    let n = 0
    const fetch = vi.fn(() => answers[n++].promise)
    const s = createOutlineStore({ fetch })
    s.open('c1')
    s.open('c1')
    expect(fetch).toHaveBeenCalledTimes(1)
    void s.reload()
    answers[1].resolve([row('new', 0)])
    await flush()
    answers[0].resolve([row('old', 0)])
    await flush()
    expect(s.getState().rows).toEqual([row('new', 0)])
  })

  it('filters on the server, drops the answer to an older query, and forgets the filter in another chat', async () => {
    const slow = deferred<OutlineRow[]>()
    const fetch = vi.fn((_: string, q?: string) => (q === 'a' ? slow.promise : Promise.resolve([row(q ?? 'all', 0)])))
    const s = createOutlineStore({ fetch })
    s.open('c1')
    s.setQuery('a')
    expect(s.getState().hits).toBeNull()
    s.setQuery('ab')
    await flush()
    slow.resolve([row('late', 0)])
    await flush()
    expect(s.getState().hits).toEqual([row('ab', 0)])
    s.setQuery(' ')
    expect(s.getState()).toMatchObject({ query: '', hits: null })
    s.setQuery('ab')
    s.open('c2')
    expect(s.getState().query).toBe('')
  })

  it('says a deleted message is gone, with the list refreshed', async () => {
    let rows = [row('u1', 0), row('u2', 1)]
    const s = createOutlineStore({ fetch: async () => rows })
    s.open('c1')
    await flush()
    rows = [row('u2', 0)]
    expect(await s.check('u1')).toBe('gone')
    expect(s.getState().rows).toEqual(rows)
    expect(s.getState().note).toBe(OUTLINE_GONE)
    expect(await s.check('u2')).toBe('there')
    expect(s.getState().note).toBeNull()
  })

  it('a check fails when the server cannot be asked, and counts for nothing once the chat was left', async () => {
    const wait = deferred<OutlineRow[]>()
    let mode: 'ok' | 'fail' | 'wait' = 'ok'
    const s = createOutlineStore({
      fetch: () => (mode === 'fail' ? Promise.reject(new Error('x')) : mode === 'wait' ? wait.promise : Promise.resolve([row('u1', 0)]))
    })
    s.open('c1')
    await flush()
    mode = 'fail'
    expect(await s.check('u1')).toBe('failed')
    expect(s.getState().rows).toEqual([row('u1', 0)])
    mode = 'wait'
    const p = s.check('u1')
    s.open('c2')
    wait.resolve([])
    expect(await p).toBe('left')
  })

  it('tells listeners of a reading place only when it changes', () => {
    const s = createOutlineStore({ fetch: async () => [] })
    s.open('c1')
    const seen = vi.fn()
    s.subscribe(seen)
    s.setReading('c1', 'u1')
    s.setReading('c1', 'u1')
    s.setReading('other', 'u9')
    expect(seen).toHaveBeenCalledTimes(1)
    expect(s.getState().reading).toBe('u1')
  })
})
