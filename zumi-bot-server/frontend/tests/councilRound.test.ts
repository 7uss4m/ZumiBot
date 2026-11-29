import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import type { CouncilPhase } from '@zumibot/shared/council'
import { councilRound, councilStageLabel, entryStatusLabel, panelOpen } from '../src/state/councilRound'

const R = 'u1'
const stamp = (phase: CouncilPhase) => ({ council: { round: R, phase } })
const answer = (id: string, agent: string, phase: 'answer' | 'critique' = 'answer', turn?: string): ChatItem => ({
  type: 'assistant',
  id,
  text: id,
  ts: 0,
  agent,
  ...(turn ? { turn } : {}),
  ...stamp(phase)
})
const thinking = (id: string, agent: string, phase: 'answer' | 'critique', turn?: string): ChatItem => ({
  type: 'thinking',
  id,
  text: id,
  ts: 0,
  agent,
  ...(turn ? { turn } : {}),
  ...stamp(phase)
})
const approval = (id: string, agent: string, status: 'pending' | 'allowed-once', turn?: string): ChatItem => ({
  type: 'approval',
  id,
  toolUseId: null,
  toolName: 'Bash',
  input: {},
  description: null,
  reason: null,
  status,
  ts: 0,
  agent,
  ...(turn ? { turn } : {}),
  ...stamp('answer')
})
const finalAnswer = (id = 'f1'): ChatItem => ({ type: 'assistant', id, text: 'final', ts: 0, ...stamp('final') })
const finalError = (id = 'fe'): ChatItem => ({ type: 'error', id, text: 'no', ts: 0, ...stamp('final') })
const memberError = (id: string, phase: 'answer' | 'critique', turn?: string): ChatItem => ({
  type: 'error',
  id,
  text: 'boom',
  ts: 0,
  ...(turn ? { turn } : {}),
  ...stamp(phase)
})
const stopped = (phase: CouncilPhase, kind: 'stopped' | 'userPaused' = 'stopped'): ChatItem => ({
  type: 'notice',
  id: `n-${kind}`,
  kind,
  text: kind,
  ts: 0,
  ...stamp(phase)
})
const user: ChatItem = { type: 'user', id: R, text: 'q', ts: 0 }

const brief = (v: ReturnType<typeof councilRound>) => v.entries.map((e) => `${e.member}/${e.phase}:${e.status}${e.waiting ? '!' : ''}`)

