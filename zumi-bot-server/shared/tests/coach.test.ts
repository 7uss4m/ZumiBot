import { describe, expect, test } from 'vitest'
import {
  COACH_DEDUPE_MS,
  COACH_KEPT,
  COACH_UNDO_MS,
  coachEdit,
  coachMemoryInput,
  coachOn,
  emptyCoachFile,
  normalizeRule,
  pruneCoach,
  replaceableLine,
  ruleProblem,
  type CoachFile,
  type CoachProposal
} from '@zumibot/shared/coach'

const H = '## Learned from corrections'

describe('coachEdit', () => {
  test('adds a heading and bullet to a new file', () => {
    expect(coachEdit(null, 'Use pnpm.', null, 'file')).toBe(`${H}\n\n- Use pnpm.\n`)
  })

  test('appends a section to a file without one', () => {
    expect(coachEdit('# Repo\n\nText.\n', 'Use pnpm.', null, 'file')).toBe(`# Repo\n\nText.\n\n${H}\n\n- Use pnpm.\n`)
  })

  test('adds the bullet after the last bullet of an existing section, before the next heading', () => {
    const before = `${H}\n\n- A.\n- B.\n\n## Other\n\nx\n`
    expect(coachEdit(before, 'C.', null, 'file')).toBe(`${H}\n\n- A.\n- B.\n- C.\n\n## Other\n\nx\n`)
  })

  test('adds the first bullet to an empty section', () => {
    expect(coachEdit(`${H}\n\n## Other\n`, 'A.', null, 'file')).toBe(`${H}\n\n- A.\n\n## Other\n`)
  })

  test('with no final newline', () => {
    expect(coachEdit('x', 'R.', null, 'file')).toBe(`x\n\n${H}\n\n- R.\n`)
  })

  test('keeps CRLF', () => {
    expect(coachEdit('a\r\nb\r\n', 'R.', null, 'file')).toBe(`a\r\nb\r\n\r\n${H}\r\n\r\n- R.\r\n`)
    const before = `${H}\r\n\r\n- A.\r\n\r\n## Other\r\n`
    expect(coachEdit(before, 'B.', null, 'file')).toBe(`${H}\r\n\r\n- A.\r\n- B.\r\n\r\n## Other\r\n`)
  })

  test('replaces one exact line, keeping its indent and list marker', () => {
    expect(coachEdit('Rules:\n  - Use npm.\nEnd\n', 'Use pnpm.', '  - Use npm.', 'file')).toBe('Rules:\n  - Use pnpm.\nEnd\n')
    expect(coachEdit('Use npm.\nEnd\n', 'Use pnpm.', 'Use npm.', 'file')).toBe('Use pnpm.\nEnd\n')
    expect(coachEdit('1. Use npm.\n', 'Use pnpm.', '1. Use npm.', 'file')).toBe('1. Use pnpm.\n')
  })

  test('an unreplaceable line becomes an add', () => {
    expect(coachEdit('a\n', 'R.', 'missing', 'file')).toBe(`a\n\n${H}\n\n- R.\n`)
  })

  test('for an agent touches the body only', () => {
    const before = '---\nname: a\ndescription: Use npm.\n---\nBody\n'
    expect(coachEdit(before, 'Use pnpm.', 'description: Use npm.', 'agent')).toBe(
      `---\nname: a\ndescription: Use npm.\n---\nBody\n\n${H}\n\n- Use pnpm.\n`
    )
  })

  test('for an agent replaces a body line', () => {
    const before = '---\nname: a\n---\nBody\n- Use npm.\n'
    expect(coachEdit(before, 'Use pnpm.', '- Use npm.', 'agent')).toBe('---\nname: a\n---\nBody\n- Use pnpm.\n')
  })

  test('for an agent with an empty body', () => {
    expect(coachEdit('---\nname: a\n---\n', 'R.', null, 'agent')).toBe(`---\nname: a\n---\n${H}\n\n- R.\n`)
  })
})

describe('replaceableLine', () => {
  test('true for one exact line, ignoring trailing spaces', () => {
    expect(replaceableLine('a\n- Use npm.  \nb\n', '- Use npm.', 'file')).toBe(true)
  })

  test('false for a heading, a frontmatter line (agent), a line found twice, a missing line', () => {
    expect(replaceableLine('# Title\n', '# Title', 'file')).toBe(false)
    expect(replaceableLine('---\nname: a\n---\nBody\n', 'name: a', 'agent')).toBe(false)
    expect(replaceableLine('x\nx\n', 'x', 'file')).toBe(false)
    expect(replaceableLine('a\n', 'b', 'file')).toBe(false)
    expect(replaceableLine('a\n\nb\n', '', 'file')).toBe(false)
  })

  test('a body line of an agent is replaceable', () => {
    expect(replaceableLine('---\nname: a\n---\nBody\n', 'Body', 'agent')).toBe(true)
  })
})

