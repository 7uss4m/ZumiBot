import { describe, expect, it, vi } from 'vitest'
import type { PickChip } from '@zumibot/shared/picks'
import { applyBeginSend, applyClearComposer, applySetReply, applyUndoSend, createInitialChatsState } from '../src/state/chatsStore'
import type { DraftFiles } from '../src/state/draftFiles'
import type { UserItem } from '../src/state/pendingSends'
import { createUndoSends, secondsLeft, UNDO_SEND_MS, undoneText, type UndoSendClock } from '../src/state/undoSend'

// A clock the test moves by hand.
function fakeClock() {
  let now = 1000
  let next = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: UndoSendClock = {
    now: () => now,
    set: (fn, ms) => {
      const id = next++
      timers.set(id, { at: now + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clear: (t) => void timers.delete(t as unknown as number)
  }
  const advance = (ms: number): void => {
    now += ms
    for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now && timers.has(id)) {
        timers.delete(id)
        t.fn()
      }
    }
  }
  return { clock, advance, pending: () => timers.size }
}

describe('createUndoSends', () => {
  it('sends the held payload once the time is up', () => {
    const { clock, advance } = fakeClock()
    const fire = vi.fn()
    const sends = createUndoSends<string>(fire, clock)
    sends.hold('c1', 'hello')
    expect(sends.getSnapshot()).toEqual({ c1: 1000 + UNDO_SEND_MS })
    advance(UNDO_SEND_MS - 1)
    expect(fire).not.toHaveBeenCalled()
    advance(1)
    expect(fire).toHaveBeenCalledWith('c1', 'hello')
    expect(sends.getSnapshot()).toEqual({})
  })

  it('Undo takes the payload back and it never goes', () => {
    const { clock, advance, pending } = fakeClock()
    const fire = vi.fn()
    const sends = createUndoSends<string>(fire, clock)
    sends.hold('c1', 'typo')
    expect(sends.undo('c1')).toBe('typo')
    expect(pending()).toBe(0)
    advance(UNDO_SEND_MS * 2)
    expect(fire).not.toHaveBeenCalled()
    expect(sends.undo('c1')).toBeNull()
  })

  it('a second send in the same chat sends the first at once, keeping order', () => {
    const { clock, advance } = fakeClock()
    const fired: string[] = []
    const sends = createUndoSends<string>((_, p) => fired.push(p), clock)
    sends.hold('c1', 'one')
    advance(1000)
    sends.hold('c1', 'two')
    expect(fired).toEqual(['one'])
    expect(sends.getSnapshot()).toEqual({ c1: 2000 + UNDO_SEND_MS })
    advance(UNDO_SEND_MS)
    expect(fired).toEqual(['one', 'two'])
  })

  it('holds each chat on its own; flushAll sends every one now', () => {
    const { clock, pending } = fakeClock()
    const fire = vi.fn()
    const sends = createUndoSends<string>(fire, clock)
    sends.hold('c1', 'a')
    sends.hold('c2', 'b')
    expect(Object.keys(sends.getSnapshot())).toEqual(['c1', 'c2'])
    sends.flushAll()
    expect(fire.mock.calls).toEqual([
      ['c1', 'a'],
      ['c2', 'b']
    ])
    expect(pending()).toBe(0)
    expect(sends.getSnapshot()).toEqual({})
  })

  it('notifies subscribers and gives a new snapshot on each change', () => {
    const { clock, advance } = fakeClock()
    const sends = createUndoSends<string>(() => {}, clock)
    const listener = vi.fn()
    const off = sends.subscribe(listener)
    const first = sends.getSnapshot()
    sends.hold('c1', 'x')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(sends.getSnapshot()).not.toBe(first)
    advance(UNDO_SEND_MS)
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    sends.hold('c1', 'y')
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('undoneText and secondsLeft', () => {
  it('puts the held text first, keeping what was typed since', () => {
    expect(undoneText('hello', '')).toBe('hello')
    expect(undoneText('hello', '  ')).toBe('hello')
    expect(undoneText('hello', 'more')).toBe('hello\n\nmore')
  })

  it('counts whole seconds down to zero', () => {
    expect(secondsLeft(6000, 1000)).toBe(5)
    expect(secondsLeft(6000, 1001)).toBe(5)
    expect(secondsLeft(6000, 5001)).toBe(1)
    expect(secondsLeft(6000, 7000)).toBe(0)
  })
})

const file = (key: string): DraftFiles['files'][number] => ({
  key,
  name: `${key}.txt`,
  status: 'ready',
  attachment: { id: key, name: `${key}.txt`, mime: 'text/plain', size: 1 } as never
})
const pick = (id: string): PickChip => ({ id, role: 'change', label: id }) as unknown as PickChip

describe('composer state for Undo send', () => {
  it('clearComposer empties text, files, reply and picks', () => {
    let s = createInitialChatsState({ c1: 'hello' })
    s = { ...s, draftFiles: { c1: { files: [file('f1')], error: null } }, draftPicks: { c1: [pick('p1')] } }
    s = applySetReply(s, 'c1', 'm1')
    const next = applyClearComposer(s, 'c1', true)
    expect(next.drafts.c1).toBe('')
    expect(next.draftFiles.c1.files).toEqual([])
    expect(next.draftPicks.c1).toEqual([])
    expect(next.replies.c1).toBeUndefined()
  })

  it('beginSend after a hold leaves what was typed since in the box', () => {
    const s = createInitialChatsState({ c1: 'typed since' })
    const item: UserItem = { type: 'user', id: 'u1', text: 'held', ts: 1 }
    const next = applyBeginSend(s, 'c1', { asTask: false, text: 'held', item, fromComposer: true, clearPicks: false, boxCleared: true })
    expect(next.drafts.c1).toBe('typed since')
    expect(next.pendingSends.c1).toHaveLength(1)
  })

  it('undoSend puts the message back ahead of anything added since', () => {
    let s = createInitialChatsState({ c1: 'new words' })
    s = { ...s, draftFiles: { c1: { files: [file('f2')], error: null } }, draftPicks: { c1: [pick('p2')] } }
    const next = applyUndoSend(s, 'c1', {
      text: 'held words',
      replyTo: 'm1',
      files: { files: [file('f1')], error: null },
      picks: [pick('p1')]
    })
    expect(next.drafts.c1).toBe('held words\n\nnew words')
    expect(next.replies.c1).toBe('m1')
    expect(next.draftFiles.c1.files.map((f) => f.key)).toEqual(['f1', 'f2'])
    expect(next.draftPicks.c1.map((p) => p.id)).toEqual(['p1', 'p2'])
  })

  it('undoSend into an empty box restores exactly what was sent', () => {
    const s = createInitialChatsState()
    const next = applyUndoSend(s, 'c1', { text: 'oops', files: { files: [], error: null }, picks: [] })
    expect(next.drafts.c1).toBe('oops')
    expect(next.replies.c1).toBeUndefined()
  })
})
