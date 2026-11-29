import { describe, expect, it } from 'vitest'
import {
  ENTRY_RE,
  PACK_LIMITS,
  PACK_TEXT,
  assemblePack,
  packFileName,
  parseManifest,
  parsePlaceholder,
  placeholder,
  type PackManifest
} from '@zumibot/shared/agentPack'

const good: PackManifest = {
  format: 'zumibot-pack',
  version: 1,
  name: 'dev-team',
  description: 'Reviewer and coder',
  createdWith: '0.1.4',
  createdAt: '2026-11-28T10:00:00Z',
  main: 'reviewer',
  agents: [
    { name: 'reviewer', file: 'agents/reviewer.md' },
    { name: 'coder', file: 'agents/coder.md' }
  ],
  skills: [{ name: 'pr-review', dir: 'skills/pr-review', files: ['SKILL.md', 'scripts/check.sh'], exec: ['scripts/check.sh'] }],
  workflows: [{ id: 'wf1', file: 'workflows/wf1.json' }],
  routines: [{ id: 'rt1', file: 'routines/rt1.json' }],
  folders: [{ id: 'f1', hint: 'my-repo' }],
  keys: [{ env: 'GITHUB_TOKEN', agents: ['reviewer'] }],
  httpKeys: [{ id: 'k1', label: 'GITHUB_TOKEN' }],
  chats: [{ id: 'c1', label: 'Standup' }],
  emailAccounts: [{ id: 'e1', label: 'work inbox' }],
  droppedFilters: [{ workflow: 'wf1', field: 'body.chat.id' }]
}
const text = (m: unknown) => JSON.stringify(m)
const bytes = (s: string) => new TextEncoder().encode(s)

const workflow = {
  packId: 'wf1',
  name: 'Review',
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [{ id: 't', handle: 't', name: 'Start', x: 0, y: 0, kind: 'trigger' }],
  edges: []
}
const routine = {
  packId: 'rt1',
  name: 'Daily',
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  target: { kind: 'new-chat', agent: 'coder', cwd: '{{pack:folder:f1}}' },
  prompt: 'Go',
  limitPolicy: 'wait',
  missedPolicy: 'run-once',
  sessionPolicy: 'continue',
  command: null
}
const entriesOf = (m: PackManifest = good): Map<string, Uint8Array> =>
  new Map<string, Uint8Array>([
    ['manifest.json', bytes(text(m))],
    ['agents/reviewer.md', bytes('---\nname: reviewer\n---\nHi')],
    ['agents/coder.md', bytes('---\nname: coder\n---\nHi')],
    ['skills/pr-review/SKILL.md', bytes('# skill')],
    ['skills/pr-review/scripts/check.sh', bytes('#!/bin/sh')],
    ['workflows/wf1.json', bytes(text(workflow))],
    ['routines/rt1.json', bytes(text(routine))]
  ])

describe('placeholders', () => {
  it('round trip', () => {
    expect(placeholder('folder', 'f1')).toBe('{{pack:folder:f1}}')
    expect(placeholder('httpKey', 'k1')).toBe('{{pack:httpKey:k1}}')
    expect(parsePlaceholder('{{pack:folder:f1}}')).toEqual({ kind: 'folder', id: 'f1' })
    expect(parsePlaceholder('{{pack:email:e12}}')).toEqual({ kind: 'email', id: 'e12' })
    expect(parsePlaceholder('x {{pack:folder:f1}}')).toBeNull()
    expect(parsePlaceholder('{{pack:folder:f1}} x')).toBeNull()
    expect(parsePlaceholder('{{pack:other:f1}}')).toBeNull()
    expect(parsePlaceholder('{{pack:folder:}}')).toBeNull()
    expect(parsePlaceholder('')).toBeNull()
  })
})

describe('ENTRY_RE', () => {
  it('accepts the five kinds of entry and nothing else', () => {
    for (const ok of [
      'manifest.json',
      'agents/a-b.md',
      'skills/x/SKILL.md',
      'skills/x/a/b/c.png',
      'workflows/Wf-1.json',
      'routines/r1.json'
    ])
      expect(ENTRY_RE.test(ok)).toBe(true)
    for (const bad of ['agents/A.md', 'agents/a/b.md', 'x.json', 'workflows/a_b.json', 'skills/X/SKILL.md', 'skills/x', 'agents/a.md/'])
      expect(ENTRY_RE.test(bad)).toBe(false)
  })
})

