import * as lineDiff from '../src/lineDiff'
import { describe, expect, it, vi } from 'vitest'
import { traceLines, type LineageStep } from '../src/lineage'
const code = 'const meaningfulVariable = 12345;'
const step = (origin: string, root: string, before: string | null, after: string | null, ts = 1): LineageStep => ({
  origin,
  root,
  before,
  after,
  ts
})
describe('lineage', () => {
  it('carries a chain and leaves hand edits unknown', () => {
    expect(traceLines(code + '\nhand', 'a', [step('one', 'a', '', code)]).lines).toEqual([
      { origin: 'one', match: 'direct' },
      { unknown: 'noRecord' }
    ])
  })
  it('matches substantial code across roots but never a lone brace', () => {
    expect(traceLines(code + '\n}', 'b', [step('one', 'a', '', code + '\n}')]).lines[0]).toEqual({ origin: 'one', match: 'matched' })
    expect(traceLines('}', 'b', [step('one', 'a', '', '}')]).lines).toEqual([{ unknown: 'noRecord' }])
  })
  it('refuses conflicting roots even on exact text', () => {
    expect(traceLines(code, 'c', [step('one', 'a', '', code), step('two', 'b', '', code, 2)]).lines).toEqual([{ unknown: 'ambiguous' }])
  })
  it('does not credit restores or missing before copies', () => {
    expect(traceLines(code, 'a', [{ ...step('restore', 'a', '', code), restore: true }]).lines).toEqual([{ unknown: 'noRecord' }])
    expect(traceLines(code, 'a', [step('one', 'a', null, code)]).missingCopies).toBe(1)
    expect(traceLines(code, 'a', [step('one', 'a', null, code)]).lines).toEqual([{ unknown: 'noRecord' }])
  })
  it('normalizes CRLF and fails closed on history limits', () => {
    expect(traceLines(code + '\r\n', 'a', [step('one', 'a', '', code)]).lines[0]).toEqual({ origin: 'one', match: 'direct' })
    expect(traceLines(code, 'b', [step('one', 'a', '', code)], { maxStates: 0 }).lines[0]).toEqual({ unknown: 'limit' })
  })
})

it('preserves prior authors through a rebase and hand edits between tools', () => {
  const a = 'const firstMeaningfulVariable = 12345;',
    b = 'const secondMeaningfulVariable = 54321;'
  const answer = traceLines(a + '\n' + b + '\nhand', 'main', [step('a', 'main', '', a), step('b', 'branch', a, a + '\n' + b, 2)])
  expect(answer.lines).toEqual([{ origin: 'a', match: 'direct' }, { origin: 'b', match: 'matched' }, { unknown: 'noRecord' }])
  const changed = traceLines(a + '\nhand\n' + b, 'main', [step('a', 'main', '', a), step('b', 'main', a + '\nhand', a + '\nhand\n' + b, 2)])
  expect(changed.lines[1]).toEqual({ unknown: 'noRecord' })
})
it('restores prior authors without crediting the restore and handles delete then create', () => {
  const steps = [
    step('a', 'a', '', code),
    step('b', 'a', code, 'replacement', 2),
    { ...step('restore', 'a', 'replacement', code, 3), restore: true }
  ]
  expect(traceLines(code, 'a', steps).lines[0]).toEqual({ origin: 'a', match: 'direct' })
  expect(
    traceLines(code, 'a', [step('a', 'a', '', code), step('delete', 'a', code, '', 2), step('new', 'a', '', code, 3)]).lines[0]
  ).toEqual({ origin: 'new', match: 'direct' })
})
it('does not credit shell reformats and bounds long histories and rewrites', () => {
  expect(traceLines(code.toUpperCase(), 'a', [step('a', 'a', '', code)]).lines[0]).toEqual({ unknown: 'noRecord' })
  const before = Array.from({ length: 1100 }, (_, i) => `old ${i}`).join('\n')
  const after = Array.from({ length: 1100 }, (_, i) => `new ${i}`).join('\n')
  expect(
    traceLines(after, 'a', [step('edit', 'a', before, after)], { budgetMs: 10000 }).lines.every(
      (l) => 'unknown' in l && l.unknown === 'limit'
    )
  ).toBe(true)
})
it('traces ten thousand unchanged lines within its default budget', () => {
  const text = Array.from({ length: 10000 }, (_, i) => `const variable${i} = ${i};`).join('\n')
  const result = traceLines(text, 'a', [step('create', 'a', '', text)])
  expect(result.lines).toHaveLength(10000)
  expect(result.lines[9999]).toEqual({ origin: 'create', match: 'direct' })
})

