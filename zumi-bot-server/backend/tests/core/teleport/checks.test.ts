import { resolve } from 'node:path'
import { it, expect } from 'vitest'
import { programsOf, findRepo, judge } from '../../../src/core/teleport/checks'
import type { TeleportFacts } from '@zumibot/shared/teleport'
const facts: TeleportFacts = {
  agent: 'a',
  engine: 'claude',
  kind: 'repo',
  homeRel: 'project',
  roots: ['a'.repeat(40)],
  commits: [],
  branch: null,
  programs: ['git'],
  vaultItems: ['key'],
  mcpServers: ['m'],
  skills: ['s'],
  modules: true,
  lfs: true,
  submodules: ['x'],
  nested: ['y'],
  items: { count: 1, lastId: 'i' },
  bytes: 100,
  history: false,
  processes: 0
}
it('extracts program names without paths, assignments or builtins', () => {
  expect(
    programsOf([
      {
        type: 'tool',
        name: 'Bash',
        input: { command: 'FOO=x /usr/bin/git status && cd /secret; env X=y npm test\nprintf hi' },
        id: 't',
        result: null,
        isError: false,
        blocked: false,
        ts: 1
      }
    ])
  ).toEqual(['git', 'npm'])
})
it('reads no program out of a quoted text, a heredoc or a shell keyword', () => {
  const command = [
    'git commit -m "a; rm b && c"',
    "cat <<'EOF' > x.txt",
    'secret words | here',
    'EOF',
    'if make; then ls; fi',
    'for f in *; do wc $f; done'
  ].join('\n')
  const item = { type: 'tool', name: 'Bash', input: { command }, id: 't', result: null, isError: false, blocked: false, ts: 1 } as const
  expect(programsOf([item])).toEqual(['git', 'cat', 'make', 'ls', 'wc'])
})
it('tries explicit only when supplied and otherwise checks candidates in order', async () => {
  const seen: string[] = []
  const d = {
    home: '/home/test',
    localFolder: '/local',
    chatFolders: ['/other'],
    repo: async (p: string) => {
      seen.push(p)
      return p === '/other' ? { root: p, commits: facts.roots } : null
    }
  }
  expect(await findRepo(facts, d)).toBe('/other')
  expect(seen).toEqual(['/local', resolve('/home/test', 'project'), '/other'])
  expect(await findRepo(facts, d, '/bad')).toBeNull()
})
it('returns blocks and name-only warnings', async () => {
  const r = await judge(facts, {
    folder: null,
    version: 2,
    freeBytes: 0,
    margin: 0,
    localItems: { count: 2, lastId: 'new' },
    running: true,
    agent: async () => 'missing',
    cli: async () => 'missing',
    program: async () => false,
    vaultItems: async () => [],
    mcpServers: async () => [],
    skills: async () => [],
    modules: async () => false
  })
  expect(r.blocks.map((x) => x.kind)).toEqual(['version', 'noRepo', 'newerThere', 'runningThere', 'disk'])
  expect(r.warnings.map((x) => x.kind)).toEqual([
    'noAgent',
    'noCli',
    'program',
    'vaultItem',
    'mcpServer',
    'skill',
    'modules',
    'lfs',
    'submodule',
    'nestedRepo',
    'history'
  ])
})
