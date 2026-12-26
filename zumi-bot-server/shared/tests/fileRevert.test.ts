import { describe, expect, it } from 'vitest'
import { ASK_SIDE_TOOL, ASK_TOOL } from '@zumibot/shared/agentAsk'
import { listChatFiles } from '@zumibot/shared/chatFiles'
import { replyRevertState, replyRevertStates, replyRevertTargets, replyTurns, revertNote, revertPlan } from '@zumibot/shared/fileRevert'
import type { FileChange } from '@zumibot/shared/files'
import type { ChatItem, TurnEnd } from '@zumibot/shared/types'

const end = (at: string, agent?: string): TurnEnd => ({ session: 's1', at, ...(agent ? { agent } : {}) })

const change = (id: string, ts: number, path: string, over: Partial<FileChange> = {}): FileChange => ({
  id,
  ts,
  path,
  op: 'update',
  patch: null,
  before: null,
  after: null,
  ...over
})

const user = (id: string, ts: number): ChatItem => ({ type: 'user', id, text: 'hi', ts })

const assistant = (id: string, ts: number, over: Partial<Extract<ChatItem, { type: 'assistant' }> & { end?: TurnEnd }> = {}): ChatItem => ({
  type: 'assistant',
  id,
  text: 'ok',
  ts,
  ...over
})

const tool = (id: string, ts: number, over: Partial<Extract<ChatItem, { type: 'tool' }> & { end?: TurnEnd }> = {}): ChatItem => ({
  type: 'tool',
  id,
  name: 'Edit',
  input: {},
  result: 'ok',
  isError: false,
  blocked: false,
  ts,
  ...over
})

const revertedNotice = (id: string, ts: number, changes: FileChange[], shown?: string[]): ChatItem => ({
  type: 'notice',
  kind: 'reverted',
  id,
  text: 'Reverted files.',
  ts,
  changes,
  ...(shown ? { shown } : {})
})

describe('replyTurns', () => {
  it("room anchors at the member's first item after its previous end", () => {
    const items: ChatItem[] = [
      user('u1', 1),
      assistant('A1', 2, { agent: 'a' }),
      assistant('B1', 3, { agent: 'b' }),
      assistant('A2', 4, { agent: 'a', end: end('1', 'a') }),
      assistant('B2', 5, { agent: 'b', end: end('2', 'b') }),
      user('u2', 6),
      assistant('B3', 7, { agent: 'b' }),
      assistant('A3', 8, { agent: 'a' }),
      assistant('B4', 9, { agent: 'b', end: end('3', 'b') }),
      assistant('A4', 10, { agent: 'a', end: end('4', 'a') })
    ]

    expect(replyTurns(items)).toEqual([
      { endItemId: 'A2', agent: 'a', anchorIndex: 1, endIndex: 3, replyItemId: 'A2' },
      { endItemId: 'B2', agent: 'b', anchorIndex: 2, endIndex: 4, replyItemId: 'B2' },
      { endItemId: 'B4', agent: 'b', anchorIndex: 6, endIndex: 8, replyItemId: 'B4' },
      { endItemId: 'A4', agent: 'a', anchorIndex: 7, endIndex: 9, replyItemId: 'A4' }
    ])
  })

  it('skips user and notice items when anchoring single-chat turns', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t1', 2, { changes: [change('s1', 2, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 3, { end: end('1') }),
      revertedNotice('n1', 4, [change('r1', 4, '/w/a', { before: 'a1', after: 'b0' })], ['a']),
      user('u2', 5),
      tool('t2', 6, { changes: [change('s2', 6, '/w/b', { before: 'c0', after: 'c1' })] }),
      assistant('end2', 7, { end: end('2') })
    ]

    expect(replyTurns(items)).toEqual([
      { endItemId: 'end1', anchorIndex: 1, endIndex: 2, replyItemId: 'end1' },
      { endItemId: 'end2', anchorIndex: 5, endIndex: 6, replyItemId: 'end2' }
    ])
  })
})

