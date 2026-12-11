import { describe, expect, it } from 'vitest'
import { EMBED_COPY } from '@zumibot/shared/embeds'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { turnRunning, visitorItems } from '../../../src/core/embeds/visitorView'

const user = (id: string, text: string, ts: number, extra: object = {}): ChatItem => ({ type: 'user', id, text, ts, ...extra }) as ChatItem
const said = (id: string, text: string, ts: number): ChatItem => ({ type: 'assistant', id, text, ts })
const tool = (id: string, ts: number): ChatItem => ({
  type: 'tool',
  id,
  name: 'Read',
  input: { file_path: '/srv/docs/a.md' },
  result: 'secret file text',
  isError: false,
  blocked: false,
  ts
})
const same = (t: string) => t

describe('visitorItems', () => {
  it('turns user items into visitor lines', () => {
    expect(visitorItems([user('u1', 'hi', 10)], same)).toEqual([{ id: 'u1', role: 'visitor', text: 'hi', at: 10 }])
  })

  it('shows by-support user items as support', () => {
    expect(visitorItems([user('u1', 'hello, a person here', 10, { by: 'support' })], same)).toEqual([
      { id: 'u1', role: 'support', text: 'hello, a person here', at: 10 }
    ])
  })

  it('hides narration: only the last text of a turn appears', () => {
    const items = [user('u1', 'q', 1), said('a1', 'Let me search...', 2), tool('t1', 3), said('a2', 'The answer is 42.', 4)]
    expect(visitorItems(items, same)).toEqual([
      { id: 'u1', role: 'visitor', text: 'q', at: 1 },
      { id: 'a2', role: 'agent', text: 'The answer is 42.', at: 4 }
    ])
  })

  it('shows every text after the last tool call, in order', () => {
    const items = [
      user('u1', 'q', 1),
      said('a1', 'narration', 2),
      tool('t1', 3),
      said('a2', 'First part.', 4),
      said('a3', 'Second part.', 5)
    ]
    expect(visitorItems(items, same).map((v) => [v.id, v.text])).toEqual([
      ['u1', 'q'],
      ['a2', 'First part.'],
      ['a3', 'Second part.']
    ])
  })

  it('shows trailing texts split by a thinking block', () => {
    const items: ChatItem[] = [
      user('u1', 'q', 1),
      tool('t1', 2),
      said('a1', 'One.', 3),
      { type: 'thinking', id: 'th', text: 'hmm', ts: 4 },
      said('a2', 'Two.', 5)
    ]
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1', 'a1', 'a2'])
  })

  it('a support reply sent while the agent works does not split its turn', () => {
    const items = [
      user('u1', 'q', 1),
      said('a1', 'Checking...', 2),
      user('s1', 'a person here', 3, { by: 'support' }),
      tool('t1', 4),
      said('a2', 'Found it.', 5)
    ]
    expect(visitorItems(items, same).map((v) => [v.id, v.role])).toEqual([
      ['u1', 'visitor'],
      ['s1', 'support'],
      ['a2', 'agent']
    ])
  })

  it('a support reply stays visible while the turn runs, the agent items do not', () => {
    const items = [user('u1', 'q', 1), said('a1', 'half', 2), user('s1', 'hi', 3, { by: 'support' }), said('a2', 'more', 4)]
    expect(visitorItems(items, same, true).map((v) => v.id)).toEqual(['u1', 's1'])
  })

  it('hides text that only came before the last tool call', () => {
    const items = [user('u1', 'q', 1), said('a1', 'Let me look...', 2), tool('t1', 3)]
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1'])
  })

  it('never shows tool rows, thoughts, cards, notices or peer replies', () => {
    const items: ChatItem[] = [
      user('u1', 'q', 1),
      { type: 'thinking', id: 'th', text: 'private thoughts', ts: 2 },
      tool('t1', 3),
      {
        type: 'approval',
        id: 'ap',
        toolUseId: null,
        toolName: 'Bash',
        input: {},
        description: null,
        reason: null,
        status: 'pending',
        ts: 4
      },
      { type: 'notice', id: 'n1', kind: 'unguarded', text: 'a notice', ts: 5 } as ChatItem,
      { type: 'peerReply', id: 'p1', ts: 6, to: 'x', text: 'held', state: 'pending' },
      { ...said('a1', 'Done.', 7), end: { agent: 'helper' } } as ChatItem
    ]
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1', 'a1'])
  })

  it('error items become the generic error copy', () => {
    const items: ChatItem[] = [user('u1', 'q', 1), { type: 'error', id: 'e1', text: 'spawn ENOENT /home/me/.claude', ts: 2 }]
    expect(visitorItems(items, same)).toEqual([
      { id: 'u1', role: 'visitor', text: 'q', at: 1 },
      { id: 'e1', role: 'agent', text: EMBED_COPY.error, at: 2 }
    ])
  })

  it('keeps the exact timeout and cap copy of an error, and nothing else', () => {
    const items: ChatItem[] = [
      user('u1', 'q', 1),
      { type: 'error', id: 'e1', text: EMBED_COPY.timeout, ts: 2 },
      user('u2', 'q2', 3),
      { type: 'error', id: 'e2', text: EMBED_COPY.cap, ts: 4 },
      user('u3', 'q3', 5),
      { type: 'error', id: 'e3', text: `${EMBED_COPY.timeout} extra`, ts: 6 }
    ]
    expect(
      visitorItems(items, same)
        .filter((v) => v.role === 'agent')
        .map((v) => v.text)
    ).toEqual([EMBED_COPY.timeout, EMBED_COPY.cap, EMBED_COPY.error])
  })

  it('an error ends the turn: text before it is narration unless it follows the last tool', () => {
    const items: ChatItem[] = [user('u1', 'q', 1), said('a1', 'Partial answer', 2), { type: 'error', id: 'e1', text: 'boom', ts: 3 }]
    expect(visitorItems(items, same).map((v) => v.text)).toEqual(['q', 'Partial answer', EMBED_COPY.error])
  })

  it('a turn still running contributes nothing', () => {
    const items = [
      user('u1', 'q1', 1),
      said('a1', 'one', 2),
      user('u2', 'q2', 3),
      said('a2', 'half done', 4),
      tool('t1', 5),
      said('a3', 'almost', 6)
    ]
    expect(visitorItems(items, same, true)).toEqual([
      { id: 'u1', role: 'visitor', text: 'q1', at: 1 },
      { id: 'a1', role: 'agent', text: 'one', at: 2 },
      { id: 'u2', role: 'visitor', text: 'q2', at: 3 }
    ])
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1', 'a1', 'u2', 'a3'])
  })

  it('applies scrub to agent text only, keeping order: the owner wrote the support text', () => {
    const items = [
      user('u1', 'my key is sk-123', 1),
      said('a1', 'the key sk-123 is secret', 2),
      user('u2', 'team says sk-123', 3, { by: 'support' })
    ]
    const out = visitorItems(items, (t) => t.replaceAll('sk-123', '[hidden]'))
    expect(out.map((v) => [v.id, v.text])).toEqual([
      ['u1', 'my key is sk-123'],
      ['a1', 'the key [hidden] is secret'],
      ['u2', 'team says sk-123']
    ])
  })

  it('shows nothing of a turn that was stopped: its text so far is no answer, a support reply after it stays', () => {
    const items: ChatItem[] = [
      user('u1', 'q', 1),
      said('a1', 'Let me look', 2),
      { type: 'notice', id: 'n1', kind: 'stopped', text: 'Stopped', ts: 3 } as ChatItem,
      user('s1', 'A person here', 4, { by: 'support' })
    ]
    expect(visitorItems(items, same)).toEqual([
      { id: 'u1', role: 'visitor', text: 'q', at: 1 },
      { id: 's1', role: 'support', text: 'A person here', at: 4 }
    ])
  })

  it('a stopped turn does not hide the answers of the turns around it', () => {
    const items: ChatItem[] = [
      user('u1', 'q1', 1),
      said('a1', 'answer one', 2),
      user('u2', 'q2', 3),
      said('a2', 'half', 4),
      { type: 'notice', id: 'n1', kind: 'stopped', text: 'Stopped', ts: 5 } as ChatItem,
      user('u3', 'q3', 6),
      said('a3', 'answer three', 7)
    ]
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1', 'a1', 'u2', 'u3', 'a3'])
  })

  it('keeps a complete answer that no Stop notice follows, next to a support reply', () => {
    const items: ChatItem[] = [user('u1', 'q', 1), said('a1', 'Full answer.', 2), user('s1', 'A person here', 3, { by: 'support' })]
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1', 'a1', 's1'])
  })

  it('skips empty agent text', () => {
    const items = [user('u1', 'q', 1), said('a1', '   ', 2)]
    expect(visitorItems(items, same).map((v) => v.id)).toEqual(['u1'])
  })

  it('handles agent items before any user item as a turn of their own', () => {
    expect(visitorItems([said('a1', 'welcome', 1)], same).map((v) => v.id)).toEqual(['a1'])
  })
})

describe('turnRunning', () => {
  it('follows inFlight', () => {
    expect(turnRunning({ inFlight: true } as ChatMeta)).toBe(true)
    expect(turnRunning({ inFlight: false } as ChatMeta)).toBe(false)
  })
})
