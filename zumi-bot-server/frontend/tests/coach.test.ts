import { describe, expect, it } from 'vitest'
import type { CoachEntry, CoachPreview, CoachProposal } from '@zumibot/shared/coach'
import { releaseLine, type AnsweredLine } from '../src/state/inbox'
import {
  buildBatchApplyItems,
  coachAfter,
  coachAgents,
  coachRows,
  decidedExpiry,
  decidedRows,
  defaultTarget,
  diffRows,
  filterCoachEntries,
  isDownThisWeek,
  linesBesideDecided,
  reviewWeekSummary
} from '../src/state/coach'

const HOUR = 3_600_000

const proposal = (extra: Partial<CoachProposal> = {}): CoachProposal => ({
  id: 'p1',
  chatId: 'c1',
  chatTitle: 'Fix login',
  agent: 'builder',
  quote: 'no, use pnpm',
  rule: 'Use pnpm.',
  target: 'project',
  scope: 'builder',
  createdAt: 0,
  status: 'pending',
  updatedAt: 0,
  ...extra
})
const preview = (target: CoachPreview['target'], before: string | null): CoachPreview => ({
  target,
  label: target === 'project' ? 'Project CLAUDE.md' : `${target} label`,
  path: '/x',
  before,
  hash: 'h'
})