describe('ruleProblem', () => {
  test('length', () => {
    expect(ruleProblem('')).toBe('The rule must be 1 to 200 characters.')
    expect(ruleProblem('   ')).toBe('The rule must be 1 to 200 characters.')
    expect(ruleProblem('a'.repeat(201))).toBe('The rule must be 1 to 200 characters.')
    expect(ruleProblem('a'.repeat(200))).toBeNull()
  })

  test('one line', () => {
    expect(ruleProblem('a\nb')).toBe('The rule must be one line.')
  })

  test('start', () => {
    const msg = "The rule can't start with #, --- or -."
    expect(ruleProblem('# x')).toBe(msg)
    expect(ruleProblem('--- x')).toBe(msg)
    expect(ruleProblem('- x')).toBe(msg)
  })

  test('fine', () => {
    expect(ruleProblem('Use pnpm.')).toBeNull()
    expect(ruleProblem('  Use pnpm.  ')).toBeNull()
  })
})

test('normalizeRule', () => {
  expect(normalizeRule('  Use  PNPM. ')).toBe(normalizeRule('use pnpm'))
  expect(normalizeRule('Use pnpm?!')).toBe('use pnpm')
})

test('coachOn accepts both shapes', () => {
  expect(coachOn({})).toBe(true)
  expect(coachOn({ coach: null })).toBe(true)
  expect(coachOn({ coach: true })).toBe(true)
  expect(coachOn({ coach: false })).toBe(false)
})

test('coachMemoryInput', () => {
  expect(coachMemoryInput('Use pnpm.', 'no, pnpm')).toEqual({
    title: 'Use pnpm.',
    description: 'Use pnpm.',
    type: 'feedback',
    body: 'Use pnpm.\n\n**Why:** you said “no, pnpm”'
  })
})

describe('pruneCoach', () => {
  const NOW = 10 * COACH_DEDUPE_MS
  const p = (id: string, over: Partial<CoachProposal> = {}): CoachProposal => ({
    id,
    chatId: 'c',
    chatTitle: 't',
    agent: 'a.md',
    quote: 'q',
    rule: 'r',
    target: 'agent',
    scope: 'a',
    createdAt: NOW,
    status: 'pending',
    updatedAt: NOW,
    ...over
  })
  const file = (proposals: CoachProposal[]): CoachFile => ({ ...emptyCoachFile(), proposals })

  test('emptyCoachFile', () => {
    expect(emptyCoachFile()).toEqual({ v: 1, proposals: [], agents: {} })
  })

  test('drops decided proposals older than the dedupe window, never a pending one by age', () => {
    const old = NOW - COACH_DEDUPE_MS - 1
    const out = pruneCoach(
      file([
        p('old-dismissed', { status: 'dismissed', createdAt: old, decidedAt: old }),
        p('recent-dismissed', { status: 'dismissed', decidedAt: NOW - 1000 }),
        p('old-pending', { createdAt: old })
      ]),
      NOW
    )
    expect(out.proposals.map((x) => x.id)).toEqual(['recent-dismissed', 'old-pending'])
  })

  test('strips applied before and after past the undo window', () => {
    const applied = (at: number) => ({ target: 'agent' as const, path: '/x', before: 'b', after: 'a', at })
    const out = pruneCoach(
      file([
        p('stale', { status: 'applied', decidedAt: NOW - COACH_UNDO_MS - 1, applied: applied(NOW - COACH_UNDO_MS - 1) }),
        p('fresh', { status: 'applied', decidedAt: NOW - 1000, applied: applied(NOW - 1000) })
      ]),
      NOW
    )
    expect(out.proposals[0].applied).toEqual({ target: 'agent', path: '/x', at: NOW - COACH_UNDO_MS - 1 })
    expect(out.proposals[1].applied).toEqual(applied(NOW - 1000))
  })

  test('keeps at most COACH_KEPT, newest decided first, pending last to go', () => {
    const decided = Array.from({ length: COACH_KEPT + 5 }, (_, i) =>
      p(`d${i}`, { status: 'dismissed', createdAt: NOW - 10_000 + i, decidedAt: NOW - 10_000 + i })
    )
    const pending = [p('pend', { createdAt: NOW - 20_000 })]
    const out = pruneCoach(file([pending[0], ...decided]), NOW)
    expect(out.proposals).toHaveLength(COACH_KEPT)
    expect(out.proposals.some((x) => x.id === 'pend')).toBe(true)
    expect(out.proposals.some((x) => x.id === 'd0')).toBe(false)
    expect(out.proposals.some((x) => x.id === `d${COACH_KEPT + 4}`)).toBe(true)
  })

  test('keeps the agents map', () => {
    const f = { ...file([]), agents: { a: { on: true, since: 1 } } }
    expect(pruneCoach(f, NOW).agents).toEqual({ a: { on: true, since: 1 } })
  })
})
