import { describe, expect, test } from 'vitest'
import { GROK_REFUSALS, engineCaps } from '@zumibot/shared/engine'
import type { AcpRunOptions } from '../../src/core/acp/acpRunner'
import type { RunHandle } from '../../src/core/engines/engine'
import { grokAcpMode, grokArgs, grokEngine, grokFileModel, grokModel, grokStartOf } from '../../src/core/engines/grokEngine'

const stubHandle = (): RunHandle => ({
  stop: () => {},
  send: () => false,
  done: Promise.resolve({ exitCode: 0, signal: null, stderr: '', spawnError: null, result: null, stopped: false })
})

function make(seen: AcpRunOptions[] = [], locate: () => Promise<string | null> = async () => '/usr/bin/grok') {
  return grokEngine({
    caps: () => engineCaps('grok'),
    locate,
    run: (o) => {
      seen.push(o)
      return stubHandle()
    }
  })
}

const baseTurn = {
  bin: '/usr/bin/grok',
  cwd: '/work',
  start: { kind: 'new' } as const,
  action: { kind: 'turn' as const, prompt: 'hello' },
  onEvent: () => {}
}

describe('grokFileModel', () => {
  test("drops a Claude agent file's model, as grokModel drops the rest", () => {
    for (const m of ['claude-opus-5-5', 'Claude-Sonnet-4-5', 'opus', 'inherit', '', null, undefined, 'gpt-5', 'gemini-3-pro']) {
      expect(grokFileModel(m), String(m)).toBeUndefined()
    }
    expect(grokFileModel('grok-code-fast-1')).toBe('grok-code-fast-1')
  })
})

describe('grokEngine', () => {
  test('argv pins the permission mode before agent stdio', () => {
    expect(grokArgs()).toEqual(['--permission-mode', 'default', 'agent', 'stdio'])
  })

  test('grokAcpMode: plan stays plan, everything else is default (never Turbo)', () => {
    expect(grokAcpMode('plan')).toBe('plan')
    for (const m of ['auto', 'acceptEdits', 'manual', undefined] as const) expect(grokAcpMode(m)).toBe('default')
  })

  test('grokModel drops blank and non-fitting models', () => {
    expect(grokModel('grok-4.7')).toBe('grok-4.7')
    expect(grokModel(' grok-4.6 ')).toBe('grok-4.6')
    expect(grokModel('opus')).toBeUndefined()
    expect(grokModel('inherit')).toBeUndefined()
    expect(grokModel('  ')).toBeUndefined()
    expect(grokModel(null)).toBeUndefined()
  })

  test('grokStartOf maps new and resume and refuses fork', () => {
    expect(grokStartOf({ kind: 'new' })).toEqual({ kind: 'new' })
    expect(grokStartOf({ kind: 'resume', sessionId: 's1' })).toEqual({ kind: 'resume', sessionId: 's1' })
    expect(() => grokStartOf({ kind: 'fork', sessionId: 's1', at: 'u1' })).toThrow(/fork/)
  })

  test('engine id and locate', async () => {
    const engine = make([], async () => null)
    expect(engine.engine).toBe('grok')
    expect(await engine.locate()).toBeNull()
  })

  test('start forwards options and has no effort key', () => {
    const seen: AcpRunOptions[] = []
    make(seen).start(
      { ...baseTurn, start: { kind: 'resume', sessionId: 'c1' } },
      { model: 'grok-4.7', permissionMode: 'plan', systemPrompt: 'be brief', requestTag: 't1' }
    )
    expect(seen[0]).toMatchObject({
      bin: '/usr/bin/grok',
      args: ['--permission-mode', 'default', 'agent', 'stdio'],
      cwd: '/work',
      start: { kind: 'resume', sessionId: 'c1' },
      prompt: 'hello',
      systemPrompt: 'be brief',
      requestTag: 't1',
      model: 'grok-4.7',
      mode: 'plan',
      signedOutText: GROK_REFUSALS.signedOut,
      modelFailedText: GROK_REFUSALS.modelFailed
    })
    expect('effort' in seen[0]).toBe(false)
  })

  test('model key absent when unset; auto runs as default', () => {
    const seen: AcpRunOptions[] = []
    make(seen).start(baseTurn, { permissionMode: 'auto', systemPrompt: '', requestTag: 't2' })
    expect('model' in seen[0]).toBe(false)
    expect(seen[0].mode).toBe('default')
  })

  test('refuses compact turns', () => {
    expect(() =>
      make().start({ ...baseTurn, action: { kind: 'compact', prompt: '/compact' } }, { systemPrompt: '', requestTag: 't' })
    ).toThrow(/compact/)
  })
})