describe('coachRows', () => {
  const before = ['# App', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', ''].join('\n')

  it('shows the added bullet with context', () => {
    const rows = coachRows(preview('project', before), proposal(), 'Use pnpm.')
    const adds = rows.filter((r) => r.kind === 'add')
    expect(adds.map((r) => r.text)).toEqual(['', '## Learned from corrections', '', '- Use pnpm.'])
    expect(rows.filter((r) => r.kind === 'ctx').length).toBeGreaterThan(0)
    // Two lines of context, never the whole file.
    expect(rows.filter((r) => r.kind === 'ctx').length).toBeLessThanOrEqual(2)
  })

  it('follows an edited rule', () => {
    const rows = coachRows(preview('project', before), proposal(), '  Always pnpm.  ')
    expect(rows.filter((r) => r.kind === 'add').map((r) => r.text)).toContain('- Always pnpm.')
  })

  it('replaces a whole line when the proposal names one', () => {
    const rows = coachRows(preview('project', 'x\nUse npm.\ny\n'), proposal({ replace: 'Use npm.' }), 'Use pnpm.')
    expect(rows.filter((r) => r.kind === 'del').map((r) => r.text)).toEqual(['Use npm.'])
    expect(rows.filter((r) => r.kind === 'add').map((r) => r.text)).toEqual(['Use pnpm.'])
  })

  it('shows the new file and its index line as added for memory', () => {
    const rows = coachRows(preview('memory', null), proposal({ target: 'memory' }), 'Use pnpm.')
    expect(rows.every((r) => r.kind === 'add')).toBe(true)
    const text = rows.map((r) => r.text).join('\n')
    expect(text).toContain('type: feedback')
    expect(text).toContain('**Why:** you said “no, use pnpm”')
    expect(text).toMatch(/- \[Use pnpm\.\]\(feedback_use_pnpm\.md\)/)
  })
})

describe('diffRows', () => {
  it('puts one gap row between two far-apart changes and none for one', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`)
    const edited = [...lines]
    edited[2] = 'two'
    edited[27] = 'twenty-seven'
    const rows = diffRows(lines.join('\n') + '\n', edited.join('\n') + '\n')
    expect(rows.filter((r) => r.kind === 'hunk')).toEqual([{ kind: 'hunk', text: '…' }])
    expect(rows.filter((r) => r.kind === 'add').map((r) => r.text)).toEqual(['two', 'twenty-seven'])
    edited[27] = 'line 27'
    expect(diffRows(lines.join('\n') + '\n', edited.join('\n') + '\n').some((r) => r.kind === 'hunk')).toBe(false)
  })
})

describe('coachAfter', () => {
  it('is the edited file for a file target', () => {
    expect(coachAfter(preview('everyone', null), proposal(), 'Use pnpm.')).toBe('## Learned from corrections\n\n- Use pnpm.\n')
  })
})

describe('defaultTarget', () => {
  it("is the proposal's target when it is previewed", () => {
    const entry: CoachEntry = { proposal: proposal({ target: 'project' }), previews: [preview('agent', 'x'), preview('project', null)] }
    expect(defaultTarget(entry)).toBe('project')
  })
  it('falls back to the first preview', () => {
    const entry: CoachEntry = { proposal: proposal({ target: 'memory' }), previews: [preview('agent', 'x'), preview('everyone', null)] }
    expect(defaultTarget(entry)).toBe('agent')
  })
})

describe('decidedRows', () => {
  const applied = (at: number, extra: Partial<NonNullable<CoachProposal['applied']>> = {}): CoachEntry => ({
    proposal: proposal({
      status: 'applied',
      decidedAt: at,
      applied: { target: 'project', path: '/p/CLAUDE.md', before: 'a', after: 'b', at, ...extra }
    }),
    previews: []
  })
  const dismissed = (at: number): CoachEntry => ({ proposal: proposal({ id: 'p2', status: 'dismissed', decidedAt: at }), previews: [] })

  it('shows an applied one for 24 hours, with Undo', () => {
    expect(decidedRows([applied(0)], 23 * HOUR)).toEqual([{ id: 'p1', text: '✓ Added to Project CLAUDE.md', undo: true }])
    expect(decidedRows([applied(0)], 25 * HOUR)).toEqual([])
  })

  it('names the agent in the label of an agent or memory target', () => {
    const e = applied(0, { target: 'agent' })
    expect(decidedRows([e], 1)[0].text).toBe("✓ Added to @Builder's instructions")
    const m = applied(0, { target: 'memory', path: 'feedback_x.md' })
    expect(decidedRows([m], 1)[0].text).toBe("✓ Added to @Builder's memory")
  })

  it('has no Undo when the undo data was not recorded', () => {
    const { before: _b, ...rest } = applied(0).proposal.applied!
    const e = applied(0)
    e.proposal.applied = rest
    expect(decidedRows([e], 1)[0].undo).toBe(false)
  })

  it('shows a dismissed one for 6 seconds', () => {
    expect(decidedRows([dismissed(0)], 5_000)).toEqual([{ id: 'p2', text: 'Dismissed', undo: true }])
    expect(decidedRows([dismissed(0)], 7_000)).toEqual([])
  })

  it('leaves out pending entries', () => {
    expect(decidedRows([{ proposal: proposal(), previews: [preview('agent', 'x')] }], 0)).toEqual([])
  })
})

describe('decidedExpiry', () => {
  it('is the time until the next row leaves, or null', () => {
    const d: CoachEntry = { proposal: proposal({ status: 'dismissed', decidedAt: 1_000 }), previews: [] }
    expect(decidedExpiry([d], 3_000)).toBe(4_000)
    expect(decidedExpiry([d], 8_000)).toBeNull()
    expect(decidedExpiry([], 0)).toBeNull()
  })
})

describe('linesBesideDecided', () => {
  const line = (key: string, text: string): AnsweredLine => ({ key, since: 0, text, until: null })
  const decided = (id: string, status: 'applied' | 'dismissed'): CoachEntry => ({
    proposal: proposal({ id, status, decidedAt: 0 }),
    previews: []
  })
  const pending: CoachEntry = { proposal: proposal({ id: 'p3' }), previews: [preview('agent', 'x')] }

  it('hides the line of a proposal once it is decided and its decided row shows', () => {
    const lines = [line('coach:p1', '✓ Added to Project CLAUDE.md'), line('coach:p2', 'Dismissed'), line('a:c1', '✓ Allowed once')]
    expect(linesBesideDecided(lines, [decided('p1', 'applied'), decided('p2', 'dismissed')]).map((l) => l.key)).toEqual(['a:c1'])
  })

  it('leaves the line of a proposal still pending (apply in flight)', () => {
    expect(linesBesideDecided([line('coach:p3', '✓ Added to x')], [pending]).map((l) => l.key)).toEqual(['coach:p3'])
  })

  it('shows the card again after a quick Undo: the line is released, so none stands over it', () => {
    // Applied, then undone inside the 4 s the line is held: the proposal is pending again, the line would come back.
    const held = [line('coach:p1', '✓ Added to Project CLAUDE.md')]
    const back: CoachEntry = { proposal: proposal({ id: 'p1' }), previews: [preview('project', null)] }
    expect(linesBesideDecided(held, [back]).map((l) => l.key)).toEqual(['coach:p1'])
    expect(linesBesideDecided(releaseLine(held, 'coach:p1'), [back])).toEqual([])
  })
})

describe('batch filtering and apply payload', () => {
  const NOW = 100 * 86_400_000
  const DAY = 86_400_000
  const entry = (overrides: Partial<CoachProposal>): CoachEntry => ({
    proposal: proposal(overrides),
    previews: [preview('project', 'a\n'), preview('agent', 'b\n')]
  })

  it('isDownThisWeek matches only rated: down proposals within 7 days', () => {
    expect(isDownThisWeek(proposal({ rated: 'down', createdAt: NOW - 2 * DAY }), NOW)).toBe(true)
    expect(isDownThisWeek(proposal({ rated: 'down', createdAt: NOW - 8 * DAY }), NOW)).toBe(false)
    expect(isDownThisWeek(proposal({ rated: 'up', createdAt: NOW - DAY }), NOW)).toBe(false)
    expect(isDownThisWeek(proposal({ createdAt: NOW - DAY }), NOW)).toBe(false)
  })

  it('filterCoachEntries filters by down-week and agent, skipping decided entries', () => {
    const entries = [
      entry({ id: 'p1', agent: 'coder', rated: 'down', createdAt: NOW - DAY }),
      entry({ id: 'p2', agent: 'writer', rated: 'down', createdAt: NOW - 2 * DAY }),
      entry({ id: 'p3', agent: 'coder', createdAt: NOW - DAY }),
      entry({ id: 'p4', agent: 'coder', rated: 'down', createdAt: NOW - DAY, status: 'dismissed' })
    ]
    expect(filterCoachEntries(entries, 'all', null, NOW).map((e) => e.proposal.id)).toEqual(['p1', 'p2', 'p3'])
    expect(filterCoachEntries(entries, 'down-week', null, NOW).map((e) => e.proposal.id)).toEqual(['p1', 'p2'])
    expect(filterCoachEntries(entries, 'down-week', 'coder', NOW).map((e) => e.proposal.id)).toEqual(['p1'])
    expect(coachAgents(entries)).toEqual([
      { name: 'coder', count: 2 },
      { name: 'writer', count: 1 }
    ])
  })

  it('buildBatchApplyItems uses card drafts, skips invalid rules, and never silently switches a vanished picked target', () => {
    const entries = [
      entry({ id: 'p1', rule: 'Use pnpm.' }),
      entry({ id: 'p2', rule: 'Stay brief.' }),
      entry({ id: 'p3', rule: 'Keep comments short.' })
    ]
    const plan = buildBatchApplyItems(entries, {
      p1: { rule: '  Use pnpm always.  ', target: 'agent' },
      p2: { rule: '# invalid', target: 'project' },
      // User explicitly picked 'memory', which is no longer in previews after reload: must be skipped, not applied to 'project'.
      p3: { rule: 'Keep comments short.', target: 'memory' }
    })
    expect(plan.invalid).toBe(2)
    expect(plan.ready).toEqual([{ id: 'p1', target: 'agent', rule: 'Use pnpm always.', hash: 'h' }])
  })

  it('reviewWeekSummary formats clear status lines', () => {
    expect(reviewWeekSummary({ reviewed: 0, proposed: 0, capped: false })).toBe('No unreviewed 👎 ratings from this week.')
    expect(reviewWeekSummary({ reviewed: 0, proposed: 0, capped: true })).toContain('Inbox is full')
    expect(reviewWeekSummary({ reviewed: 3, proposed: 0, capped: false })).toBe('Reviewed 3 👎 from this week · no new rules needed.')
    expect(reviewWeekSummary({ reviewed: 4, proposed: 2, capped: false })).toBe('Reviewed 4 👎 from this week · 2 new suggestions.')
    expect(reviewWeekSummary({ reviewed: 4, proposed: 1, capped: true })).toBe(
      'Reviewed 4 👎 from this week · 1 new suggestion (Inbox cap reached).'
    )
  })
})