describe('replyTurns without end stamps', () => {
  it('closes a turn with no end stamp at the next user message, or at the end of the chat', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t1', 2, { changes: [change('s1', 2, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('a1', 3),
      { type: 'error', id: 'e1', text: 'Stopped.', ts: 4 },
      user('u2', 5),
      tool('t2', 6),
      { type: 'user', id: 'st', text: 'also this', ts: 7, steered: true },
      assistant('a2', 8)
    ]
    expect(replyTurns(items).map((t) => [t.endItemId, t.anchorIndex, t.endIndex, t.replyItemId])).toEqual([
      ['e1', 1, 3, 'a1'],
      ['a2', 5, 7, 'a2']
    ])
  })

  it('a reply with an end stamp still ends there; replyItemId is its last assistant message', () => {
    const items: ChatItem[] = [user('u1', 1), assistant('a1', 2), tool('t1', 3, { end: end('1') }), user('u2', 4)]
    expect(replyTurns(items).map((t) => [t.endItemId, t.replyItemId])).toEqual([['t1', 'a1']])
  })
})

describe('replyRevertTargets', () => {
  it('keys each state by the message that shows the action, naming the turn to revert from', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      assistant('a1', 2),
      tool('t1', 3, { changes: [change('s1', 3, '/w/a', { before: 'b0', after: 'a1' })] }),
      { type: 'error', id: 'e1', text: 'Stopped.', ts: 4 }
    ]
    const files = listChatFiles(items, '/w', '/h')
    expect([...replyRevertTargets(items, files)]).toEqual([['a1', { endItemId: 'e1', state: 'revert' }]])
    expect(revertPlan(items, files, 'e1')?.rows.map((r) => r.fromId)).toEqual(['s1'])
  })
})

describe('revertPlan', () => {
  it('last reply reverts its files; earlier steps stay', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t1', 2, { changes: [change('s1', 2, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 3, { end: end('1') }),
      user('u2', 4),
      tool('t2', 5, { changes: [change('s2', 5, '/w/a', { before: 'a1', after: 'a2' })] }),
      assistant('end2', 6, { end: end('2') })
    ]
    const files = listChatFiles(items, '/w', '/h')

    const plan = revertPlan(items, files, 'end2')
    expect(plan).toEqual({
      rows: [
        {
          path: '/w/a',
          shown: 'a',
          plan: { expect: { id: 'a2' }, put: { id: 'a1' } },
          fromId: 's2',
          toId: 's2'
        }
      ],
      laterReplies: 0,
      ranCommands: false,
      askedAgents: []
    })
  })

  it('revert to here includes later replies and counts them', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t1', 2, { changes: [change('s1', 2, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 3, { end: end('1') }),
      user('u2', 4),
      tool('t2', 5, { changes: [change('s2', 5, '/w/a', { before: 'a1', after: 'a2' })] }),
      assistant('end2', 6, { end: end('2') })
    ]
    const files = listChatFiles(items, '/w', '/h')

    const plan = revertPlan(items, files, 'end1')
    expect(plan).toEqual({
      rows: [
        {
          path: '/w/a',
          shown: 'a',
          plan: { expect: { id: 'a2' }, put: { id: 'b0' } },
          fromId: 's1',
          toId: 's2'
        }
      ],
      laterReplies: 1,
      ranCommands: false,
      askedAgents: []
    })
  })

  it("room includes the other member's later changes only", () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('b_before', 2, { agent: 'b', changes: [change('sb0', 2, '/w/early.ts', { before: 'e0', after: 'e1' })] }),
      tool('a1', 3, { agent: 'a', changes: [change('sa1', 3, '/w/a.ts', { before: 'a0', after: 'a1' })] }),
      tool('b_after', 4, { agent: 'b', changes: [change('sb1', 4, '/w/late.ts', { before: 'l0', after: 'l1' })] }),
      assistant('endA', 5, { agent: 'a', end: end('1', 'a') }),
      assistant('endB', 6, { agent: 'b', end: end('2', 'b') })
    ]
    const files = listChatFiles(items, '/w', '/h')

    const plan = revertPlan(items, files, 'endA')
    expect(plan).not.toBeNull()
    expect(plan!.rows.map((r) => ({ path: r.path, agent: r.agent, fromId: r.fromId, toId: r.toId }))).toEqual([
      { path: '/w/late.ts', agent: 'b', fromId: 'sb1', toId: 'sb1' },
      { path: '/w/a.ts', agent: 'a', fromId: 'sa1', toId: 'sa1' }
    ])
    expect(plan!.laterReplies).toBe(1)
  })

  it('chains after a recorded revert', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t1', 2, { changes: [change('s1', 2, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 3, { end: end('1') }),
      user('u2', 4),
      tool('t2', 5, { changes: [change('s2', 5, '/w/a', { before: 'a1', after: 'a2' })] }),
      assistant('end2', 6, { end: end('2') }),
      revertedNotice('n1', 7, [change('r1', 7, '/w/a', { before: 'a2', after: 'a1' })], ['a'])
    ]
    const files = listChatFiles(items, '/w', '/h')

    const plan = revertPlan(items, files, 'end1')
    expect(plan?.rows[0]).toMatchObject({
      path: '/w/a',
      fromId: 's1',
      toId: 'r1',
      plan: { expect: { id: 'a1' }, put: { id: 'b0' } }
    })
  })

  it('flags Bash and asked agents', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t_early', 2, { name: 'Bash', input: { command: 'ls' } }),
      tool('ask_early', 3, { name: ASK_TOOL, input: { agent: 'ignored', message: 'hi' } }),
      assistant('end1', 4, { end: end('1') }),
      user('u2', 5),
      tool('t_edit', 6, { changes: [change('s1', 6, '/w/a', { before: 'b0', after: 'a1' })] }),
      tool('t_bash', 7, { name: 'Bash', input: { command: 'npm test' } }),
      tool('ask1', 8, { name: ASK_TOOL, input: { agent: 'reviewer', message: 'check' } }),
      tool('ask2', 9, { name: ASK_SIDE_TOOL, input: { agent: 'reviewer', question: 'ok?' } }),
      assistant('end2', 10, { end: end('2') })
    ]
    const files = listChatFiles(items, '/w', '/h')

    const plan = revertPlan(items, files, 'end2')
    expect(plan?.ranCommands).toBe(true)
    expect(plan?.askedAgents).toEqual(['reviewer'])
  })

  it('supports wildcard before-all-changes, unknown turns, and refused rows', () => {
    const items: ChatItem[] = [
      user('u1', 1),
      tool('t1', 2, { changes: [change('s1', 2, '/w/a', { before: null, after: 'a1', why: { before: 'too-big' } })] }),
      assistant('end1', 3, { end: end('1') }),
      user('u2', 4),
      tool('t2', 5, { changes: [change('s2', 5, '/w/b', { before: 'b0', after: 'b1' })] }),
      assistant('end2', 6, { end: end('2') })
    ]
    const files = listChatFiles(items, '/w', '/h')

    expect(revertPlan(items, files, 'missing')).toBeNull()

    const all = revertPlan(items, files, '*')
    expect(all).toEqual({
      rows: [
        { path: '/w/b', shown: 'b', plan: { expect: { id: 'b1' }, put: { id: 'b0' } }, fromId: 's2', toId: 's2' },
        { path: '/w/a', shown: 'a', plan: null, refused: 'noBefore', fromId: 's1', toId: 's1' }
      ],
      laterReplies: 0,
      ranCommands: false,
      askedAgents: []
    })
  })
})

