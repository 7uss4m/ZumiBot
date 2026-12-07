import { describe, expect, it } from 'vitest'
import {
  cardBase,
  cardBrief,
  cardGoalText,
  cardToolRequest,
  epicBranchName,
  prBody,
  reviewFixText,
  runReport,
  type AutopilotRun,
  type PlanCard
} from '../src/autopilot'

const card: PlanCard = {
  key: 'api',
  title: 'CSV API',
  goal: 'Serve CSV.',
  covers: ['B1'],
  check: 'npm test',
  files: ['src/a.ts'],
  dependsOn: []
}
const behavior = [
  { id: 'B1', text: 'Export button.' },
  { id: 'B2', text: 'Rows per day.' }
]
const gate = (tool: string, input: unknown, tools: string[] = ['Bash(npm test:*)', 'Bash(git commit:*)', 'Bash(git add:*)']) =>
  cardToolRequest(tool, input, { tools, root: '/wt/repo-x' })

describe('cardToolRequest', () => {
  it('allows reads and edits inside the worktree, and relative paths', () => {
    expect(gate('Edit', { file_path: '/wt/repo-x/src/a.ts' })).toBeNull()
    expect(gate('Read', { file_path: 'src/a.ts' })).toBeNull()
    expect(gate('Grep', { pattern: 'x' })).toBeNull()
    expect(gate('TodoWrite', {})).toBeNull()
  })
  it('refuses a file outside the worktree, or one reached through ..', () => {
    expect(gate('Write', { file_path: '/etc/passwd' })).toBe('Write outside its worktree: /etc/passwd')
    expect(gate('Edit', { file_path: '/wt/repo-x/../other/a.ts' })).toMatch(/outside its worktree/)
    expect(gate('Read', { file_path: '/wt/repo-xy/a.ts' })).toMatch(/outside its worktree/)
  })
  it('allows a command only when every part is covered or read-only', () => {
    expect(gate('Bash', { command: 'npm test -- x' })).toBeNull()
    expect(gate('Bash', { command: 'git add -A && git commit -m "a; b"' })).toBeNull()
    expect(gate('Bash', { command: 'ls src' })).toBeNull()
    expect(gate('Bash', { command: 'npm test && git push' })).toBe('Bash: npm test && git push')
    expect(gate('Bash', { command: '' })).toBe('Bash with no command')
  })
  it('allows a listed tool by name and refuses any other', () => {
    expect(gate('WebFetch', { url: 'https://x' }, ['WebFetch'])).toBeNull()
    expect(gate('WebFetch', { url: 'https://x' })).toBe('WebFetch {"url":"https://x"}')
  })
})

describe('card texts', () => {
  it('sets a goal naming the card and its check', () => {
    expect(cardGoalText(card)).toBe('The card "CSV API" is done, all its work is committed on this branch, and `npm test` passes.')
  })
  it('briefs the agent with its card, the tools and the git rules', () => {
    const b = cardBrief(card, { behavior, specPath: 'docs/s.md', tools: ['Bash(npm test:*)'] })
    expect(b).toContain('Card: CSV API')
    expect(b).toContain('- B1: Export button.')
    expect(b).toContain('Never push, merge')
    expect(b).toContain('Allowed beyond reading and editing files here: Bash(npm test:*)')
    expect(b).toContain('ask_user')
  })
  it('lists review findings for the worker', () => {
    const t = reviewFixText([{ file: 'src/a.ts', line: 3, problem: 'Off by one.', fix: 'Use <=.' }], 1, 3)
    expect(t).toContain('1 problem (review 1 of 3)')
    expect(t).toContain('1. src/a.ts:3: Off by one.\n   Fix: Use <=.')
  })
  it('writes a PR body that links the spec and names the items', () => {
    const b = prBody(card, { behavior, specPath: 'docs/s.md', epicBranch: 'autopilot/csv-abc123', reviewRounds: 1 })
    expect(b).toContain('Spec: `docs/s.md` on `autopilot/csv-abc123`')
    expect(b).toContain('- B1: Export button.')
    expect(b).toContain('1 pass, no findings left')
  })
  it('names the epic branch from the slug and run id', () => {
    expect(epicBranchName('csv-export', '9F3a-77b1-xyz')).toBe('autopilot/csv-export-9f3a77')
  })
})

