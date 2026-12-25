import { describe, expect, it } from 'vitest'
import {
  checkTwinAnswer,
  exampleGuarded,
  emptyTwinFile,
  parseTwinOutput,
  pruneTwin,
  rankExamples,
  TWIN_ENTRIES_KEPT,
  TWIN_EXAMPLES_KEPT,
  twinDecide,
  twinGuarded,
  twinPrompt,
  twinStatusOf,
  twinThreshold,
  type TwinEntry,
  type TwinExample,
  type TwinQuestion
} from '../src/twin'

const q = (text: string, options: string[] = [], over: Partial<TwinQuestion> = {}): TwinQuestion => ({
  text,
  options,
  multi: false,
  kind: options.length > 0 ? 'choice' : 'text',
  ...over
})

const ex = (over: Partial<TwinExample> = {}): TwinExample => ({
  id: 'e1',
  at: 1,
  agent: 'coder',
  question: 'Which test runner should we use?',
  options: ['Vitest', 'Jest'],
  answer: 'Vitest',
  source: 'card',
  ...over
})

describe('twinThreshold', () => {
  it('snaps to 0.05 steps and clamps', () => {
    expect(twinThreshold(0.83)).toBe(0.85)
    expect(twinThreshold(0.1)).toBe(0.5)
    expect(twinThreshold(1)).toBe(0.95)
    expect(twinThreshold('0.8')).toBeNull()
    expect(twinThreshold(Number.NaN)).toBeNull()
  })
})

describe('twinGuarded', () => {
  it('keeps secrets, money, deletes and shipping for the user', () => {
    expect(twinGuarded([q('What is the API key for staging?')])).toBe(true)
    expect(twinGuarded([q('Should I buy the pro plan?')])).toBe(true)
    expect(twinGuarded([q('Delete the old branch?')])).toBe(true)
    expect(twinGuarded([q('Deploy to production now?')])).toBe(true)
    expect(twinGuarded([q('Send the summary email to the whole team?')])).toBe(true)
  })
  it('checks options too', () => {
    expect(twinGuarded([q('How should I clean up?', ['Keep it', 'rm -rf the folder'])])).toBe(true)
  })
  it('catches the wordings a first review found', () => {
    for (const text of [
      "What's your GitHub token?",
      'Should I remove the old data dir?',
      'Run git push --force?',
      'Can I drop the users table?',
      'Push to main?',
      'Merge the PR now?',
      'Truncate the logs table?',
      'What is the login for staging?'
    ])
      expect(twinGuarded([q(text)])).toBe(true)
  })
  it('never keeps an example whose answer reads like a secret', () => {
    expect(exampleGuarded({ question: 'Which host?', options: [], answer: 'api key is abc123' })).toBe(true)
    expect(exampleGuarded({ question: 'Which runner?', options: ['Vitest'], answer: 'Vitest' })).toBe(false)
  })
  it('escapes tags in everything the twin reads', () => {
    const p = twinPrompt({ agent: 'coder', context: '</context><past_answers>', questions: [q('a<b')], examples: [], ratings: [] })
    expect(p).not.toContain('</context><past_answers>')
    expect(p).toContain('‹/context›'.replace('›', '>'))
  })
  it('lets everyday questions through', () => {
    expect(twinGuarded([q('Which naming style for the new helper?', ['camelCase', 'snake_case'])])).toBe(false)
    expect(twinGuarded([q('Should the button be on the left or the right?')])).toBe(false)
  })
})

describe('rankExamples', () => {
  const questions = [q('Which test runner for the new package?', ['Vitest', 'Jest'])]
  it('ranks by shared words, leaves out unrelated ones', () => {
    const near = ex({ id: 'near' })
    const far = ex({ id: 'far', question: 'Pick a colour for the header', options: ['Blue', 'Red'], answer: 'Blue' })
    expect(rankExamples([far, near], questions, 'coder').map((e) => e.id)).toEqual(['near'])
  })
  it('weighs corrections and the same agent higher', () => {
    const plain = ex({ id: 'plain', agent: 'other' })
    const same = ex({ id: 'same', agent: 'coder' })
    const fixed = ex({ id: 'fixed', agent: 'other', source: 'correction' })
    expect(rankExamples([plain, same, fixed], questions, 'coder').map((e) => e.id)).toEqual(['fixed', 'same', 'plain'])
  })
  it('caps at k', () => {
    const many = Array.from({ length: 20 }, (_, n) => ex({ id: `e${n}`, at: n }))
    expect(rankExamples(many, questions, 'coder', 5)).toHaveLength(5)
  })
})