describe('councilRound', () => {
  it('answering: two of three members done, one still live', () => {
    const v = councilRound(
      R,
      [user, answer('a1', 'A'), answer('b1', 'B'), thinking('c0', 'C', 'answer', 't3'), answer('c1', 'C', 'answer', 't3')],
      true
    )
    expect(v.stage).toBe('answering')
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:done', 'C/answer:working'])
    expect(v.final).toBeNull()
  })

  it('keeps one entry per member and phase, however many items, ordered by first appearance', () => {
    const v = councilRound(R, [thinking('b0', 'B', 'answer'), answer('b1', 'B'), answer('a1', 'A'), thinking('b2', 'B', 'answer')], true)
    expect(v.entries.map((e) => [e.member, e.items.length])).toEqual([
      ['B', 3],
      ['A', 1]
    ])
  })

  it('critiquing: critique entries sit after the answers and a live one makes the stage critiquing', () => {
    const items = [answer('a1', 'A'), answer('b1', 'B'), answer('a2', 'A', 'critique', 't4'), answer('b2', 'B', 'critique')]
    const v = councilRound(R, items, true)
    expect(v.stage).toBe('critiquing')
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:done', 'A/critique:working', 'B/critique:done'])
  })

  it('is on the final answer once every member turn ended and no final landed', () => {
    const v = councilRound(R, [answer('a1', 'A'), answer('b1', 'B'), answer('a2', 'A', 'critique'), answer('b2', 'B', 'critique')], true)
    expect(v.stage).toBe('final')
  })

  it('done: the final answer lands in `final`, outside the entries', () => {
    const v = councilRound(R, [user, answer('a1', 'A'), answer('b1', 'B'), finalAnswer()], true)
    expect(v.stage).toBe('done')
    expect(v.final?.id).toBe('f1')
    expect(v.entries).toHaveLength(2)
    expect(v.error).toBeNull()
  })

  it('a failed final call or no answers is the round error, and the round is done', () => {
    const v = councilRound(R, [memberError('e1', 'answer', 't1'), finalError()], true)
    expect(v.stage).toBe('done')
    expect(v.error?.id).toBe('fe')
    expect(v.final).toBeNull()
  })

  it('a member whose turn errored is failed, with the error kept on the entry', () => {
    const v = councilRound(R, [answer('a1', 'A'), thinking('b0', 'B', 'answer', 't2'), memberError('e1', 'answer', 't2')], true)
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:failed'])
    expect(v.entries[1].error?.id).toBe('e1')
    expect(v.notes).toEqual([])
  })

  it('attributes an error left without its turn id to the member whose items come right before it', () => {
    const v = councilRound(R, [answer('a1', 'A'), thinking('b0', 'B', 'answer'), memberError('e1', 'answer')], true)
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:failed'])
  })

  it('a failed member with a lone error of its live turn and no item before it goes to notes', () => {
    const v = councilRound(R, [memberError('e1', 'answer', 'tX')], true)
    expect(v.entries).toEqual([])
    expect(v.notes.map((n) => n.id)).toEqual(['e1'])
  })

  it('waiting is true while a card of the entry is pending, false once answered', () => {
    expect(brief(councilRound(R, [approval('p1', 'A', 'pending', 't1')], true))).toEqual(['A/answer:working!'])
    expect(brief(councilRound(R, [approval('p1', 'A', 'allowed-once')], true))).toEqual(['A/answer:working'])
  })

  it('a stop notice makes the stage stopped, kept as `notice`, and stops a member with no reply', () => {
    const v = councilRound(R, [answer('a1', 'A'), thinking('b0', 'B', 'answer'), stopped('answer')], true)
    expect(v.stage).toBe('stopped')
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:stopped'])
    expect(v.notice?.kind).toBe('stopped')
    expect(v.notes).toEqual([])
  })

  it('a paused round reads as stopped too', () => {
    expect(councilRound(R, [answer('a1', 'A'), stopped('critique', 'userPaused')], true).stage).toBe('stopped')
  })

  it('a final answer beats a stop notice for the stage', () => {
    expect(councilRound(R, [answer('a1', 'A'), stopped('final'), finalAnswer()], true).stage).toBe('done')
  })

  it('ignores items of other rounds and unstamped items', () => {
    const other: ChatItem = { ...(answer('x', 'Z') as Extract<ChatItem, { type: 'assistant' }>), council: { round: 'u0', phase: 'answer' } }
    const v = councilRound(R, [other, { type: 'assistant', id: 'plain', text: '', ts: 0 }, answer('a1', 'A')], true)
    expect(brief(v)).toEqual(['A/answer:done'])
  })

  it('an empty round is answering with nothing in it', () => {
    expect(councilRound(R, [user], true)).toEqual({
      round: R,
      stage: 'answering',
      entries: [],
      final: null,
      error: null,
      notice: null,
      notes: []
    })
  })

  describe('stage between turns', () => {
    const answered = [answer('a1', 'A'), answer('b1', 'B')]

    it('reads critiquing between the phases: answers ended, none critiquing yet', () => {
      expect(councilRound(R, answered, true).stage).toBe('critiquing')
    })

    it('reads critiquing while some members have no critique entry yet', () => {
      expect(councilRound(R, [...answered, answer('a2', 'A', 'critique')], true).stage).toBe('critiquing')
    })

    it('is final once every member has a critique entry and all turns ended', () => {
      expect(councilRound(R, [...answered, answer('a2', 'A', 'critique'), answer('b2', 'B', 'critique')], true).stage).toBe('final')
    })

    it('is final when fewer than two answers are good, since the critique is skipped', () => {
      const failed = [answer('a1', 'A'), thinking('b0', 'B', 'answer'), memberError('e1', 'answer')]
      expect(councilRound(R, failed, true).stage).toBe('final')
      expect(councilRound(R, [answer('a1', 'A')], true).stage).toBe('final')
    })

    it('final shows only while the round runs: a cut-short round (no final, no notice) is stopped', () => {
      const cut = [...answered, answer('a2', 'A', 'critique'), answer('b2', 'B', 'critique')]
      expect(councilRound(R, cut, false).stage).toBe('stopped')
      expect(councilRound(R, answered, false).stage).toBe('stopped')
      // Even a turn that still carries its live stamp: nothing runs it any more.
      expect(councilRound(R, [answer('a1', 'A', 'answer', 't1')], false).stage).toBe('stopped')
    })

    it('a finished round is done whether or not the chat runs', () => {
      expect(councilRound(R, [...answered, finalAnswer()], false).stage).toBe('done')
    })
  })

  it('puts an error that names its member on that entry, even right after another member item', () => {
    const named: ChatItem = { ...(memberError('e1', 'answer') as Extract<ChatItem, { type: 'error' }>), agent: 'B' }
    const v = councilRound(R, [thinking('b0', 'B', 'answer'), answer('a1', 'A'), named], true)
    expect(brief(v)).toEqual(['B/answer:failed', 'A/answer:done'])
    expect(v.entries[0].error?.id).toBe('e1')
  })

  it("keeps an error that names a member with no other item as that member's failed entry", () => {
    const named: ChatItem = { ...(memberError('e1', 'answer') as Extract<ChatItem, { type: 'error' }>), agent: 'C' }
    const v = councilRound(R, [answer('a1', 'A'), named], true)
    expect(brief(v)).toEqual(['A/answer:done', 'C/answer:failed'])
    expect(v.notes).toEqual([])
  })
})