describe('runReport', () => {
  it('lists PRs, blocked and skipped cards, undelivered items, and adds up the costs (reviews are in the card chat\u2019s spend)', () => {
    const run = {
      behavior,
      planCostUsd: 0.4,
      plan: {
        cards: [
          card,
          { ...card, key: 'ui', title: 'UI', covers: ['B2'], dependsOn: ['db'] },
          { ...card, key: 'db', title: 'DB', covers: [] }
        ],
        tools: []
      },
      cards: [
        { key: 'api', todoId: 't1', status: 'done', chatId: 'c1', pr: { number: 1, url: 'https://pr/1' }, reviewCostUsd: 0.1 },
        { key: 'db', todoId: 't3', status: 'blocked', chatId: 'c3', reason: 'Check failed', question: 'Allow Bash: rm?' },
        { key: 'ui', todoId: 't2', status: 'skipped', waitingOn: ['db'] }
      ]
    } as unknown as AutopilotRun
    const r = runReport(run, { specCost: 0.25, cardCost: (id) => (id === 'c1' ? 1.2 : 0.3) })
    expect(r.prs).toEqual([{ key: 'api', title: 'CSV API', url: 'https://pr/1' }])
    expect(r.blocked).toEqual([{ key: 'db', title: 'DB', reason: 'Check failed', question: 'Allow Bash: rm?', chatId: 'c3' }])
    expect(r.skipped).toEqual([{ key: 'ui', title: 'UI', waitingOn: ['db'] }])
    expect(r.undelivered).toEqual(['B2'])
    expect(r.costs).toEqual({
      spec: 0.25,
      plan: 0.4,
      cards: [
        { key: 'api', usd: 1.2 },
        { key: 'db', usd: 0.3 }
      ],
      total: 2.15
    })
    expect(r.chats).toEqual([
      { key: 'api', chatId: 'c1' },
      { key: 'db', chatId: 'c3' }
    ])
  })
})

describe('cardBase', () => {
  const states = [{ key: 'a', branch: 'zumibot/a-1' }, { key: 'b', branch: 'zumibot/b-2' }, { key: 'c' }]
  it('starts a card with no dependency from the epic branch', () => {
    expect(cardBase({ dependsOn: [] }, states, 'autopilot/x')).toEqual({ start: 'autopilot/x', merge: [], prBase: 'autopilot/x' })
  })
  it('stacks a card on the one it depends on', () => {
    expect(cardBase({ dependsOn: ['a'] }, states, 'autopilot/x')).toEqual({ start: 'zumibot/a-1', merge: [], prBase: 'zumibot/a-1' })
  })
  it('merges the other dependencies into the first one\u2019s branch', () => {
    expect(cardBase({ dependsOn: ['b', 'a'] }, states, 'autopilot/x')).toEqual({
      start: 'zumibot/b-2',
      merge: ['zumibot/a-1'],
      prBase: 'zumibot/b-2'
    })
  })
  it('has no base while a dependency has no branch', () => {
    expect(cardBase({ dependsOn: ['a', 'c'] }, states, 'autopilot/x')).toBeNull()
  })
})

describe('shiftLineText', () => {
  it('reads the report once there is one, else how far the run is', async () => {
    const { shiftLineText } = await import('../src/autopilot')
    const base = {
      stage: 'running',
      cards: [
        { key: 'a', todoId: 't', status: 'done' },
        { key: 'b', todoId: 't2', status: 'running' }
      ]
    } as unknown as AutopilotRun
    expect(shiftLineText(base)).toBe('Running: 1 of 2 cards done.')
    const report = {
      prs: [{ key: 'a', title: 'A', url: 'u' }],
      blocked: [],
      skipped: [],
      undelivered: [],
      costs: { spec: 0, plan: 0, cards: [], total: 0 },
      chats: [],
      capHit: { spentUsd: 5, limitUsd: 5 }
    }
    expect(shiftLineText({ ...base, stage: 'reported', report })).toBe('1 PR opened, 0 blocked, 0 skipped, stopped at its spend cap.')
  })
})

