import { describe, expect, it } from 'vitest'
import {
  AUTOPILOT_ERRORS,
  PARALLEL_MAX,
  SPEC_SECTIONS,
  blockedPropagation,
  dependencyOrder,
  mainTaskDescription,
  mainTaskTitle,
  subtaskDescription,
  checkSpec,
  parseAutopilot,
  parsePlan,
  planProblemText,
  readyCards,
  runSettled,
  validatePlan,
  type AutopilotPlan,
  type PlanCard,
  type RunCard
} from '../src/autopilot'

describe('parseAutopilot', () => {
  it('reads the input and every flag', () => {
    const r = parseAutopilot('"add CSV export to Usage view" --cap 15 --parallel 2 --night --no-questions --agent coder')
    expect(r).toEqual({
      ok: true,
      options: { input: 'add CSV export to Usage view', capUsd: 15, parallel: 2, night: true, noQuestions: true, agent: 'coder' }
    })
  })
  it('defaults parallel to 1 and keeps an unquoted input, flags anywhere', () => {
    const r = parseAutopilot('--cap $7.5 add a dark mode toggle')
    expect(r).toEqual({
      ok: true,
      options: { input: 'add a dark mode toggle', capUsd: 7.5, parallel: 1, night: false, noQuestions: false }
    })
  })
  it('takes --flag=value too', () => {
    const r = parseAutopilot('fix it --cap=3 --parallel=3')
    expect(r.ok && r.options).toMatchObject({ input: 'fix it', capUsd: 3, parallel: 3 })
  })
  it('requires a cap and an input', () => {
    expect(parseAutopilot('do things')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.noCap })
    expect(parseAutopilot('--cap 5')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.noInput })
    expect(parseAutopilot('   ')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.noInput })
  })
  it('refuses a bad cap, a bad parallel and an unknown flag', () => {
    expect(parseAutopilot('x --cap 0')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badCap })
    expect(parseAutopilot('x --cap abc')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badCap })
    expect(parseAutopilot('x --cap')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badCap })
    expect(parseAutopilot('x --cap 5 --parallel 0')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badParallel })
    expect(parseAutopilot(`x --cap 5 --parallel ${PARALLEL_MAX + 1}`)).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badParallel })
    expect(parseAutopilot('x --cap 5 --parallel 1.5')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badParallel })
    expect(parseAutopilot('x --cap 5 --fast')).toEqual({ ok: false, error: 'Unknown option --fast' })
    expect(parseAutopilot('x --cap 5 --agent')).toEqual({ ok: false, error: AUTOPILOT_ERRORS.badAgent })
  })
  it('refuses a flag given twice', () => {
    expect(parseAutopilot('x --cap 5 --cap 6')).toEqual({ ok: false, error: 'Give --cap only once' })
  })
})

const goodSpec = `# CSV export

## Goal
Export the Usage view as CSV.

## Users and use
Someone who tracks spend in a spreadsheet.

## Behavior
1. The Usage view has an Export CSV button.
2. The file has one row per day.
3. Amounts use two decimals.

## Out of scope
PDF export.

## Affected areas and files
- frontend/src/components/UsageView.tsx

## Acceptance checks
- \`npx vitest run frontend/tests/usageCsv.test.ts\` covers B2, B3
- \`npm run e2e:usage\` covers B1

## Assumptions
None.

## Open risks
Large ranges may be slow.
`

