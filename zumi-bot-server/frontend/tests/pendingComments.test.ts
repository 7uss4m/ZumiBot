import { describe, expect, it } from 'vitest'
import {
  dropPending,
  failPending,
  newPending,
  retryPending,
  sentPending,
  settledPending,
  visiblePending
} from '../src/state/pendingComments'

const c = (id: string, text: string, replyTo?: string, by = 'user') => ({ id, text, by, ...(replyTo ? { replyTo } : {}) })

describe('pending comments', () => {
  it('fails, retries and drops by key', () => {
    const a = newPending('hi', null, [])
    const b = newPending('yo', null, [])
    let list = failPending([a, b], a.key, 'offline')
    expect(list[0]).toMatchObject({ state: 'failed', error: 'offline' })
    expect(list[1]!.state).toBe('sending')
    list = retryPending(list, a.key)
    expect(list[0]).toMatchObject({ state: 'sending', error: undefined })
    expect(dropPending(list, a.key)).toEqual([list[1]])
  })

  it('hides a sending comment once its stored copy arrives, matching text and thread', () => {
    const p = newPending('  hello\r\nthere ', 'c1', [c('c1', 'root')])
    expect(visiblePending([p], [c('c1', 'root')])).toEqual([p])
    expect(visiblePending([p], [c('c1', 'root'), c('c2', 'hello\nthere')])).toEqual([p]) // other thread
    expect(visiblePending([p], [c('c1', 'root'), c('c2', 'hello\nthere', 'c1', 'agent')])).toEqual([p]) // not the user
    expect(visiblePending([p], [c('c1', 'root'), c('c2', 'hello\nthere', 'c1')])).toEqual([])
  })

  it('never takes a comment that was there before sending, and one stored copy hides one pending', () => {
    const old = c('c1', 'same')
    const p1 = newPending('same', null, [old])
    const p2 = newPending('same', null, [old])
    expect(visiblePending([p1, p2], [old])).toEqual([p1, p2])
    expect(visiblePending([p1, p2], [old, c('c2', 'same')])).toEqual([p2])
  })

  it('keeps a failed comment shown', () => {
    const p = failPending([newPending('x', null, [])], 'nope', 'e')
    const f = failPending(p, p[0]!.key, 'down')
    expect(visiblePending(f, [c('c9', 'x')])).toEqual(f)
  })

  it('keeps a sent comment until its stored copy arrives, then settles it away', () => {
    const p = newPending('done', null, [])
    const sent = sentPending([p], p.key)
    expect(sent[0]!.state).toBe('sent')
    expect(visiblePending(sent, [])).toEqual(sent)
    expect(settledPending(sent, [])).toEqual(sent)
    expect(settledPending(sent, [c('c1', 'done')])).toEqual([])
    // a sending one is never settled away, even when hidden: its call's answer still lands on it
    expect(settledPending([p], [c('c1', 'done')])).toEqual([p])
  })

  it('matches an image comment by its image ids, so an image-only one settles too', () => {
    const p = newPending('', null, [], ['f1', 'f2'])
    const img = (id: string) => ({ id, name: `${id}.png`, mime: 'image/png', size: 1, kind: 'image' as const })
    const other = { id: 's0', text: '', by: 'user', files: [img('f9')] }
    const stored = { id: 's1', text: '', by: 'user', files: [img('f1'), img('f2')] }
    expect(visiblePending([p], [other])).toEqual([p])
    expect(visiblePending([p], [other, stored])).toEqual([])
    expect(newPending('x', null, []).files).toEqual([])
  })
})