describe('parseManifest', () => {
  it('parses a good manifest', () => {
    expect(parseManifest(text(good))).toEqual(good)
  })
  it('defaults an absent droppedFilters to none', () => {
    const { droppedFilters: _d, ...rest } = good
    expect(parseManifest(text(rest))).toEqual({ ...good, droppedFilters: [] })
  })
  it('refuses a newer version', () => {
    expect(parseManifest(text({ ...good, version: 2 }))).toEqual({ error: PACK_TEXT.newerVersion })
  })
  it('refuses another format, a bad version and bad JSON', () => {
    for (const bad of [
      { ...good, format: 'other' },
      { ...good, version: 0 },
      { ...good, version: '1' },
      { ...good, version: 1.5 }
    ])
      expect(parseManifest(text(bad))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest('{nope')).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest('[]')).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest('null')).toEqual({ error: PACK_TEXT.badManifest })
  })
  it('ignores unknown extra keys, also nested', () => {
    const m = parseManifest(text({ ...good, future: 1, agents: good.agents.map((a) => ({ ...a, extra: true })) }))
    expect(m).not.toHaveProperty('error')
    expect(m).toEqual(good)
  })
  it('refuses main not among agents, an agent name failing NAME_PATTERN, a description over 300', () => {
    for (const bad of [
      { ...good, main: 'nobody' },
      { ...good, agents: [{ name: 'Bad Name', file: 'agents/Bad Name.md' }], main: 'Bad Name' },
      { ...good, description: 'x'.repeat(301) }
    ])
      expect(parseManifest(text(bad))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text({ ...good, description: 'x'.repeat(300) }))).not.toHaveProperty('error')
  })
  it('refuses a pack name failing NAME_PATTERN', () => {
    expect(parseManifest(text({ ...good, name: 'Dev Team' }))).toEqual({ error: PACK_TEXT.badManifest })
  })
  it('refuses a manifest path not matching ENTRY_RE or outside its section', () => {
    const agents = (file: string) => ({ ...good, agents: [{ name: 'reviewer', file }, good.agents[1]] })
    for (const file of ['skills/x/SKILL.md', 'agents/../x.md', 'agents/reviewer.MD', '/agents/reviewer.md', 'agents/coder.md'])
      expect(parseManifest(text(agents(file)))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text({ ...good, workflows: [{ id: 'wf1', file: 'routines/rt1.json' }] }))).toEqual({
      error: PACK_TEXT.badManifest
    })
    expect(parseManifest(text({ ...good, workflows: [{ id: 'wf1', file: 'workflows/other.json' }] }))).toEqual({
      error: PACK_TEXT.badManifest
    })
  })
  it('refuses duplicates', () => {
    expect(parseManifest(text({ ...good, agents: [good.agents[0], good.agents[0]] }))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text({ ...good, workflows: [good.workflows[0], good.workflows[0]] }))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text({ ...good, skills: [good.skills[0], good.skills[0]] }))).toEqual({ error: PACK_TEXT.badManifest })
  })
  it('refuses a skill whose dir does not match its name, with no SKILL.md, or with unsafe files', () => {
    const skill = (over: object) => ({ ...good, skills: [{ ...good.skills[0], ...over }] })
    expect(parseManifest(text(skill({ dir: 'skills/other' })))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text(skill({ files: ['a.txt'], exec: [] })))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text(skill({ exec: ['nope.sh'] })))).toEqual({ error: PACK_TEXT.badManifest })
    for (const f of ['../x', 'a/../x', '/abs', 'a\\b', 'a//b', './x', 'a/\u0000b', ''])
      expect(parseManifest(text(skill({ files: ['SKILL.md', f], exec: [] })))).toHaveProperty('error')
  })
  it('refuses file names the importer would refuse: C1 controls, bidi marks, separators, and names that differ only by case', () => {
    const skill = (files: string[]) => text({ ...good, skills: [{ ...good.skills[0], files: ['SKILL.md', ...files], exec: [] }] })
    for (const f of ['a\u0085b', 'a\u200eb', 'a\u2028b', 'a\u2029b', 'a\u202eb', 'a\u2066b', 'a\u061cb', 'C:x'])
      expect(parseManifest(skill([f])), JSON.stringify(f)).toEqual({ error: PACK_TEXT.unsafeEntry })
    expect(parseManifest(skill(['Notes.md', 'notes.md']))).toEqual({ error: PACK_TEXT.unsafeEntry })
    expect(parseManifest(skill(['a', 'A/b.md']))).toEqual({ error: PACK_TEXT.unsafeEntry })
    expect(parseManifest(skill(['Notes.md', 'other.md']))).not.toHaveProperty('error')
  })
  it('refuses a skill with more than 200 files or depth over 4', () => {
    const many = ['SKILL.md', ...Array.from({ length: 201 }, (_, i) => `f${i}.txt`)]
    expect(parseManifest(text({ ...good, skills: [{ ...good.skills[0], files: many, exec: [] }] }))).toEqual({ error: PACK_TEXT.tooMany })
    const ok = ['SKILL.md', ...Array.from({ length: 200 }, (_, i) => `f${i}.txt`)]
    expect(parseManifest(text({ ...good, skills: [{ ...good.skills[0], files: ok, exec: [] }] }))).not.toHaveProperty('error')
    expect(parseManifest(text({ ...good, skills: [{ ...good.skills[0], files: ['SKILL.md', 'a/b/c/d/e.txt'], exec: [] }] }))).toEqual({
      error: PACK_TEXT.unsafeEntry
    })
    expect(
      parseManifest(text({ ...good, skills: [{ ...good.skills[0], files: ['SKILL.md', 'a/b/c/d.txt'], exec: [] }] }))
    ).not.toHaveProperty('error')
  })
  it('refuses a folder hint holding a path separator and an over-long label', () => {
    expect(parseManifest(text({ ...good, folders: [{ id: 'f1', hint: '/home/alice/x' }] }))).toEqual({ error: PACK_TEXT.badManifest })
    expect(parseManifest(text({ ...good, chats: [{ id: 'c1', label: 'x'.repeat(201) }] }))).toEqual({ error: PACK_TEXT.badManifest })
  })
  it('refuses a placeholder id that is not placeholder-safe', () => {
    expect(parseManifest(text({ ...good, folders: [{ id: 'f 1', hint: 'x' }] }))).toEqual({ error: PACK_TEXT.badManifest })
  })
})