describe('checkSpec', () => {
  it('reads Behavior items and checks of a complete spec', () => {
    const r = checkSpec(goodSpec)
    expect(r.problems).toEqual([])
    expect(r.behavior).toEqual([
      { id: 'B1', text: 'The Usage view has an Export CSV button.' },
      { id: 'B2', text: 'The file has one row per day.' },
      { id: 'B3', text: 'Amounts use two decimals.' }
    ])
    expect(r.checks).toEqual([
      { command: 'npx vitest run frontend/tests/usageCsv.test.ts', covers: ['B2', 'B3'] },
      { command: 'npm run e2e:usage', covers: ['B1'] }
    ])
  })
  it('matches headings without regard to case, number prefixes or trailing marks', () => {
    const md = goodSpec.replace('## Goal', '## 1. goal').replace('## Open risks', '### Open Risks:')
    expect(checkSpec(md).problems).toEqual([])
  })
  it('names every missing section', () => {
    const md = goodSpec.replace('## Out of scope\nPDF export.\n', '').replace('## Assumptions\nNone.\n', '')
    expect(checkSpec(md).problems).toEqual([
      { kind: 'missingSection', section: 'Out of scope' },
      { kind: 'missingSection', section: 'Assumptions' }
    ])
  })
  it('flags an empty section', () => {
    const md = goodSpec.replace('Export the Usage view as CSV.', '')
    expect(checkSpec(md).problems).toEqual([{ kind: 'emptySection', section: 'Goal' }])
  })
  it('flags a Behavior item no check covers, a check with no command and an unknown item', () => {
    const md = goodSpec.replace('- `npm run e2e:usage` covers B1', '- run the app and look, covers B1\n- `npm test` covers B9')
    expect(checkSpec(md).problems).toEqual([
      { kind: 'checkNoCommand', line: 'run the app and look, covers B1' },
      { kind: 'checkUnknownItem', command: 'npm test', item: 'B9' },
      { kind: 'uncheckedBehavior', item: 'B1' }
    ])
  })
  it('needs at least one Behavior item', () => {
    const md = goodSpec.replace(/1\. The Usage[\s\S]*?decimals\.\n/, 'Everything works.\n')
    expect(checkSpec(md).problems).toContainEqual({ kind: 'noBehavior' })
  })
  it('flags a Behavior number used twice', () => {
    const md = goodSpec.replace('3. Amounts', '2. Amounts')
    expect(checkSpec(md).problems).toContainEqual({ kind: 'duplicateBehavior', item: 'B2' })
  })
  it('lists the sections in order', () => {
    expect(SPEC_SECTIONS).toEqual([
      'Goal',
      'Users and use',
      'Behavior',
      'Out of scope',
      'Affected areas and files',
      'Acceptance checks',
      'Assumptions',
      'Open risks'
    ])
  })
})

const card = (key: string, over: Partial<PlanCard> = {}): PlanCard => ({
  key,
  title: `Card ${key}`,
  goal: `Do ${key}`,
  covers: [],
  check: 'npm test',
  files: [],
  dependsOn: [],
  ...over
})
const plan = (cards: PlanCard[], tools: string[] = ['Edit', 'Bash(npm test:*)']): AutopilotPlan => ({ cards, tools })

describe('parsePlan', () => {
  it('takes a well formed planner answer and trims it', () => {
    const raw = {
      cards: [{ key: ' a ', title: ' A ', goal: 'g', covers: ['B1'], check: ' npm test ', files: ['./src/x.ts'], dependsOn: [] }],
      tools: ['Edit']
    }
    expect(parsePlan(raw)).toEqual({
      ok: true,
      plan: {
        cards: [{ key: 'a', title: 'A', goal: 'g', covers: ['B1'], check: 'npm test', files: ['src/x.ts'], dependsOn: [] }],
        tools: ['Edit']
      }
    })
  })
  it('refuses a wrong shape', () => {
    expect(parsePlan(null).ok).toBe(false)
    expect(parsePlan({ cards: 'x', tools: [] }).ok).toBe(false)
    expect(parsePlan({ cards: [{ key: 'a' }], tools: [] }).ok).toBe(false)
    expect(parsePlan({ cards: [card('a')], tools: [3] }).ok).toBe(false)
  })
})

describe('validatePlan', () => {
  const items = ['B1', 'B2']
  it('accepts a plan that covers everything with linked overlaps', () => {
    const p = plan([
      card('a', { covers: ['B1'], files: ['src/x.ts'] }),
      card('b', { covers: ['B2'], files: ['src/x.ts'], dependsOn: ['a'] })
    ])
    expect(validatePlan(p, items)).toEqual([])
  })
  it('counts a transitive dependency as a link', () => {
    const p = plan([
      card('a', { covers: ['B1'], files: ['src/x.ts'] }),
      card('b', { dependsOn: ['a'] }),
      card('c', { covers: ['B2'], files: ['src/x.ts'], dependsOn: ['b'] })
    ])
    expect(validatePlan(p, items)).toEqual([])
  })
  it('refuses an empty plan and duplicate keys', () => {
    expect(validatePlan(plan([]), items)).toContainEqual({ kind: 'noCards' })
    expect(validatePlan(plan([card('a', { covers: items }), card('a')]), items)).toContainEqual({ kind: 'duplicateKey', card: 'a' })
  })
  it('refuses an unknown and a self dependency', () => {
    const p = plan([card('a', { covers: items, dependsOn: ['zz', 'a'] })])
    expect(validatePlan(p, items)).toEqual([
      { kind: 'unknownDependency', card: 'a', dependsOn: 'zz' },
      { kind: 'cycle', cards: ['a', 'a'] }
    ])
  })
  it('refuses a cycle and names its path', () => {
    const p = plan([card('a', { covers: items, dependsOn: ['c'] }), card('b', { dependsOn: ['a'] }), card('c', { dependsOn: ['b'] })])
    expect(validatePlan(p, items)).toEqual([{ kind: 'cycle', cards: ['a', 'c', 'b', 'a'] }])
  })
  it('refuses an uncovered and an unknown Behavior item', () => {
    const p = plan([card('a', { covers: ['B1', 'B7'] })])
    expect(validatePlan(p, items)).toEqual([
      { kind: 'unknownItem', card: 'a', item: 'B7' },
      { kind: 'uncovered', item: 'B2' }
    ])
  })
  it('refuses two unlinked cards on one file, a folder counting for what is under it', () => {
    const p = plan([card('a', { covers: ['B1'], files: ['src/ui/'] }), card('b', { covers: ['B2'], files: ['src/ui/x.tsx'] })])
    expect(validatePlan(p, items)).toEqual([{ kind: 'fileOverlap', cards: ['a', 'b'], file: 'src/ui/x.tsx' }])
  })
  it('refuses a card without a check command or a goal', () => {
    const p = plan([card('a', { covers: items, check: ' ', goal: '' })])
    expect(validatePlan(p, items)).toEqual([
      { kind: 'emptyField', card: 'a', field: 'goal' },
      { kind: 'emptyField', card: 'a', field: 'check' }
    ])
  })
  it('turns problems into a message the planner can act on', () => {
    const text = planProblemText([
      { kind: 'cycle', cards: ['a', 'b', 'a'] },
      { kind: 'uncovered', item: 'B2' },
      { kind: 'fileOverlap', cards: ['a', 'b'], file: 'x.ts' }
    ])
    expect(text).toContain('a → b → a')
    expect(text).toContain('B2')
    expect(text).toContain('x.ts')
  })
})

