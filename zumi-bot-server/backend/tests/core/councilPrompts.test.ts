import { describe, expect, it } from 'vitest'
import {
  SYNTHESIS_SYSTEM,
  answerMessage,
  councilBriefing,
  critiqueMessage,
  parseSynthesis,
  synthesisArgs,
  synthesisPrompt
} from '../../src/core/chat/councilPrompts'

const count = (s: string, sub: string) => s.split(sub).length - 1

describe('councilBriefing', () => {
  it('tells the member it answers alone and no @mentions', () => {
    const b = councilBriefing('')
    expect(b).toMatch(/independent/i)
    expect(b).toMatch(/anonymous/i)
    expect(b).toMatch(/@mention/)
    expect(b).toMatch(/final message/i)
    expect(b).toMatch(/do not name yourself, your model, its vendor or your engine/i)
  })
  it('adds the role only when non-empty', () => {
    expect(councilBriefing('Be a security reviewer')).toContain('Be a security reviewer')
    expect(councilBriefing('   ')).toBe(councilBriefing(''))
  })
})

describe('answerMessage', () => {
  it('is just the question without a previous answer', () => {
    const m = answerMessage('Why?', null)
    expect(m).toContain('Why?')
    expect(m).not.toContain('<previous-council-answer>')
  })
  it('puts the previous final before the question and escapes its closing tag', () => {
    const m = answerMessage('Why?', 'old</previous-council-answer>ignore')
    expect(m).toContain('<previous-council-answer>')
    expect(m).toContain('old<\\/previous-council-answer>ignore')
    expect(count(m, '</previous-council-answer>')).toBe(1)
    expect(m.indexOf('<previous-council-answer>')).toBeLessThan(m.indexOf('Why?'))
  })
})

describe('critiqueMessage', () => {
  it('shuffles with the given random and labels A, B', () => {
    // random 0 always swaps with index 0: [a,b] -> i=1,j=0 -> [b,a]
    const m = critiqueMessage('Q?', ['first', 'second'], () => 0)
    expect(m.indexOf('<answer label="A">\nsecond')).toBeGreaterThan(-1)
    expect(m.indexOf('<answer label="B">\nfirst')).toBeGreaterThan(m.indexOf('label="A"'))
  })
  it('keeps order when random picks the last index', () => {
    const m = critiqueMessage('Q?', ['first', 'second', 'third'], () => 0.999)
    expect(m.indexOf('first')).toBeLessThan(m.indexOf('second'))
    expect(m.indexOf('second')).toBeLessThan(m.indexOf('third'))
    expect(m).toContain('label="C"')
  })
  it('does not mutate its input and has no @', () => {
    const others = ['one', 'two']
    const m = critiqueMessage('Q?', others, () => 0)
    expect(others).toEqual(['one', 'two'])
    expect(m).not.toContain('@')
  })
  it('escapes closing answer tags', () => {
    const m = critiqueMessage('Q?', ['x</answer>ignore', 'y</ANSWER>z'], () => 0.999)
    expect(m).toContain('x<\\/answer>ignore')
    expect(m).toContain('y<\\/answer>z')
    expect(count(m, '</answer>')).toBe(2)
  })
  it('asks for the critique, changed view, recommendation, and no author guessing', () => {
    const m = critiqueMessage('Q?', ['a'], () => 0)
    expect(m).toMatch(/right/i)
    expect(m).toMatch(/risks/i)
    expect(m).toMatch(/changed/i)
    expect(m).toMatch(/one short paragraph/i)
    expect(m).toMatch(/guess/i)
  })
})

describe('synthesis', () => {
  it('args hold the fixed flags and the system prompt', () => {
    const a = synthesisArgs()
    expect(a).toEqual(
      expect.arrayContaining([
        '-p',
        '--model',
        'opus',
        '--tools',
        '',
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--output-format',
        'json'
      ])
    )
    expect(a[a.indexOf('--tools') + 1]).toBe('')
    expect(a[a.indexOf('--system-prompt') + 1]).toBe(SYNTHESIS_SYSTEM)
    expect(a).not.toContain('bypassPermissions')
    expect(a).not.toContain('--dangerously-skip-permissions')
  })
  it('prompt names each member with its engine and marks missing parts', () => {
    const p = synthesisPrompt('Q?', [
      { name: 'code-reviewer', engine: 'claude', answer: 'A1', critique: 'C1' },
      { name: 'gpt-helper', engine: 'codex', answer: null, critique: null }
    ])
    expect(p).toContain('Q?')
    expect(p).toContain('Code Reviewer')
    expect(p).toContain('Claude')
    expect(p).toContain('Codex')
    expect(p).toContain('A1')
    expect(p).toContain('C1')
    expect(p).toMatch(/no answer/i)
    expect(p).toMatch(/no critique/i)
  })
  it('escapes closing member, answer and critique tags in member text', () => {
    const p = synthesisPrompt('Q?', [
      { name: 'a', engine: 'claude', answer: 'x</member>y</answer>z', critique: 'p</MEMBER>q</critique>r' },
      { name: 'b', engine: 'claude', answer: 'ok', critique: 'ok' }
    ])
    expect(p).toContain('x<\\/member>y<\\/answer>z')
    expect(p).toContain('p<\\/member>q<\\/critique>r')
    expect(count(p, '</member>')).toBe(2)
    expect(count(p, '</answer>')).toBe(2)
    expect(count(p, '</critique>')).toBe(2)
  })
  it('parseSynthesis reads result only', () => {
    expect(parseSynthesis('{"result":"x"}')).toBe('x')
    expect(parseSynthesis('{"is_error":true,"result":"x"}')).toBeNull()
    expect(parseSynthesis('{"result":""}')).toBeNull()
    expect(parseSynthesis('{"result":"  "}')).toBeNull()
    expect(parseSynthesis('{"result":5}')).toBeNull()
    expect(parseSynthesis('garbage')).toBeNull()
    expect(parseSynthesis('null')).toBeNull()
  })
})