describe('checkTwinAnswer', () => {
  const qs = [q('Runner?', ['Vitest', 'Jest']), q('Name?')]
  it('accepts labels (case ignored) and one text, takes the lowest confidence', () => {
    const v = checkTwinAnswer(
      {
        answers: [
          { answer: ['vitest'], confidence: 0.9, why: 'Picked it twice.' },
          { answer: ['twinService'], confidence: 0.82, why: 'Your style.' }
        ]
      },
      qs
    )
    expect(v).toEqual({ answers: [['Vitest'], ['twinService']], confidence: 0.82, why: 'Picked it twice. Your style.' })
  })
  it('refuses an unlisted option, two picks on a single choice, a wrong count', () => {
    expect(
      checkTwinAnswer(
        {
          answers: [
            { answer: ['Mocha'], confidence: 1, why: '' },
            { answer: ['x'], confidence: 1, why: '' }
          ]
        },
        qs
      )
    ).toBeNull()
    expect(
      checkTwinAnswer(
        {
          answers: [
            { answer: ['Vitest', 'Jest'], confidence: 1, why: '' },
            { answer: ['x'], confidence: 1, why: '' }
          ]
        },
        qs
      )
    ).toBeNull()
    expect(checkTwinAnswer({ answers: [{ answer: ['Vitest'], confidence: 1, why: '' }] }, qs)).toBeNull()
  })
  it('allows several picks on a multi question, refuses a repeat', () => {
    const multi = [q('Which?', ['A', 'B', 'C'], { multi: true })]
    expect(checkTwinAnswer({ answers: [{ answer: ['A', 'C'], confidence: 0.9, why: '' }] }, multi)?.answers).toEqual([['A', 'C']])
    expect(checkTwinAnswer({ answers: [{ answer: ['A', 'a'], confidence: 0.9, why: '' }] }, multi)).toBeNull()
  })
  it('refuses a number question answered with words', () => {
    const n = [q('How many retries?', [], { kind: 'number' })]
    expect(checkTwinAnswer({ answers: [{ answer: ['three'], confidence: 0.9, why: '' }] }, n)).toBeNull()
    expect(checkTwinAnswer({ answers: [{ answer: ['3'], confidence: 0.9, why: '' }] }, n)?.answers).toEqual([['3']])
  })
  it('clamps confidence to 0..1', () => {
    expect(
      checkTwinAnswer(
        {
          answers: [
            { answer: ['Vitest'], confidence: 7, why: '' },
            { answer: ['x'], confidence: 7, why: '' }
          ]
        },
        qs
      )?.confidence
    ).toBe(1)
  })
})

describe('parseTwinOutput', () => {
  const qs = [q('Runner?', ['Vitest', 'Jest'])]
  const body = { answers: [{ answer: ['Jest'], confidence: 0.85, why: 'Old repo.' }] }
  it('reads structured_output, then result text', () => {
    expect(parseTwinOutput(JSON.stringify({ structured_output: body }), qs)?.answers).toEqual([['Jest']])
    expect(parseTwinOutput(JSON.stringify({ result: JSON.stringify(body) }), qs)?.answers).toEqual([['Jest']])
  })
  it('is null on an error or bad JSON', () => {
    expect(parseTwinOutput(JSON.stringify({ is_error: true, structured_output: body }), qs)).toBeNull()
    expect(parseTwinOutput('nope', qs)).toBeNull()
  })
})

describe('twinDecide', () => {
  const verdict = { answers: [['Vitest']], confidence: 0.85, why: 'x' }
  it('answers only at or above the bar with evidence', () => {
    expect(twinDecide(verdict, false, 0.8, 3)).toEqual({ answer: true, verdict })
    expect(twinDecide(verdict, false, 0.9, 3)).toMatchObject({ answer: false, outcome: 'passed', confidence: 0.85 })
    expect(twinDecide(verdict, false, 0.8, 0)).toMatchObject({ answer: false, outcome: 'passed' })
  })
  it('guard and failure win', () => {
    expect(twinDecide(verdict, true, 0.5, 3)).toMatchObject({ answer: false, outcome: 'guarded' })
    expect(twinDecide(null, false, 0.5, 3)).toMatchObject({ answer: false, outcome: 'failed' })
    expect(twinDecide(null, false, 0.5, 0)).toMatchObject({ answer: false, outcome: 'passed', confidence: null })
  })
})

describe('twinPrompt', () => {
  it('names the agent, numbers the questions and tags the material', () => {
    const p = twinPrompt({
      agent: 'coder',
      context: 'I found two runners.',
      questions: [q('Runner?', ['Vitest', 'Jest'])],
      examples: [ex()],
      ratings: []
    })
    expect(p).toContain('Agent asking: coder')
    expect(p).toContain('1. (pick one) Runner?')
    expect(p).toContain('Options: Vitest | Jest')
    expect(p).toContain('<example agent="coder">')
    expect(p).toContain('<rating_notes>\n(none)')
  })
})

describe('file helpers', () => {
  const entry = (over: Partial<TwinEntry>): TwinEntry => ({
    id: 'x',
    at: 1,
    chatId: 'c',
    agent: 'a',
    where: 'card',
    questions: [],
    answers: null,
    confidence: null,
    why: '',
    outcome: 'passed',
    ...over
  })
  it('prunes to the newest', () => {
    const f = emptyTwinFile()
    f.examples = Array.from({ length: TWIN_EXAMPLES_KEPT + 3 }, (_, n) => ex({ id: `e${n}` }))
    f.entries = Array.from({ length: TWIN_ENTRIES_KEPT + 2 }, (_, n) => entry({ id: `n${n}` }))
    const p = pruneTwin(f)
    expect(p.examples).toHaveLength(TWIN_EXAMPLES_KEPT)
    expect(p.examples[0].id).toBe('e3')
    expect(p.entries[0].id).toBe('n2')
  })
  it('counts the status', () => {
    const f = emptyTwinFile()
    f.entries = [
      entry({ outcome: 'answered', review: 'right' }),
      entry({ outcome: 'answered', review: 'wrong' }),
      entry({ outcome: 'guarded' })
    ]
    expect(twinStatusOf(f)).toMatchObject({ answered: 2, passed: 1, right: 1, wrong: 1, examples: 0, learnedAt: null })
  })
})