describe('cardToolRequest holds the worktree', () => {
  it('resolves relative paths and refuses ~, a climb out, and absolute Glob patterns outside', () => {
    expect(gate('Read', { file_path: 'src/../a.ts' })).toBeNull()
    expect(gate('Write', { file_path: '~/.bashrc' })).toMatch(/outside its worktree/)
    expect(gate('Edit', { file_path: '../../x' })).toMatch(/outside its worktree/)
    expect(gate('Grep', { pattern: 'x', path: '..' })).toMatch(/outside its worktree/)
    expect(gate('Glob', { pattern: '/home/u/.ssh/*' })).toMatch(/outside its worktree/)
    expect(gate('Glob', { pattern: '../**/*.env' })).toMatch(/outside its worktree/)
    expect(gate('Glob', { pattern: 'src/**/*.ts' })).toBeNull()
  })
  it('refuses a path a symlink takes out of the worktree', () => {
    const real = (p: string) => p.replace('/wt/repo-x/node_modules', '/home/u/repo/node_modules')
    expect(cardToolRequest('Write', { file_path: 'node_modules/x/index.js' }, { tools: [], root: '/wt/repo-x', real })).toMatch(
      /through a link/
    )
  })
  it('never lets the agent write the CLI settings, MCP servers or git state, even when the plan lists Write', () => {
    for (const f of ['.claude/settings.local.json', '.mcp.json', '.git/config', '.git/hooks/pre-commit'])
      expect(gate('Write', { file_path: f }, ['Write'])).toMatch(/protected file/)
    expect(gate('Read', { file_path: '.claude/settings.json' })).toBeNull()
    expect(gate('Write', { file_path: '/etc/passwd' }, ['Write'])).toMatch(/outside its worktree/)
  })
  it('keeps cd inside the worktree', () => {
    expect(gate('Bash', { command: 'cd src && npm test' })).toBeNull()
    expect(gate('Bash', { command: 'cd /home/u/repo && git commit -am x' })).toMatch(/^Bash:/)
    expect(gate('Bash', { command: 'cd .. && ls' })).toMatch(/^Bash:/)
    expect(gate('Bash', { command: 'cd ~ && ls' })).toMatch(/^Bash:/)
  })
  it('refuses push, merge, branch moves and gh whatever the plan allows', () => {
    const wide = ['Bash(git push:*)', 'Bash(git merge:*)', 'Bash(gh pr:*)', 'Bash(npm test:*)']
    for (const cmd of [
      'git push origin HEAD:main',
      'git merge main',
      'git checkout main',
      'git reset --hard HEAD~1',
      'gh pr merge 3',
      'git -c core.pager=x log',
      'npm test --force'
    ])
      expect(gate('Bash', { command: cmd }, wide)).toMatch(/^Bash:/)
  })
})

describe('plan tool rules', () => {
  it('refuses prefixes the repo refuses elsewhere, and any that push, merge or move branches', async () => {
    const { isToolRule } = await import('../src/autopilot')
    for (const ok of ['Edit', 'WebFetch', 'Bash(npm test:*)', 'Bash(git commit:*)', 'Bash(test:*)']) expect(isToolRule(ok)).toBe(true)
    // npx runs any package: the repo refuses it as a prefix, like a shell or an interpreter.
    for (const bad of [
      'Bash',
      'Bash(git:*)',
      'Bash(bash:*)',
      'Bash(node:*)',
      'Bash(npx vitest:*)',
      'Bash(git push:*)',
      'Bash(gh pr:*)',
      'Bash(rm -rf /)'
    ])
      expect(isToolRule(bad)).toBe(false)
  })
})
