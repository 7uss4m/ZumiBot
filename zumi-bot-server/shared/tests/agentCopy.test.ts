import { describe, expect, it } from 'vitest'
import { agentCopyName } from '@zumibot/shared/agentCopy'
import { NAME_PATTERN } from '@zumibot/shared/frontmatter'

describe('agentCopyName', () => {
  it('adds -copy, then numbers from 2', () => {
    expect(agentCopyName('reviewer', [])).toBe('reviewer-copy')
    expect(agentCopyName('reviewer', ['reviewer-copy'])).toBe('reviewer-copy-2')
    expect(agentCopyName('reviewer', ['reviewer-copy', 'reviewer-copy-2'])).toBe('reviewer-copy-3')
  })

  it('bumps a copy instead of stacking', () => {
    expect(agentCopyName('reviewer-copy', [])).toBe('reviewer-copy-2')
    expect(agentCopyName('reviewer-copy-4', ['reviewer-copy-5'])).toBe('reviewer-copy-6')
  })

  it('leaves a plain trailing number and a bare "copy" alone', () => {
    expect(agentCopyName('claude-5', [])).toBe('claude-5-copy')
    expect(agentCopyName('copy', [])).toBe('copy-copy')
  })

  it('keeps the agent name pattern', () => {
    for (const n of ['a', 'a-copy', 'a-copy-9', 'x1-y2']) expect(agentCopyName(n, [])).toMatch(NAME_PATTERN)
  })
})
