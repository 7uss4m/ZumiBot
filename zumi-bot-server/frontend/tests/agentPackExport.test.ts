import { describe, expect, it } from 'vitest'
import type { ExportPlan, ExportPreview } from '@zumibot/shared/agentPack'
import {
  addsOf,
  bannerOf,
  descriptionError,
  draftOf,
  exportNameError,
  exportRequestOf,
  keyRowsOf,
  latestWins,
  toggled
} from '../src/state/agentPackExport'

const plan = (over: Partial<ExportPlan> = {}): ExportPlan => ({
  agent: 'reviewer',
  skills: [{ name: 'pr-review', description: '', blocked: null }],
  workflows: [
    { id: 'w1', name: 'Review', adds: { agents: ['coder', 'tester'], workflows: ['Notify'] }, blocked: null },
    { id: 'w2', name: 'Ship', adds: { agents: ['tester', 'deployer'], workflows: [] }, blocked: null },
    { id: 'w3', name: 'Notify', adds: { agents: [], workflows: [] }, blocked: null }
  ],
  routines: [{ id: 'r1', name: 'Daily', adds: { agents: ['coder'] }, blocked: null }],
  keys: [],
  ...over
})

describe('draftOf', () => {
  it('ticks nothing and names the pack after the agent', () => {
    const d = draftOf(plan())
    expect(d.name).toBe('reviewer')
    expect(d.description).toBe('')
    expect([d.skills.size, d.workflows.size, d.routines.size, d.omitKeys.size]).toEqual([0, 0, 0, 0])
  })
})

describe('exportRequestOf', () => {
  it('maps sets to sorted arrays', () => {
    const d = { ...draftOf(plan()), skills: new Set(['b', 'a']), workflows: new Set(['w2', 'w1']), omitKeys: new Set(['Z_KEY', 'A_KEY']) }
    expect(exportRequestOf('reviewer', d)).toEqual({
      agent: 'reviewer',
      name: 'reviewer',
      description: '',
      skills: ['a', 'b'],
      workflows: ['w1', 'w2'],
      routines: [],
      omitKeys: ['A_KEY', 'Z_KEY']
    })
  })
})

describe('exportNameError and descriptionError', () => {
  it('rejects "My Pack" and accepts "my-pack"', () => {
    expect(exportNameError('My Pack')).not.toBeNull()
    expect(exportNameError('my-pack')).toBeNull()
    expect(exportNameError('')).not.toBeNull()
    expect(exportNameError('a'.repeat(101))).not.toBeNull()
  })
  it('allows up to 300 characters of description', () => {
    expect(descriptionError('x'.repeat(300))).toBeNull()
    expect(descriptionError('x'.repeat(301))).not.toBeNull()
  })
})

describe('addsOf', () => {
  it('unions agents and sub-workflows of ticked workflows and routines, sorted and deduplicated', () => {
    const d = { ...draftOf(plan()), workflows: new Set(['w1', 'w2']), routines: new Set(['r1']) }
    expect(addsOf(plan(), d)).toEqual({ agents: ['coder', 'deployer', 'tester'], workflows: ['Notify'] })
  })
  it('is empty with nothing ticked, and never lists the main agent', () => {
    expect(addsOf(plan(), draftOf(plan()))).toEqual({ agents: [], workflows: [] })
    const p = plan({ routines: [{ id: 'r1', name: 'Daily', adds: { agents: ['reviewer', 'coder'] }, blocked: null }] })
    expect(addsOf(p, { ...draftOf(p), routines: new Set(['r1']) }).agents).toEqual(['coder'])
  })
})

describe('toggled', () => {
  it('adds and removes without changing the set it was given', () => {
    const s = new Set(['a'])
    expect([...toggled(s, 'b')].sort()).toEqual(['a', 'b'])
    expect([...toggled(s, 'a')]).toEqual([])
    expect([...s]).toEqual(['a'])
  })
})

describe('keyRowsOf', () => {
  const keys: ExportPreview['keys'] = [
    { env: 'GITHUB_TOKEN', agents: ['reviewer'], source: 'ref' },
    { env: 'EXTRA_KEY', agents: ['reviewer', 'coder'], source: 'grant' }
  ]
  it('ticks every name by default and lets only a granted name be left out', () => {
    expect(keyRowsOf(keys, new Set())).toEqual([
      { env: 'GITHUB_TOKEN', agents: ['reviewer'], included: true, locked: true },
      { env: 'EXTRA_KEY', agents: ['reviewer', 'coder'], included: true, locked: false }
    ])
  })
  it('shows a left-out granted name unticked, but a referenced name is always in', () => {
    const rows = keyRowsOf(keys, new Set(['EXTRA_KEY', 'GITHUB_TOKEN']))
    expect(rows.map((r) => [r.env, r.included])).toEqual([
      ['GITHUB_TOKEN', true],
      ['EXTRA_KEY', false]
    ])
  })
})

describe('latestWins', () => {
  it('lets only the newest request apply its answer', () => {
    const l = latestWins()
    const a = l.next()
    expect(l.isCurrent(a)).toBe(true)
    const b = l.next()
    expect(l.isCurrent(a)).toBe(false)
    expect(l.isCurrent(b)).toBe(true)
  })
  it('drops every pending answer after cancel', () => {
    const l = latestWins()
    const a = l.next()
    l.cancel()
    expect(l.isCurrent(a)).toBe(false)
  })
})

describe('bannerOf', () => {
  it('shows nothing for a good preview and blocks nothing', () => {
    expect(bannerOf({ error: null })).toBeNull()
  })
  it('shows a sentence the server is known to send', () => {
    expect(bannerOf({ error: 'This pack is too large to import.' })).toBe('This pack is too large to import.')
    expect(
      bannerOf({ error: "reviewer's MCP servers or hooks can't be read safely. Open it in Agent Studio and save it first." })
    ).toContain('Agent Studio')
    expect(bannerOf({ error: 'workflows/wf1.json contains what looks like a secret, so the pack was refused.' })).toContain('refused')
  })
  it('replaces anything else with a fixed sentence', () => {
    expect(bannerOf({ error: 'ENOENT: /home/alice/.claude/agents/x.md' })).toBe('The pack could not be exported.')
  })
})