describe('assemblePack', () => {
  it('assembles a good pack', () => {
    const p = assemblePack(entriesOf())
    if ('error' in p) throw new Error(p.error)
    expect(p.manifest).toEqual(good)
    expect([...p.agents.keys()]).toEqual(['reviewer', 'coder'])
    expect(p.agents.get('reviewer')).toContain('name: reviewer')
    expect([...p.skills.get('pr-review')!.keys()]).toEqual(['SKILL.md', 'scripts/check.sh'])
    expect(p.workflows.get('wf1')).toMatchObject({ packId: 'wf1', name: 'Review' })
    expect(p.routines.get('rt1')).toMatchObject({ packId: 'rt1', name: 'Daily' })
  })
  it('refuses a missing manifest or a bad one', () => {
    const e = entriesOf()
    e.delete('manifest.json')
    expect(assemblePack(e)).toEqual({ error: PACK_TEXT.badManifest })
    e.set('manifest.json', bytes('nope'))
    expect(assemblePack(e)).toEqual({ error: PACK_TEXT.badManifest })
    e.set('manifest.json', new Uint8Array([0xff]))
    expect(assemblePack(e)).toEqual({ error: PACK_TEXT.badManifest })
  })
  it('refuses an agent file over 1 MB, and takes one at exactly 1 MB', () => {
    const e = entriesOf()
    const head = '---\nname: coder\ndescription: d\n---\n'
    e.set('agents/coder.md', bytes(head + 'x'.repeat(PACK_LIMITS.agentBytes - head.length + 1)))
    expect(assemblePack(e)).toEqual({ error: PACK_TEXT.tooBig })
    e.set('agents/coder.md', bytes(head + 'x'.repeat(PACK_LIMITS.agentBytes - head.length)))
    expect(assemblePack(e)).not.toHaveProperty('error')
    expect(PACK_LIMITS.agentBytes).toBe(1_000_000)
  })
  it('refuses a newer version', () => {
    expect(assemblePack(entriesOf({ ...good, version: 2 } as unknown as PackManifest))).toEqual({ error: PACK_TEXT.newerVersion })
  })
  it('refuses an entry the manifest does not list', () => {
    for (const extra of ['agents/extra.md', 'skills/pr-review/other.txt', 'skills/ghost/SKILL.md', 'notes.txt', 'workflows/wf9.json']) {
      const e = entriesOf()
      e.set(extra, bytes('x'))
      expect(assemblePack(e)).toEqual({ error: PACK_TEXT.unlistedFile })
    }
  })
  it('refuses a listed file that is missing', () => {
    for (const gone of ['agents/coder.md', 'skills/pr-review/scripts/check.sh', 'workflows/wf1.json', 'routines/rt1.json']) {
      const e = entriesOf()
      e.delete(gone)
      expect(assemblePack(e)).toEqual({ error: PACK_TEXT.missingFile })
    }
  })
  it('refuses invalid UTF-8 in an agent, a workflow, a routine or SKILL.md', () => {
    for (const f of ['agents/coder.md', 'workflows/wf1.json', 'routines/rt1.json', 'skills/pr-review/SKILL.md']) {
      const e = entriesOf()
      e.set(f, new Uint8Array([0xff, 0xfe, 0x41]))
      expect(assemblePack(e)).toEqual({ error: PACK_TEXT.notText })
    }
  })
  it('keeps binary skill files as bytes, and does not decode them', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe])
    const m = { ...good, skills: [{ ...good.skills[0], files: ['SKILL.md', 'logo.png'], exec: [] }] }
    const e = entriesOf(m)
    e.delete('skills/pr-review/scripts/check.sh')
    e.set('skills/pr-review/logo.png', png)
    const p = assemblePack(e)
    if ('error' in p) throw new Error(p.error)
    const kept = p.skills.get('pr-review')!.get('logo.png')!
    expect(kept).toBeInstanceOf(Uint8Array)
    expect([...kept]).toEqual([...png])
  })
  it('refuses file names the importer would refuse: C1 controls, bidi marks, separators, and names that differ only by case', () => {
    const skill = (files: string[]) => text({ ...good, skills: [{ ...good.skills[0], files: ['SKILL.md', ...files], exec: [] }] })
    for (const f of ['a\u0085b', 'a\u200eb', 'a\u2028b', 'a\u2029b', 'a\u202eb', 'a\u2066b', 'a\u061cb', 'C:x'])
      expect(parseManifest(skill([f])), JSON.stringify(f)).toEqual({ error: PACK_TEXT.unsafeEntry })
    expect(parseManifest(skill(['Notes.md', 'notes.md']))).toEqual({ error: PACK_TEXT.unsafeEntry })
    expect(parseManifest(skill(['a', 'A/b.md']))).toEqual({ error: PACK_TEXT.unsafeEntry })
    expect(parseManifest(skill(['Notes.md', 'other.md']))).not.toHaveProperty('error')
  })
  it('refuses a skill with more than 200 files or depth over 4', () => {
    const many = ['SKILL.md', ...Array.from({ length: 201 }, (_, i) => `f${i}.txt`)]
    const e = entriesOf({ ...good, skills: [{ ...good.skills[0], files: many, exec: [] }] })
    for (const f of many) e.set(`skills/pr-review/${f}`, bytes('x'))
    e.delete('skills/pr-review/scripts/check.sh')
    expect(assemblePack(e)).toHaveProperty('error')
    const deep = entriesOf({ ...good, skills: [{ ...good.skills[0], files: ['SKILL.md', 'a/b/c/d/e.txt'], exec: [] }] })
    deep.delete('skills/pr-review/scripts/check.sh')
    deep.set('skills/pr-review/a/b/c/d/e.txt', bytes('x'))
    expect(assemblePack(deep)).toHaveProperty('error')
  })
  it('refuses a SKILL.md over 1 MB', () => {
    const e = entriesOf()
    e.set('skills/pr-review/SKILL.md', new Uint8Array(1_000_001).fill(0x61))
    expect(assemblePack(e)).toEqual({ error: PACK_TEXT.tooBig })
  })
  it('refuses a workflow or routine that does not parse, or whose pack id differs from the manifest', () => {
    for (const [f, body] of [
      ['workflows/wf1.json', '{"packId":"wf1"}'],
      ['workflows/wf1.json', text({ ...workflow, packId: 'wf2' })],
      ['workflows/wf1.json', 'not json'],
      ['routines/rt1.json', text({ ...routine, packId: 'rt2' })],
      ['routines/rt1.json', text({ ...routine, target: { kind: 'x' } })]
    ] as const) {
      const e = entriesOf()
      e.set(f, bytes(body))
      expect(assemblePack(e)).toEqual({ error: PACK_TEXT.badFile })
    }
  })
  it('accepts a manifest with a BOM-less and a BOM-prefixed agent file', () => {
    const e = entriesOf()
    e.set('agents/coder.md', bytes('﻿---\nname: coder\n---\nHi'))
    const p = assemblePack(e)
    if ('error' in p) throw new Error(p.error)
    expect(p.agents.get('coder')!.startsWith('﻿')).toBe(true)
  })
})

describe('packFileName', () => {
  it('strips path and control characters', () => {
    expect(packFileName('a/b\u0007c')).toBe('abc.zumipack')
    expect(packFileName('dev-team')).toBe('dev-team.zumipack')
    expect(packFileName('..hidden')).toBe('hidden.zumipack')
    expect(packFileName('   ')).toBe('agent-pack.zumipack')
    expect(packFileName('x'.repeat(200))).toBe(`${'x'.repeat(80)}.zumipack`)
  })
})
