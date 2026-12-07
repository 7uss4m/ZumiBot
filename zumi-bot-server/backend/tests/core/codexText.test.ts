import { describe, expect, it } from 'vitest'
import { codexText } from '../../src/core/codex/codexText'
import type { CodexRunOptions } from '../../src/core/codex/codexRunner'
import type { RunEvent } from '../../src/core/chat/streamParser'
import type { RunHandle, RunOutcome } from '../../src/core/engines/engine'

const outcome = (o: Partial<RunOutcome> = {}): RunOutcome => ({
  exitCode: 0,
  signal: null,
  stderr: '',
  spawnError: null,
  result: null,
  stopped: false,
  ...o
})
const result = (isError = false): RunEvent =>
  ({
    kind: 'result',
    subtype: 'success',
    isError,
    numTurns: 1,
    sessionId: 't',
    denials: [],
    windows: {},
    uuid: 'u',
    cost: null
  }) as RunEvent

// A fake run: plays `events` once it starts, then ends with `end`.
function fakeRun(script: { events: RunEvent[]; end: Partial<RunOutcome> }[]) {
  const calls: CodexRunOptions[] = []
  const sent: unknown[] = []
  let stops = 0
  const run = (o: CodexRunOptions): RunHandle => {
    calls.push(o)
    const step = script[calls.length - 1]!
    const done = new Promise<RunOutcome>((resolve) =>
      setTimeout(() => {
        for (const e of step.events) o.onEvent(e)
        resolve(outcome(step.end))
      }, 0)
    )
    return { stop: () => void stops++, send: (m) => (sent.push(m), true), done }
  }
  return { run, calls, sent, stops: () => stops }
}

const base = (run: (o: CodexRunOptions) => RunHandle, signal = new AbortController().signal) => ({
  bin: '/bin/codex',
  cwd: '/w',
  system: 'sys',
  prompt: 'material',
  signal,
  run
})

describe('codexText', () => {
  it('runs one new read-only, untrusted thread with the deny hook, and answers with the reply', async () => {
    const f = fakeRun([
      { events: [{ kind: 'assistantText', text: '## Goal' }, { kind: 'assistantText', text: 'Ship' }, result()], end: {} }
    ])
    expect(await codexText(base(f.run))).toBe('## Goal\n\nShip')
    const o = f.calls[0]!
    expect(o.start).toEqual({ kind: 'new' })
    expect(o.action).toEqual({ kind: 'turn', prompt: 'material' })
    expect(o.thread).toMatchObject({ cwd: '/w', permissionMode: 'manual', sandbox: 'read-only', baseInstructions: 'sys', mcpServers: [] })
    expect(o.thread.hooks).toHaveLength(1)
    expect(o.questions).toBe(false)
  })

  it('declines every tool request', async () => {
    const ask = {
      kind: 'permissionRequest',
      requestId: 'r1',
      toolName: 'Bash',
      input: {},
      description: null,
      reason: null,
      toolUseId: null
    }
    const f = fakeRun([{ events: [ask as RunEvent, { kind: 'assistantText', text: 'ok' }, result()], end: {} }])
    expect(await codexText(base(f.run))).toBe('ok')
    expect(JSON.stringify(f.sent)).toContain('No tools while writing a summary')
  })

  it('is null on an error result, an empty reply or a failed spawn', async () => {
    expect(await codexText(base(fakeRun([{ events: [{ kind: 'assistantText', text: 'x' }, result(true)], end: {} }]).run))).toBeNull()
    expect(await codexText(base(fakeRun([{ events: [result()], end: {} }]).run))).toBeNull()
    expect(await codexText(base(fakeRun([{ events: [], end: { spawnError: 'ENOENT' } }]).run))).toBeNull()
  })

  it('retries untrusted hooks fresh, then without the hook', async () => {
    const f = fakeRun([
      { events: [], end: { hooksUntrusted: true } },
      { events: [], end: { hooksUntrusted: true } },
      { events: [{ kind: 'assistantText', text: 'done' }, result()], end: {} }
    ])
    expect(await codexText(base(f.run))).toBe('done')
    expect(f.calls.map((c) => [c.freshHookTrust ?? false, c.thread.hooks?.length ?? 0])).toEqual([
      [false, 1],
      [true, 1],
      [false, 0]
    ])
    // Still read-only and untrusted without the hook.
    expect(f.calls[2]!.thread).toMatchObject({ sandbox: 'read-only', permissionMode: 'manual' })
  })

  it('rejects and stops the run on abort', async () => {
    const ac = new AbortController()
    const f = fakeRun([{ events: [], end: {} }])
    const p = codexText(base(f.run, ac.signal))
    ac.abort()
    await expect(p).rejects.toThrow('aborted')
    expect(f.stops()).toBe(1)
  })
})