describe('replyRevertState', () => {
  it('returns none / revert / revertToHere / reverted', () => {
    const items: ChatItem[] = [
      user('u0', 1),
      assistant('end0', 2, { end: end('0') }),
      user('u1', 3),
      tool('t1', 4, { changes: [change('s1', 4, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 5, { end: end('1') }),
      user('u2', 6),
      tool('t2', 7, { changes: [change('s2', 7, '/w/b', { op: 'create', before: null, after: 'c1' })] }),
      assistant('end2', 8, { end: end('2') })
    ]
    const beforeRevert = listChatFiles(items, '/w', '/h')

    expect(replyRevertState(items, beforeRevert, 'end0')).toBe('none')
    expect(replyRevertState(items, beforeRevert, 'end1')).toBe('revertToHere')
    expect(replyRevertState(items, beforeRevert, 'end2')).toBe('revert')

    // Reverting turn 2 (created file -> deleted) marks turn 2 reverted.
    const afterRevert2: ChatItem[] = [
      ...items,
      revertedNotice('n1', 9, [change('r1', 9, '/w/b', { before: 'c1', after: null, why: { after: 'deleted' } })], ['b'])
    ]
    const filesAfter2 = listChatFiles(afterRevert2, '/w', '/h')
    expect(replyRevertState(afterRevert2, filesAfter2, 'end2')).toBe('reverted')
    expect(replyRevertState(afterRevert2, filesAfter2, 'end1')).toBe('revertToHere')

    // Reverting turn 1 back to its before marks turn 1 reverted too.
    const afterRevert1: ChatItem[] = [
      ...afterRevert2,
      revertedNotice('n2', 10, [change('r2', 10, '/w/a', { before: 'a1', after: 'b0' })], ['a'])
    ]
    const filesAfter1 = listChatFiles(afterRevert1, '/w', '/h')
    expect(replyRevertState(afterRevert1, filesAfter1, 'end1')).toBe('reverted')
  })
})

describe('replyRevertStates', () => {
  it('matches replyRevertState for every reply, in one pass', () => {
    const items: ChatItem[] = [
      user('u0', 1),
      assistant('end0', 2, { end: end('0') }),
      user('u1', 3),
      tool('t1', 4, { changes: [change('s1', 4, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 5, { end: end('1') }),
      user('u2', 6),
      tool('t2', 7, { changes: [change('s2', 7, '/w/a', { before: 'a1', after: 'a2' })] }),
      assistant('end2', 8, { end: end('2') }),
      revertedNotice('n1', 9, [change('r1', 9, '/w/a', { before: 'a2', after: 'a1' })], ['a'])
    ]
    const files = listChatFiles(items, '/w', '/h')
    const states = replyRevertStates(items, files)
    expect([...states]).toEqual([
      ['end0', 'none'],
      ['end1', 'revertToHere'],
      ['end2', 'reverted']
    ])
    for (const [id, st] of states) expect(replyRevertState(items, files, id)).toBe(st)
  })

  it("partial: leaves out each agent's first loaded reply, whose start may be on an unloaded page", () => {
    const items: ChatItem[] = [
      tool('t1', 4, { changes: [change('s1', 4, '/w/a', { before: 'b0', after: 'a1' })] }),
      assistant('end1', 5, { end: end('1') }),
      user('u2', 6),
      tool('t2', 7, { changes: [change('s2', 7, '/w/b', { before: 'b0', after: 'b1' })] }),
      assistant('end2', 8, { end: end('2') })
    ]
    const files = listChatFiles(items, '/w', '/h')
    const states = replyRevertStates(items, files, { partial: true })
    expect(states.has('end1')).toBe(false)
    expect(states.get('end2')).toBe('revert')
  })
})

describe('revertPlan untracked tools', () => {
  it('flags file-changing tools that are not tracked, but not blocked calls', () => {
    const run = (name: string, over: Partial<Extract<ChatItem, { type: 'tool' }>> = {}): boolean => {
      const items: ChatItem[] = [
        user('u1', 1),
        tool('t_edit', 2, { changes: [change('s1', 2, '/w/a', { before: 'b0', after: 'a1' })] }),
        tool('t_x', 3, { name, ...over }),
        assistant('end1', 4, { end: end('1') })
      ]
      return revertPlan(items, listChatFiles(items, '/w', '/h'), 'end1')!.ranCommands
    }
    expect(run('Bash')).toBe(true)
    expect(run('AcpCall')).toBe(true)
    expect(run('NotebookEdit')).toBe(true)
    expect(run('AcpEdit', { input: { paths: ['/w/x'], delete: true } })).toBe(true)
    expect(run('AcpEdit', { input: { paths: ['/w/x'], move: true } })).toBe(true)
    expect(run('Read')).toBe(false)
    expect(run('Bash', { blocked: true })).toBe(false)
  })
})

describe('revertNote', () => {
  it("lists files reverted since this agent's last reply, null otherwise", () => {
    const items: ChatItem[] = [
      user('u1', 1),
      assistant('endA1', 2, { agent: 'a', end: end('1', 'a') }),
      revertedNotice('n1', 3, [], ['src/a.ts', 'src/b.ts']),
      revertedNotice('n2', 4, [], ['src/b.ts', 'src/c.ts']),
      assistant('endB1', 5, { agent: 'b', end: end('2', 'b') })
    ]

    expect(revertNote(items, 'a')).toBe(
      'The user reverted these files since your last reply; read them again before editing: src/a.ts, src/b.ts, src/c.ts.'
    )
    expect(revertNote(items, 'b')).toBeNull()
    expect(revertNote(items, 'c')).toBe(
      'The user reverted these files since your last reply; read them again before editing: src/a.ts, src/b.ts, src/c.ts.'
    )

    // Single chat (agent undefined): notices after the last reply.
    const single: ChatItem[] = [user('u1', 1), assistant('end1', 2, { end: end('1') }), revertedNotice('n1', 3, [], ['src/app.ts'])]
    expect(revertNote(single)).toBe('The user reverted these files since your last reply; read them again before editing: src/app.ts.')
    expect(revertNote([...single, assistant('end2', 4, { end: end('2') })])).toBeNull()
  })
})
