import { describe, expect, it } from 'vitest'
import { CHECK_REFUSALS, checkError, checkLabel, checkResultText, roundsLeft } from '../src/chatCheck'
import { PROCESS_REFUSALS } from '../src/processes'
import { runResultText } from '../src/runBlocks'

describe('checkError', () => {
  it('takes one line and whole rounds from 1 to 10', () => {
    expect(checkError({ command: 'npm test', rounds: 3 })).toBeNull()
    expect(checkError({ command: 'npm test', rounds: 1 })).toBeNull()
    expect(checkError({ command: 'npm test', rounds: 10 })).toBeNull()
  })
  it('refuses an empty or multi-line command and bad rounds', () => {
    expect(checkError({ command: '  ', rounds: 3 })).toBe(PROCESS_REFUSALS.command)
    expect(checkError({ command: 'a\nb', rounds: 3 })).toBe('The check command must be one line.')
    for (const rounds of [0, 11, 2.5, Number.NaN]) expect(checkError({ command: 'x', rounds })).toBe(CHECK_REFUSALS.rounds)
  })
})

describe('roundsLeft', () => {
  const check = { command: 'x', rounds: 2 }
  it('is true until the sent count reaches the rounds', () => {
    expect(roundsLeft(check, undefined)).toBe(true)
    expect(roundsLeft(check, { status: 'running', round: 1, processId: 'p', at: 0 })).toBe(true)
    expect(roundsLeft(check, { status: 'running', round: 2, processId: 'p', at: 0 })).toBe(false)
  })
})

describe('checkResultText', () => {
  const base = { command: 'npm test', output: 'FAIL a.test\n', cut: false, end: { kind: 'exit', code: 1 } as const }
  it('puts one line before the CLI format, saying the round', () => {
    const t = checkResultText({ ...base, round: 1, rounds: 3 })
    const [head, ...rest] = t.split('\n')
    expect(head).toContain('round 1 of 3')
    expect(head).toContain('runs again after your reply')
    expect(rest.join('\n')).toBe(runResultText(base))
  })
  it('says the last round is the last', () => {
    expect(checkResultText({ ...base, round: 3, rounds: 3 }).split('\n')[0]).toContain('the user takes over')
  })
})

describe('checkLabel', () => {
  const check = { command: 'x', rounds: 3 }
  const at = (status: 'running' | 'passed' | 'failing' | 'gaveUp' | 'stopped', round = 0) => ({ status, round, processId: 'p', at: 0 })
  it('names each state', () => {
    expect(checkLabel(check, undefined)).toEqual({ text: 'Check', tone: 'idle' })
    expect(checkLabel(check, at('running'))).toEqual({ text: 'Checking', tone: 'busy' })
    expect(checkLabel(check, at('running', 2))).toEqual({ text: 'Checking · 2/3', tone: 'busy' })
    expect(checkLabel(check, at('passed'))).toEqual({ text: 'Check passed', tone: 'ok' })
    expect(checkLabel(check, at('failing', 1))).toEqual({ text: 'Check failing · 1/3', tone: 'bad' })
    expect(checkLabel(check, at('gaveUp', 3))).toEqual({ text: 'Check still failing after 3', tone: 'bad' })
    expect(checkLabel(check, at('stopped'))).toEqual({ text: 'Check', tone: 'idle' })
  })
})
