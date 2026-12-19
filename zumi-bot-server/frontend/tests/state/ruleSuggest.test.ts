import { describe, expect, it } from 'vitest'
import {
  chosenSuggestions,
  dismissSuggestions,
  notDismissed,
  quickPrefixLabel,
  suggestAgent,
  suggestCommandOf,
  suggestHead
} from '../../src/state/ruleSuggest'

const memStore = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}

describe('suggestAgent', () => {
  it('names an agent whose engine takes prefix rules, outside workflow chats', () => {
    expect(suggestAgent({ name: 'tester', error: null })).toEqual({ agent: 'tester', engine: 'claude' })
    expect(suggestAgent({ name: 'tester', error: null }, {})).toEqual({ agent: 'tester', engine: 'claude' })
    expect(suggestAgent({ name: 'homelab', error: null, provider: 'agy' })).toEqual({ agent: 'homelab', engine: 'agy' })
    expect(suggestAgent({ name: 'g', error: null, provider: 'grok' })).toEqual({ agent: 'g', engine: 'grok' })
    expect(suggestAgent({ name: 'a', error: null, provider: 'acp' })).toEqual({ agent: 'a', engine: 'acp' })
    expect(suggestAgent({ name: 'o', error: null, provider: 'ollama' })).toBeNull()
    expect(suggestAgent({ name: 'tester', error: 'bad' })).toBeNull()
    expect(suggestAgent({ name: 'zumi-bot', error: null })).toBeNull()
    expect(suggestAgent({ name: '', error: null })).toBeNull()
    expect(suggestAgent({ name: 'coder', error: null, provider: 'codex' })).toBeNull()
    expect(suggestAgent({ name: 'tester', error: null }, { workflow: {} as never })).toBeNull()
    expect(suggestAgent({ name: 'tester', error: null }, { workflowTest: {} as never })).toBeNull()
  })
})

describe('quickPrefixLabel', () => {
  it('names each prefix rule', () => {
    expect(quickPrefixLabel(['git status'])).toBe('Allow git status:* for this agent')
    expect(quickPrefixLabel(['ls', 'grep'])).toBe('Allow ls:*, grep:* for this agent')
  })
})

describe('suggestCommandOf', () => {
  it('takes a pending Bash card command only', () => {
    expect(suggestCommandOf({ toolName: 'Bash', input: { command: 'npm test' }, status: 'pending' })).toBe('npm test')
    expect(suggestCommandOf({ toolName: 'Bash', input: { command: 'npm test' }, status: 'allowed' })).toBeNull()
    expect(suggestCommandOf({ toolName: 'Edit', input: { command: 'npm test' }, status: 'pending' })).toBeNull()
    expect(suggestCommandOf({ toolName: 'Bash', input: { command: ' ' }, status: 'pending' })).toBeNull()
    expect(suggestCommandOf({ toolName: 'Bash', input: null, status: 'pending' })).toBeNull()
  })
})

describe('suggestHead', () => {
  it('names the prefix and count for one, a short line for several', () => {
    expect(suggestHead([{ part: 'npm test', prefix: 'npm test', count: 12 }], 'Tester')).toBe(
      'You approved npm test 12 times for Tester. Always allow?'
    )
    expect(
      suggestHead(
        [
          { part: 'a x', prefix: 'a x', count: 5 },
          { part: 'b x', prefix: 'b x', count: 6 }
        ],
        'Tester'
      )
    ).toBe('You approved these often for Tester. Always allow?')
  })
})

describe('chosenSuggestions', () => {
  it('sends ticked, valid, trimmed prefixes once and reports bad ones', () => {
    const rows = [
      { part: 'npm test', prefix: ' npm test ', count: 5, ticked: true },
      { part: 'git push', prefix: 'git push', count: 5, ticked: false },
      { part: 'npm test', prefix: 'npm test', count: 5, ticked: true },
      { part: 'npm test', prefix: 'npm run', count: 5, ticked: true },
      { part: 'npm test', prefix: 'bash', count: 5, ticked: true }
    ]
    const out = chosenSuggestions(rows, 'npm test && git push')
    expect(out.prefixes).toEqual(['npm test'])
    expect(out.rules).toEqual(['Bash(npm test:*)'])
    expect(out.errors[0]).toBeNull()
    expect(out.errors[1]).toBeNull()
    expect(out.errors[3]).toMatch(/start of one command/)
    expect(out.errors[4]).toMatch(/run any command/)
  })
})

describe('dismissed suggestions', () => {
  it('hides what the user turned down, per agent', () => {
    const s = memStore()
    const rows = [
      { part: 'npm test', prefix: 'npm test', count: 5 },
      { part: 'git push', prefix: 'git push', count: 5 }
    ]
    dismissSuggestions('a', ['npm test'], s)
    expect(notDismissed('a', rows, s).map((r) => r.prefix)).toEqual(['git push'])
    expect(notDismissed('b', rows, s)).toHaveLength(2)
    dismissSuggestions('a', ['npm test'], s) // no repeat
    expect(JSON.parse(s.m.get('zumibot.ruleSuggest.dismissed')!)).toEqual(['a\nnpm test'])
  })

  it('survives broken or missing storage', () => {
    const s = memStore()
    s.setItem('zumibot.ruleSuggest.dismissed', '{bad')
    expect(notDismissed('a', [{ part: 'x y', prefix: 'x y', count: 5 }], s)).toHaveLength(1)
    expect(notDismissed('a', [{ part: 'x y', prefix: 'x y', count: 5 }], null)).toHaveLength(1)
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full')
      }
    }
    expect(() => dismissSuggestions('a', ['x y'], throwing)).not.toThrow()
  })
})