describe('councilRound with the room members', () => {
  const MEMBERS = ['A', 'B', 'C']

  it('stays answering while a silent member has no entry yet (no false final)', () => {
    const one = [answer('a1', 'A')]
    expect(councilRound(R, one, true).stage).toBe('final') // without the members, a lone answer looks like the end of the answers
    expect(councilRound(R, one, true, MEMBERS).stage).toBe('answering')
    const two = [answer('a1', 'A'), answer('b1', 'B')]
    expect(councilRound(R, two, true, MEMBERS).stage).toBe('answering')
  })

  it('keeps the old stage once every member has an answer entry', () => {
    const items = [answer('a1', 'A'), answer('b1', 'B'), answer('c1', 'C')]
    expect(councilRound(R, items, true, MEMBERS).stage).toBe('critiquing')
  })

  it('does not hold a round in answering once critiques started', () => {
    const items = [answer('a1', 'A'), answer('b1', 'B'), answer('a2', 'A', 'critique'), answer('b2', 'B', 'critique')]
    expect(councilRound(R, items, true, MEMBERS).stage).toBe('final')
  })

  it('a landed final answer is done whatever the members say', () => {
    expect(councilRound(R, [answer('a1', 'A'), finalAnswer()], true, MEMBERS).stage).toBe('done')
  })
})

describe('councilStageLabel', () => {
  const view = (items: ChatItem[], running = true) => councilRound(R, items, running, ['A', 'B', 'C'])
  it('counts the members that ended their answer, out of the room', () => {
    expect(councilStageLabel(view([answer('a1', 'A'), answer('b1', 'B'), thinking('c0', 'C', 'answer', 't')]), 3)).toBe('Answering 2/3')
  })
  it('counts critiques the same way', () => {
    const v = view([
      answer('a1', 'A'),
      answer('b1', 'B'),
      answer('c1', 'C'),
      answer('a2', 'A', 'critique'),
      thinking('b3', 'B', 'critique', 't')
    ])
    expect(councilStageLabel(v, 3)).toBe('Critiquing 1/3')
  })
  it('names the other stages', () => {
    expect(
      councilStageLabel(
        view([
          answer('a1', 'A'),
          answer('b1', 'B'),
          answer('c1', 'C'),
          answer('a2', 'A', 'critique'),
          answer('b2', 'B', 'critique'),
          answer('c2', 'C', 'critique')
        ]),
        3
      )
    ).toBe('Writing final answer')
    expect(councilStageLabel(view([answer('a1', 'A'), finalAnswer()]), 3)).toBe('Done')
    expect(councilStageLabel(view([answer('a1', 'A'), stopped('answer')]), 3)).toBe('Stopped')
  })
  it('falls back to the entries of the phase when no member count is known', () => {
    expect(councilStageLabel(councilRound(R, [answer('a1', 'A'), thinking('b0', 'B', 'answer', 't')], true), undefined)).toBe(
      'Answering 1/2'
    )
  })
})

