import { describe, expect, it } from 'vitest'
import type { TwinEntry } from '@zumibot/shared/twin'
import { entryLines, outcomeLabel, twinCardLine, twinPercent, twinSummary } from '../src/state/twin'

describe('twin UI text', () => {
  it('formats a percent', () => {
    expect(twinPercent(0.834)).toBe('83%')
  })

  it('words the card line per state', () => {
    expect(twinCardLine(undefined)).toBeNull()
    expect(twinCardLine({ state: 'thinking' })).toBe('Your twin is thinking…')
    expect(twinCardLine({ state: 'thinking' }, 'pending')).toBe('Your twin is thinking…')
    expect(twinCardLine({ state: 'thinking' }, 'unanswered')).toBeNull()
    expect(twinCardLine({ state: 'answered', entry: 'e', confidence: 0.9, why: 'Same as last time.' })).toBe(
      'Answered by your twin (90% sure). Same as last time.'
    )
    expect(twinCardLine({ state: 'passed', why: '' })).toBe('Your twin passed this to you.')
  })

  it('pairs each question with its answer', () => {
    const e: TwinEntry = {
      id: 'e',
      at: 1,
      chatId: 'c',
      agent: 'a',
      where: 'card',
      questions: [
        { text: 'Runner?', options: ['Vitest', 'Jest'] },
        { text: 'Name?', options: [] }
      ],
      answers: [['Vitest'], ['twin']],
      confidence: 0.9,
      why: '',
      outcome: 'answered'
    }
    expect(entryLines(e)).toEqual([
      { question: 'Runner?', answer: 'Vitest' },
      { question: 'Name?', answer: 'twin' }
    ])
    expect(entryLines({ ...e, answers: null })[0].answer).toBeNull()
    expect(outcomeLabel('guarded')).toBe('Kept for you')
  })

  it('summarizes, with accuracy only once something was checked', () => {
    expect(twinSummary({ examples: 1, answered: 0, passed: 2, right: 0, wrong: 0 })).toBe(
      'Learned from 1 answer · answered 0 · passed 2 to you.'
    )
    expect(twinSummary({ examples: 40, answered: 4, passed: 1, right: 3, wrong: 1 })).toBe(
      'Learned from 40 answers · answered 4 · passed 1 to you · 75% right of the 4 you checked.'
    )
  })
})
