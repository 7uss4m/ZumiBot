import { describe, expect, it } from 'vitest'
import type { AuditDecision } from '../src/audit'
import { approvedCommandOf, suggestRules } from '../src/ruleSuggest'

const rec = (decision: AuditDecision, input: unknown = { command: 'npm test' }, tool = 'Bash', runKind = 'chat' as const) => ({
  tool,
  decision,
  input,
  runKind
})

describe('approvedCommandOf', () => {
  it('takes a Bash command the user approved on a card', () => {
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'once' }))).toBe('npm test')
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'chat' }))).toBe('npm test')
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'agent' }))).toBe('npm test')
  })

  it('skips rules, the mode, a step, denials, side runs, other tools and odd input', () => {
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'step' }))).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'allowedByChatRule' }))).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'allowedByMode' }))).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'deniedByUser' }))).toBeNull()
    expect(approvedCommandOf({ ...rec({ kind: 'approvedByUser', scope: 'once' }), runKind: 'side' })).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'once' }, { command: 'x' }, 'Edit'))).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'once' }, { command: 3 }))).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'once' }, { command: '  ' }))).toBeNull()
    expect(approvedCommandOf(rec({ kind: 'approvedByUser', scope: 'once' }, null))).toBeNull()
  })
})

describe('suggestRules', () => {
  it('suggests a prefix once its approvals reach the minimum', () => {
    const approved = new Map([
      ['npm test', 3],
      ['npm test -- --run foo', 2]
    ])
    expect(suggestRules('npm test', approved, [])).toEqual([{ part: 'npm test', prefix: 'npm test', count: 5 }])
    expect(suggestRules('npm test', approved, [], 6)).toEqual([])
  })

  it('counts a part of a longer approved command, but not a different command', () => {
    const approved = new Map([
      ['cd /repo && npm test', 4],
      ['npm testing', 9],
      ['npm run build', 9]
    ])
    expect(suggestRules('npm test', approved, [], 4)).toEqual([{ part: 'npm test', prefix: 'npm test', count: 4 }])
  })

  it('skips read-only helpers, shells and parts a held rule covers', () => {
    const approved = new Map([['ls -la && bash -c x && npm test && git push', 10]])
    const out = suggestRules('ls -la && bash -c x && npm test && git push', approved, ['Bash(npm test:*)'])
    expect(out.map((s) => s.prefix)).toEqual(['git push'])
  })

  it('orders by count and keeps at most three', () => {
    const approved = new Map([
      ['a1 x', 5],
      ['a2 x', 9],
      ['a3 x', 7],
      ['a4 x', 6]
    ])
    expect(suggestRules('a1 x && a2 x && a3 x && a4 x', approved, []).map((s) => s.count)).toEqual([9, 7, 6])
  })

  it('gives nothing with no approvals', () => {
    expect(suggestRules('npm test', new Map(), [])).toEqual([])
  })
})