describe('entryStatusLabel', () => {
  it('hides a status that still reads working once the round is done', () => {
    const v = councilRound(R, [thinking('a0', 'A', 'answer'), finalAnswer()], false)
    expect(v.entries[0].status).toBe('working')
    expect(entryStatusLabel(v, v.entries[0])).toBeNull()
  })
  it('shows the live and the ended states', () => {
    const v = councilRound(R, [answer('a1', 'A'), thinking('b0', 'B', 'answer', 't'), memberError('e1', 'answer', 't')], true)
    expect(entryStatusLabel(v, v.entries[0])).toBe('Done')
    expect(entryStatusLabel(v, v.entries[1])).toBe('Failed')
    const live = councilRound(R, [thinking('c0', 'C', 'answer', 't')], true)
    expect(entryStatusLabel(live, live.entries[0])).toBe('Working…')
  })
  it('reads a cut-short round as stopped', () => {
    const v = councilRound(R, [thinking('a0', 'A', 'answer')], false)
    expect(v.stage).toBe('stopped')
    expect(entryStatusLabel(v, v.entries[0])).toBe('Stopped')
  })
})

describe('panelOpen', () => {
  const running = councilRound(R, [thinking('a0', 'A', 'answer', 't')], true)
  const done = councilRound(R, [answer('a1', 'A'), finalAnswer()], true)
  it('is open while the round runs and collapsed once the final answer or error landed', () => {
    expect(panelOpen(running, null)).toBe(true)
    expect(panelOpen(done, null)).toBe(false)
    expect(panelOpen(councilRound(R, [answer('a1', 'A'), finalError()], true), null)).toBe(false)
  })
  it('keeps a stopped round open: its rows are all there is', () => {
    expect(panelOpen(councilRound(R, [answer('a1', 'A'), stopped('answer')], false), null)).toBe(true)
  })
  it("follows the reader's own toggle", () => {
    expect(panelOpen(running, false)).toBe(false)
    expect(panelOpen(done, true)).toBe(true)
  })
  it('is forced open while a card waits for the user', () => {
    const waiting = councilRound(R, [approval('p1', 'A', 'pending', 't')], true)
    expect(panelOpen(waiting, false)).toBe(true)
    const waitingDone = councilRound(R, [approval('p1', 'A', 'pending'), finalAnswer()], true)
    expect(panelOpen(waitingDone, null)).toBe(true)
  })
})

describe('councilRound with the members at work', () => {
  const MEMBERS = ['A', 'B', 'C']

  it('shows an active member with no items yet as a working row', () => {
    const v = councilRound(R, [], true, MEMBERS, ['A', 'B'])
    expect(v.stage).toBe('answering')
    expect(brief(v)).toEqual(['A/answer:working', 'B/answer:working'])
    expect(v.entries.every((e) => e.items.length === 0 && !e.waiting && e.error === null)).toBe(true)
  })

  it('adds only the members that have no entry in the phase yet', () => {
    const v = councilRound(R, [answer('a1', 'A'), thinking('b0', 'B', 'answer', 't2')], true, MEMBERS, ['B', 'C'])
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:working', 'C/answer:working'])
    expect(v.stage).toBe('answering')
  })

  it('puts a member that is active once critiques have started in the critique phase', () => {
    const items = [answer('a1', 'A'), answer('b1', 'B'), answer('a2', 'A', 'critique')]
    const v = councilRound(R, items, true, ['A', 'B'], ['B'])
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:done', 'A/critique:done', 'B/critique:working'])
    expect(v.stage).toBe('critiquing')
  })

  it('a member of the answer phase that starts to critique is not added a second time', () => {
    const v = councilRound(R, [answer('a1', 'A'), answer('b1', 'B')], true, ['A', 'B'], ['A', 'B'])
    expect(brief(v)).toEqual(['A/answer:done', 'B/answer:done'])
  })

  it('ignores the active members once the round is over or not running', () => {
    expect(councilRound(R, [answer('a1', 'A'), finalAnswer()], true, MEMBERS, ['B']).entries).toHaveLength(1)
    expect(councilRound(R, [answer('a1', 'A'), stopped('answer')], true, MEMBERS, ['B']).entries).toHaveLength(1)
    expect(councilRound(R, [], false, MEMBERS, ['B']).entries).toHaveLength(0)
  })
})

describe('councilStageLabel critiquing denominator', () => {
  it('counts the members that critique (those with an answer entry), not the room, after an answer left no entry', () => {
    const v = councilRound(
      R,
      [answer('a1', 'A'), answer('b1', 'B'), answer('a2', 'A', 'critique'), thinking('b3', 'B', 'critique', 't')],
      true,
      ['A', 'B', 'C']
    )
    expect(v.stage).toBe('critiquing')
    expect(councilStageLabel(v, 3)).toBe('Critiquing 1/2')
  })
})
