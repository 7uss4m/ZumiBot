import { describe, expect, it } from 'vitest'
import { GIVE_UP_AFTER, SSE_MAX_CHARS, nextDelay, shouldGiveUp, sseParser } from '../../src/embed/stream'

describe('nextDelay', () => {
  it('starts at one second and doubles', () => {
    expect(nextDelay(0, () => 0.5)).toBe(1000)
    expect(nextDelay(1, () => 0.5)).toBe(2000)
    expect(nextDelay(3, () => 0.5)).toBe(8000)
  })

  it('stops growing at 30 seconds', () => {
    expect(nextDelay(5, () => 0.5)).toBe(30_000)
    expect(nextDelay(50, () => 0.5)).toBe(30_000)
  })

  it('jitters by at most 20 percent either way', () => {
    expect(nextDelay(0, () => 0)).toBe(800)
    expect(nextDelay(0, () => 1)).toBe(1200)
  })

  it('stays within 36 seconds for any attempt', () => {
    expect(nextDelay(10)).toBeLessThanOrEqual(36_000)
    expect(nextDelay(10, () => 1)).toBeLessThanOrEqual(36_000)
    expect(nextDelay(1e9, () => 1)).toBeLessThanOrEqual(36_000)
  })

  it('treats a bad attempt as the first', () => {
    expect(nextDelay(-3, () => 0.5)).toBe(1000)
    expect(nextDelay(Number.NaN, () => 0.5)).toBe(1000)
  })
})

describe('sseParser', () => {
  const collect = (): { events: Array<{ event: string; data: string }>; push: (s: string) => void } => {
    const events: Array<{ event: string; data: string }> = []
    const feed = sseParser((e) => events.push(e))
    return { events, push: feed }
  }

  it('reads an event', () => {
    const c = collect()
    c.push('event: item\ndata: {"a":1}\n\n')
    expect(c.events).toEqual([{ event: 'item', data: '{"a":1}' }])
  })

  it('reads events split anywhere between chunks', () => {
    const c = collect()
    const text = 'retry: 3000\n\nevent: typing\ndata: {}\n\nevent: idle\ndata: {}\n\n'
    for (const ch of text) c.push(ch)
    expect(c.events).toEqual([
      { event: 'typing', data: '{}' },
      { event: 'idle', data: '{}' }
    ])
  })

  it('reads CRLF line ends', () => {
    const c = collect()
    c.push('event: closed\r\ndata: {}\r\n\r\n')
    expect(c.events).toEqual([{ event: 'closed', data: '{}' }])
  })

  it('ignores comments (the keep-alive ping)', () => {
    const c = collect()
    c.push(': ping\n\n')
    expect(c.events).toEqual([])
  })

  it('joins several data lines and defaults the name to message', () => {
    const c = collect()
    c.push('data: a\ndata: b\n\n')
    expect(c.events).toEqual([{ event: 'message', data: 'a\nb' }])
  })

  it('holds an unfinished event until its blank line', () => {
    const c = collect()
    c.push('event: item\ndata: x\n')
    expect(c.events).toEqual([])
    c.push('\n')
    expect(c.events).toEqual([{ event: 'item', data: 'x' }])
  })
})

describe('shouldGiveUp', () => {
  it('keeps trying below 8 failures in a row and stops at 8', () => {
    expect(GIVE_UP_AFTER).toBe(8)
    expect(shouldGiveUp(0)).toBe(false)
    expect(shouldGiveUp(7)).toBe(false)
    expect(shouldGiveUp(8)).toBe(true)
    expect(shouldGiveUp(100)).toBe(true)
  })
})

describe('sseParser size cap', () => {
  it('throws when a line grows past the cap without ending', () => {
    const feed = sseParser(() => undefined)
    expect(() => feed('data: ' + 'x'.repeat(SSE_MAX_CHARS + 10))).toThrow()
  })

  it('throws when one event gathers more data than the cap over many lines', () => {
    const feed = sseParser(() => undefined)
    const chunk = 'data: ' + 'x'.repeat(99_999) + '\n'
    expect(() => {
      for (let i = 0; i < 20; i++) feed(chunk)
    }).toThrow()
  })

  it('accepts an event just under the cap', () => {
    const got: string[] = []
    const feed = sseParser((e) => got.push(e.data))
    feed('data: ' + 'x'.repeat(SSE_MAX_CHARS - 100) + '\n\n')
    expect(got[0]).toHaveLength(SSE_MAX_CHARS - 100)
  })
})
