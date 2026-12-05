import { describe, expect, it } from 'vitest'
import {
  TERMINAL_INPUT_MAX,
  isTerminalId,
  sortTerminals,
  terminalInput,
  terminalSize,
  terminalTitle,
  type TerminalInfo
} from '../src/terminals'

const info = (id: string, startedAt: number): TerminalInfo => ({
  id,
  chatId: 'c1',
  title: 'shell',
  cwd: '/',
  startedAt,
  endedAt: null,
  state: 'running',
  exitCode: null,
  endedBy: null,
  cols: 80,
  rows: 24
})

describe('terminals', () => {
  it('isTerminalId matches t_ plus 10 hex only', () => {
    expect(isTerminalId('t_0123456789')).toBe(true)
    expect(isTerminalId('t_123')).toBe(false)
    expect(isTerminalId('p_0123456789')).toBe(false)
    expect(isTerminalId('t_0123456789a')).toBe(false)
    expect(isTerminalId(42)).toBe(false)
  })

  it('terminalSize accepts integers inside the bounds', () => {
    expect(terminalSize(80, 24)).toEqual({ cols: 80, rows: 24 })
    expect(terminalSize(2, 1)).toEqual({ cols: 2, rows: 1 })
    expect(terminalSize(500, 300)).toEqual({ cols: 500, rows: 300 })
  })

  it('terminalSize throws TypeError outside the bounds or for non-integers', () => {
    expect(() => terminalSize(1, 24)).toThrow(TypeError)
    expect(() => terminalSize(501, 24)).toThrow(TypeError)
    expect(() => terminalSize(80, 0)).toThrow(TypeError)
    expect(() => terminalSize(80, 301)).toThrow(TypeError)
    expect(() => terminalSize(80.5, 24)).toThrow(TypeError)
    expect(() => terminalSize('80', 24)).toThrow(TypeError)
    expect(() => terminalSize(80, NaN)).toThrow(TypeError)
  })

  it('terminalInput accepts control bytes and refuses oversize', () => {
    expect(terminalInput('\x03\x1b[A')).toBe('\x03\x1b[A')
    expect(terminalInput('')).toBe('')
    expect(() => terminalInput(5)).toThrow(new TypeError('input must be a string'))
    const big = 'x'.repeat(TERMINAL_INPUT_MAX + 1)
    expect(() => terminalInput(big)).toThrow(TypeError)
    try {
      terminalInput(big)
    } catch (e) {
      expect((e as Error).message).toBe('input too long')
      expect((e as Error).message).not.toContain('xxx')
    }
    expect(terminalInput('x'.repeat(TERMINAL_INPUT_MAX))).toHaveLength(TERMINAL_INPUT_MAX)
  })

  it('terminalTitle strips OSC wrappers and control chars, caps at 40, falls back', () => {
    expect(terminalTitle('\x1b]0;vim\x07', 1)).toBe('vim')
    expect(terminalTitle('\x1b]2;~/src — vim\x1b\\', 1)).toBe('~/src — vim')
    expect(terminalTitle('  a\x00b\x1b[31mc\r\n  ', 1)).toBe('abc')
    expect(terminalTitle('', 2)).toBe('shell 2')
    expect(terminalTitle('\x07\x1b ', 3)).toBe('shell 3')
    expect(terminalTitle('a'.repeat(60), 1)).toHaveLength(40)
  })

  it('sortTerminals orders by startedAt ascending without mutating', () => {
    const list = [info('t_000000000b', 30), info('t_000000000a', 10), info('t_000000000c', 20)]
    expect(sortTerminals(list).map((t) => t.startedAt)).toEqual([10, 20, 30])
    expect(list[0].startedAt).toBe(30)
  })
})
