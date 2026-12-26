import { describe, expect, it, vi } from 'vitest'
import type { AutoCheckCall } from '../../../src/core/agy/autoCheck'
import { CHECK_FAILED_REASON, TOO_LONG_REASON, createAgyJudge } from '../../../src/core/agy/autoJudge'

const folder = '/home/u/repo'
const sig = () => new AbortController().signal
const bash = (command: string) => ({ toolName: 'Bash', input: { command }, shown: { command }, folder })

describe('createAgyJudge', () => {
  it('answers from the rules without calling the check', async () => {
    const check = vi.fn()
    const j = createAgyJudge({ home: '/home/u', check })
    expect(await j.judge('c', bash('ls'), sig())).toEqual({ verdict: 'allow', by: 'rule', reason: 'read-only command' })
    expect(await j.judge('c', bash('rm x'), sig())).toMatchObject({ verdict: 'ask', by: 'rule' })
    expect(check).not.toHaveBeenCalled()
  })

  it('passes the rest to the check with the call cwd, and caches its verdict per chat', async () => {
    const check = vi.fn(async (_chatId: string, _call: AutoCheckCall) => ({ verdict: 'allow' as const, reason: 'runs the tests' }))
    const j = createAgyJudge({ home: '/home/u', check })
    expect(await j.judge('c', bash('npm test'), sig())).toEqual({ verdict: 'allow', by: 'check', reason: 'runs the tests' })
    await j.judge('c', bash('npm test'), sig())
    expect(check).toHaveBeenCalledTimes(1)
    expect(check.mock.calls[0]![1]).toEqual({ toolName: 'Bash', input: { command: 'npm test' }, cwd: folder, folder })
    await j.judge('other', bash('npm test'), sig())
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('gives the check, its cache and its cwd the scrubbed input; the rules see the raw one', async () => {
    const check = vi.fn(async (_chatId: string, _call: AutoCheckCall) => ({ verdict: 'allow' as const, reason: 'runs the tests' }))
    const j = createAgyJudge({ home: '/home/u', check })
    const req = (key: string) => ({
      toolName: 'Bash',
      input: { command: `npm test --token=${key}`, cwd: `/w/${key}` },
      shown: { command: 'npm test --token=[vault: T]', cwd: '/w/[vault: T]' },
      folder
    })
    await j.judge('c', req('sk-one'), sig())
    await j.judge('c', req('sk-two'), sig())
    expect(check).toHaveBeenCalledTimes(1)
    expect(check.mock.calls[0]![1]).toEqual({ toolName: 'Bash', input: req('x').shown, cwd: '/w/[vault: T]', folder })
    expect(await j.judge('c', { ...req('x'), input: { command: 'rm x' } }, sig())).toMatchObject({ verdict: 'ask', by: 'rule' })
  })

  it('checks the same call again when the chat folder changes', async () => {
    const check = vi.fn(async () => ({ verdict: 'allow' as const, reason: 'runs the tests' }))
    const j = createAgyJudge({ home: '/home/u', check })
    const input = { command: 'npm test', cwd: folder }
    const at = (f: string) => ({ toolName: 'Bash', input, shown: input, folder: f })
    await j.judge('c', at(folder), sig())
    await j.judge('c', at('/home/u/other'), sig())
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('a cache hit gives the reason shown the first time', async () => {
    for (const verdict of ['allow', 'ask'] as const) {
      const j = createAgyJudge({ home: '/home/u', check: async () => ({ verdict, reason: '' }) })
      const first = await j.judge('c', bash('npm test'), sig())
      expect(first.reason).toBe(verdict === 'allow' ? 'judged safe' : 'judged risky')
      expect(await j.judge('c', bash('npm test'), sig())).toEqual(first)
    }
  })

  it('a failed check asks, with a fixed reason, and is not cached', async () => {
    const check = vi.fn(async () => null)
    const j = createAgyJudge({ home: '/home/u', check })
    expect(await j.judge('c', bash('npm test'), sig())).toEqual({ verdict: 'ask', by: 'check', reason: CHECK_FAILED_REASON })
    await j.judge('c', bash('npm test'), sig())
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('a check that throws asks', async () => {
    const j = createAgyJudge({
      home: '/home/u',
      check: async () => {
        throw new Error('boom')
      }
    })
    expect((await j.judge('c', bash('npm test'), sig())).verdict).toBe('ask')
  })

  it('a check that throws before returning a promise asks', async () => {
    const j = createAgyJudge({
      home: '/home/u',
      check: () => {
        throw new Error('boom')
      }
    })
    expect(await j.judge('c', bash('npm test'), sig())).toEqual({ verdict: 'ask', by: 'check', reason: CHECK_FAILED_REASON })
  })

  it('asks instead of rejecting when judging itself throws', async () => {
    const j = createAgyJudge({ home: '/home/u', check: vi.fn() })
    const unreadable = {
      get command(): string {
        throw new Error('boom')
      }
    }
    // The first throws in the rules, the second when the call is measured for the check.
    for (const input of [unreadable, { command: 'npm test', n: 1n }]) {
      expect(await j.judge('c', { toolName: 'Bash', input, shown: input, folder }, sig())).toEqual({
        verdict: 'ask',
        by: 'rule',
        reason: CHECK_FAILED_REASON
      })
    }
  })

  it('an abort while the check runs asks and caches nothing', async () => {
    let ac = new AbortController()
    const check = vi.fn(async () => {
      ac.abort()
      return { verdict: 'allow' as const, reason: 'runs the tests' }
    })
    const j = createAgyJudge({ home: '/home/u', check })
    expect((await j.judge('c', bash('npm test'), ac.signal)).verdict).toBe('ask')
    ac = new AbortController()
    await j.judge('c', bash('npm test'), ac.signal)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('an aborted judge asks and calls nothing', async () => {
    const check = vi.fn()
    const ac = new AbortController()
    ac.abort()
    const j = createAgyJudge({ home: '/home/u', check })
    expect((await j.judge('c', bash('npm test'), ac.signal)).verdict).toBe('ask')
    expect(check).not.toHaveBeenCalled()
  })

  it('a call too long for the check asks without calling it', async () => {
    const check = vi.fn()
    const j = createAgyJudge({ home: '/home/u', check })
    const long = bash(`npm test -- ${'a'.repeat(4_000)}`)
    expect(await j.judge('c', long, sig())).toEqual({ verdict: 'ask', by: 'check', reason: TOO_LONG_REASON })
    expect(check).not.toHaveBeenCalled()
  })
})