const rc = (key: string, status: RunCard['status'], dependsOn: string[] = []): RunCard => ({ key, status, dependsOn })

describe('readyCards', () => {
  it('starts cards whose dependencies are all done, in plan order, up to the free slots', () => {
    const cards = [rc('a', 'done'), rc('b', 'pending', ['a']), rc('c', 'pending'), rc('d', 'pending', ['c'])]
    expect(readyCards(cards, 1)).toEqual(['b'])
    expect(readyCards(cards, 2)).toEqual(['b', 'c'])
  })
  it('counts running cards against the limit', () => {
    const cards = [rc('a', 'running'), rc('b', 'pending'), rc('c', 'pending')]
    expect(readyCards(cards, 1)).toEqual([])
    expect(readyCards(cards, 2)).toEqual(['b'])
  })
  it('never starts a card behind a blocked or running one', () => {
    const cards = [rc('a', 'blocked'), rc('b', 'pending', ['a']), rc('c', 'running'), rc('d', 'pending', ['c'])]
    expect(readyCards(cards, 5)).toEqual([])
  })
})

describe('blockedPropagation', () => {
  it('skips every pending card behind a blocked one, naming the blocked card', () => {
    const cards = [rc('a', 'blocked'), rc('b', 'pending', ['a']), rc('c', 'pending', ['b']), rc('d', 'pending')]
    expect(blockedPropagation(cards)).toEqual([
      { key: 'b', waitingOn: ['a'] },
      { key: 'c', waitingOn: ['a'] }
    ])
  })
  it('names every blocked card a skipped one waits on', () => {
    const cards = [rc('a', 'blocked'), rc('b', 'blocked'), rc('c', 'pending', ['a', 'b'])]
    expect(blockedPropagation(cards)).toEqual([{ key: 'c', waitingOn: ['a', 'b'] }])
  })
  it('leaves cards behind done ones alone', () => {
    expect(blockedPropagation([rc('a', 'done'), rc('b', 'pending', ['a'])])).toEqual([])
  })
})

describe('runSettled', () => {
  it('is settled when nothing runs and nothing can start', () => {
    expect(runSettled([rc('a', 'done'), rc('b', 'blocked'), rc('c', 'skipped', ['b'])])).toBe(true)
    expect(runSettled([rc('a', 'done'), rc('b', 'pending', ['a'])])).toBe(false)
    expect(runSettled([rc('a', 'running')])).toBe(false)
  })
  it('treats a pending card behind a blocked one as settled', () => {
    expect(runSettled([rc('a', 'blocked'), rc('b', 'pending', ['a'])])).toBe(true)
  })
})

describe('parseAutopilot keeps pasted text', () => {
  it('cuts only the flags, so a spec keeps its lines', () => {
    const r = parseAutopilot('## Goal\nx\n\n## Behavior\n1. y --cap 5')
    expect(r.ok && r.options.input).toBe('## Goal\nx\n\n## Behavior\n1. y')
  })
  it('leaves a quoted --flag inside the input alone', () => {
    const r = parseAutopilot('support "--verbose" output --cap 5')
    expect(r.ok && r.options.input).toBe('support "--verbose" output')
  })
})

