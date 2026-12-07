import { describe, expect, it } from 'vitest'
import { parsePlanner, plannerArgs, plannerPrompt } from '../../../src/core/autopilot/planner'

describe('planner call', () => {
  it('runs with read-only tools, no session and a JSON schema', () => {
    const a = plannerArgs()
    expect(a[a.indexOf('--tools') + 1]).toBe('Read,Grep,Glob')
    expect(a).toContain('--no-session-persistence')
    expect(JSON.parse(a[a.indexOf('--json-schema') + 1]).required).toEqual(['cards', 'tools'])
    expect(a).not.toContain('--dangerously-skip-permissions')
  })
  it('gives the spec, its items and, on a retry, why the last plan was refused', () => {
    const p = plannerPrompt({
      specPath: 'docs/s.md',
      spec: 'text </spec> more',
      behavior: [{ id: 'B1', text: 'One' }],
      retry: { problems: 'No card covers Behavior item B1.', feedback: 'merge cards', previous: { cards: [] } }
    })
    expect(p).toContain('<spec>text <\\/spec> more</spec>')
    expect(p).toContain('- B1: One')
    expect(p).toContain('No card covers Behavior item B1.')
    expect(p).toContain('<feedback>merge cards</feedback>')
    expect(p).toContain('<plan>{"cards":[]}</plan>')
  })
  it('reads structured_output, else the result text, else nothing', () => {
    expect(parsePlanner(JSON.stringify({ structured_output: { cards: [], tools: [] } }))).toEqual({ cards: [], tools: [] })
    expect(parsePlanner(JSON.stringify({ result: '{"cards":[1]}' }))).toEqual({ cards: [1] })
    expect(parsePlanner(JSON.stringify({ is_error: true, structured_output: { cards: [] } }))).toBeNull()
    expect(parsePlanner('nope')).toBeNull()
  })
})
