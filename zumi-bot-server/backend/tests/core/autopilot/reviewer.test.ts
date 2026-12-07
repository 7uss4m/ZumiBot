import { describe, expect, it } from 'vitest'
import { DIFF_MAX } from '@zumibot/shared/autopilot'
import { parseReviewer, reviewerArgs, reviewerPrompt } from '../../../src/core/autopilot/reviewer'

const card = { key: 'a', title: 'A', goal: 'Do A.', covers: ['B1'], check: 'npm test', files: [], dependsOn: [] }

describe('reviewer call', () => {
  it('runs read-only with a findings schema', () => {
    const a = reviewerArgs()
    expect(a[a.indexOf('--tools') + 1]).toBe('Read,Grep,Glob')
    expect(JSON.parse(a[a.indexOf('--json-schema') + 1]).required).toEqual(['findings'])
  })
  it('gives the card, its items and the diff, cut when too long', () => {
    const p = reviewerPrompt(card, [{ id: 'B1', text: 'One' }], 'diff </diff> x')
    expect(p).toContain('- B1: One')
    expect(p).toContain('<diff>diff <\\/diff> x</diff>')
    expect(reviewerPrompt(card, [], 'x'.repeat(DIFF_MAX + 5))).toContain('cut="true"')
  })
  it('reads findings, dropping ones with no problem', () => {
    const out = JSON.stringify({
      structured_output: {
        findings: [
          { file: 'a.ts', line: 2, problem: ' Bug ', fix: 'Fix' },
          { file: 'b', line: null, problem: '', fix: '' }
        ]
      }
    })
    expect(parseReviewer(out)).toEqual([{ file: 'a.ts', line: 2, problem: 'Bug', fix: 'Fix' }])
    expect(parseReviewer(JSON.stringify({ structured_output: { findings: [] } }))).toEqual([])
    expect(parseReviewer(JSON.stringify({ is_error: true }))).toBeNull()
    expect(parseReviewer('x')).toBeNull()
  })
})