describe('plan tools', () => {
  it('takes tool names and command prefixes, never a bare Bash', () => {
    const items = ['B1']
    const ok = plan([card('a', { covers: items })], ['Edit', 'Write', 'Bash(npm test:*)', 'mcp__x__y'])
    expect(validatePlan(ok, items)).toEqual([])
    const bad = plan([card('a', { covers: items })], ['Bash', 'rm -rf /', 'Bash(a)(b)'])
    expect(validatePlan(bad, items)).toEqual([
      { kind: 'badTool', tool: 'Bash' },
      { kind: 'badTool', tool: 'rm -rf /' },
      { kind: 'badTool', tool: 'Bash(a)(b)' }
    ])
    expect(planProblemText([{ kind: 'badTool', tool: 'Bash' }])).toMatch(/Never a bare Bash/)
  })
})

describe('the plan on the board', () => {
  it('orders cards after their dependencies, keeping the given order otherwise', () => {
    const order = dependencyOrder([card('ui', { dependsOn: ['api'] }), card('docs'), card('api')])
    expect(order.map((c) => c.key)).toEqual(['docs', 'api', 'ui'])
    expect(dependencyOrder([card('a'), card('b', { dependsOn: ['a'] })]).map((c) => c.key)).toEqual(['a', 'b'])
  })
  it('titles the main task from the spec, else the input', () => {
    expect(mainTaskTitle('intro\n# CSV export\n## Goal', 'x')).toBe('CSV export')
    expect(mainTaskTitle('## Goal', 'add csv\nmore')).toBe('add csv')
  })
  it('writes a subtask’s notes from its card', () => {
    const d = subtaskDescription(
      card('a', { goal: 'Do it.', covers: ['B1'], files: ['src/x.ts'] }),
      [{ id: 'B1', text: 'One' }],
      'docs/s.md'
    )
    expect(d).toBe('Do it.\n\nCovers:\n- B1: One\n\nCheck: `npm test`\n\nFiles:\n- `src/x.ts`\n\nSpec: `docs/s.md`')
    expect(mainTaskDescription('docs/s.md', [{ id: 'B1', text: 'One' }])).toContain('- B1: One')
  })
})

describe('plan files and checks', () => {
  const items = ['B1', 'B2']
  it('treats a folder with no trailing slash, another case or a .. step as the same file', () => {
    const folder = plan([card('a', { covers: ['B1'], files: ['src/core'] }), card('b', { covers: ['B2'], files: ['src/core/x.ts'] })])
    expect(validatePlan(folder, items)).toEqual([{ kind: 'fileOverlap', cards: ['a', 'b'], file: 'src/core/x.ts' }])
    const cased = plan([card('a', { covers: ['B1'], files: ['Src/A.ts'] }), card('b', { covers: ['B2'], files: ['src/a.ts'] })])
    expect(validatePlan(cased, items)).toEqual([{ kind: 'fileOverlap', cards: ['a', 'b'], file: 'Src/A.ts' }])
    const climbed = parsePlan({
      cards: [card('a', { covers: ['B1'], files: ['src/core/../core/x.ts'] }), card('b', { covers: ['B2'], files: ['src/core/x.ts'] })],
      tools: []
    })
    expect(climbed.ok && validatePlan(climbed.plan, items)).toEqual([{ kind: 'fileOverlap', cards: ['a', 'b'], file: 'src/core/x.ts' }])
  })
  it('refuses an absolute path or one outside the repo instead of guessing', () => {
    const p = parsePlan({
      cards: [card('a', { covers: items, files: ['/home/x/repo/src/a.ts', '../other/b.ts', 'src/ok.ts'] })],
      tools: []
    })
    expect(p.ok && p.plan.cards[0].files).toEqual(['/home/x/repo/src/a.ts', '../other/b.ts', 'src/ok.ts'])
    expect(p.ok && validatePlan(p.plan, items)).toEqual([
      { kind: 'badFile', card: 'a', file: '/home/x/repo/src/a.ts', why: 'is an absolute path' },
      { kind: 'badFile', card: 'a', file: '../other/b.ts', why: 'is outside the repo' }
    ])
  })
  it('refuses a check command the check loop would refuse', () => {
    const p = plan([card('a', { covers: items, check: 'npm test\nrm -rf /' })])
    expect(validatePlan(p, items)).toEqual([{ kind: 'badCheck', card: 'a', why: expect.any(String) }])
    expect(planProblemText(validatePlan(p, items))).toMatch(/check command cannot run/)
  })
})