it('does not return a partial attribution when the history bound is exhausted', () => {
  const steps = Array.from({ length: 250 }, (_, i) => step(`change${i}`, 'a', i ? code : '', code, i))
  expect(traceLines(code, 'a', steps).lines).toEqual([{ unknown: 'limit' }])
})
it('does not let an unknown root conflict with a proven match', () => {
  expect(traceLines(code, 'target', [step('unknown', 'a', null, code), step('known', 'b', '', code, 2)]).lines).toEqual([
    { origin: 'known', match: 'matched' }
  ])
})

it('keeps blank lines at the end and handles a file containing only a newline', () => {
  expect(traceLines('\n', 'a', [step('blank', 'a', '', '\n')]).lines).toEqual([{ origin: 'blank', match: 'direct' }])
  expect(traceLines(code + '\n\n', 'a', [step('code', 'a', '', code + '\n\n')]).lines).toHaveLength(2)
  expect(traceLines(code, 'a', [step('code', 'a', '', code + '\n')]).lines[0]).toEqual({ origin: 'code', match: 'direct' })
})

it('replays 150 chained edits on 5,000 lines with intervening hand edits', () => {
  let lines = Array.from({ length: 5000 }, (_, i) => `const initialVariable${i} = ${i};`)
  const steps = [step('seed', 'main', '', lines.join('\n'), 0)]
  for (let i = 1; i < 150; i++) {
    lines[i * 2] = `const handVariable${i} = 'unrecorded';`
    const before = lines.join('\n')
    lines[i * 2 + 1] = `const agentVariable${i} = 'recorded';`
    steps.push(step(`edit${i}`, 'main', before, lines.join('\n'), i))
  }
  // Count replay work independently of other workers consuming the tracing budget.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
  const diffs = vi.spyOn(lineDiff, 'diffLines')
  try {
    const result = traceLines(lines.join('\n'), 'main', steps)
    expect(result.lines[299]).toEqual({ origin: 'edit149', match: 'direct' })
    expect(result.lines[298]).toEqual({ unknown: 'noRecord' })
    expect(result.lines[4999]).toEqual({ origin: 'seed', match: 'direct' })
    expect(diffs.mock.calls.length).toBeLessThanOrEqual(298)
  } finally {
    clock.mockRestore()
    diffs.mockRestore()
  }
})
it('retains A after its squash merge and credits C in a later checkout', () => {
  const a = 'const authorAVariable = 123456;',
    c = 'const authorCVariable = 987654;'
  const result = traceLines(a + '\n' + c, 'main', [step('A', 'treeA', '', a), step('C', 'treeC', a, a + '\n' + c, 2)])
  expect(result.lines).toEqual([
    { origin: 'A', match: 'matched' },
    { origin: 'C', match: 'matched' }
  ])
})
it('keeps a hand-added brace next to recorded code unknown', () => {
  const text = code + '\n}'
  const result = traceLines(text + '\n}', 'main', [step('A', 'main', '', text)])
  expect(result.lines[2]).toEqual({ unknown: 'noRecord' })
})
it('requires exactly twenty alphanumerics for a fallback run', () => {
  for (const count of [19, 20]) {
    const text = 'a'.repeat(count)
    expect(traceLines(text, 'other', [step('A', 'main', '', text)]).lines[0]).toEqual(
      count === 20 ? { origin: 'A', match: 'matched' } : { unknown: 'noRecord' }
    )
  }
})
it('agrees when two roots inherited the same origin', () => {
  const result = traceLines(code, 'target', [step('A', 'main', '', code), step('B', 'branch', code, code, 2)])
  expect(result.lines).toEqual([{ origin: 'A', match: 'matched' }])
})

it('fails closed when replay exhausts the default time budget', () => {
  const actualDiff = lineDiff.diffLines
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
  const diffs = vi.spyOn(lineDiff, 'diffLines').mockImplementation((...args) => {
    clock.mockReturnValue(251)
    return actualDiff(...args)
  })
  try {
    const result = traceLines(code + ' final', 'main', [
      step('A', 'main', '', code),
      step('B', 'main', code, code + ' changed', 2),
      step('C', 'main', code + ' changed', code + ' final', 3)
    ])
    expect(result.lines).toEqual([{ unknown: 'limit' }])
  } finally {
    clock.mockRestore()
    diffs.mockRestore()
  }
})
