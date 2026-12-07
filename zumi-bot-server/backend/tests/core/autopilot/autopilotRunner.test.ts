import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AutopilotRun, PlanCard, ReviewFinding } from '@zumibot/shared/autopilot'
import type { ChatMeta } from '@zumibot/shared/types'
import { AutopilotRunner, type RunnerDeps } from '../../../src/core/autopilot/autopilotRunner'

const pc = (key: string, over: Partial<PlanCard> = {}): PlanCard => ({
  key,
  title: `Card ${key}`,
  goal: `Do ${key}.`,
  covers: [],
  check: `npm test -- ${key}`,
  files: [],
  dependsOn: [],
  ...over
})

function world(plan: PlanCard[], o: { parallel?: number; tools?: string[]; spent?: () => number; chatGate?: Promise<void> } = {}) {
  let run: AutopilotRun = {
    id: 'run1',
    chatId: 'start',
    agent: 'dev',
    cwd: '/repo',
    input: 'add CSV export',
    capUsd: 15,
    parallel: o.parallel ?? 1,
    night: false,
    noQuestions: false,
    stage: 'running',
    specPath: '/repo/docs/specs/s.md',
    specGiven: false,
    revisions: 0,
    autoFixes: 0,
    problems: [],
    startedAt: 0,
    updatedAt: 0,
    behavior: [
      { id: 'B1', text: 'one' },
      { id: 'B2', text: 'two' },
      { id: 'B3', text: 'three' }
    ],
    plan: { cards: plan, tools: o.tools ?? ['Bash(npm test:*)'] },
    planCostUsd: 0.5,
    specCostUsd: 0.25,
    cards: plan.map((c, i) => ({ key: c.key, todoId: `t${i}`, status: 'pending' }))
  }
  const metas = new Map<string, ChatMeta>()
  const sent: { chatId: string; text: string; prompt?: string }[] = []
  const reviews: (ReviewFinding[] | null)[] = []
  const dirty = new Map<string, number>()
  const board: [string, string][] = []
  const comments: [string, string][] = []
  const stopped: string[] = []
  const starts: [string, string][] = []
  const merges: string[][] = []
  const prBases: string[] = []
  let conflict = false
  const paused: string[] = []
  const resumed: string[] = []
  let n = 0
  const d: RunnerDeps = {
    get: () => structuredClone(run),
    list: () => [structuredClone(run)],
    save: async (r) => (run = structuredClone(r)),
    createEpic: vi.fn(async () => undefined),
    merge: async (_root, branches) => (
      void merges.push([...branches]),
      conflict ? { ok: false as const, branch: branches[0] } : { ok: true as const, base: 'merged-sha' }
    ),
    newWorktree: async (_repo, slug, at) => (
      void starts.push([slug, at]),
      {
        cwd: `/wt/${slug}`,
        worktree: { root: `/wt/${slug}`, branch: `zumibot/${slug}`, source: '/repo', folder: '/repo', links: [], base: at }
      }
    ),
    createChat: async (c) => {
      if (o.chatGate) await o.chatGate
      const meta = {
        id: `chat-${c.key}`,
        agentName: c.agent,
        cwd: c.cwd,
        worktree: c.worktree,
        title: c.title,
        autopilot: { runId: c.runId, key: c.key }
      } as unknown as ChatMeta
      metas.set(meta.id, meta)
      return meta
    },
    chat: async (id) => metas.get(id) ?? null,
    startTask: async () => undefined,
    setCheck: vi.fn(async () => undefined),
    submit: async (chatId, text, command) => void sent.push({ chatId, text, prompt: command?.prompt }),
    stopChat: (id) => void stopped.push(id),
    dirty: async (root) => dirty.get(root) ?? 0,
    diff: async () => 'diff --git a/x b/x',
    review: async () => ({ findings: reviews.length > 1 ? reviews.shift()! : (reviews[0] ?? []), costUsd: 0.1 }),
    createPr: async (chatId, o) =>
      (void prBases.push(o.base), 0) ||
      ({ number: ++n, url: `https://gh/pr/${n}`, state: 'open', branch: chatId, at: 0, base: o.base } as never),
    cardStatus: async (id, s) => void board.push([id, s]),
    cardComment: async (id, t) => void comments.push([id, t]),
    spend: (ids) => ([...ids][0] === 'chat-a' ? 2 : 1),
    spent: () => (o.spent ? o.spent() : 0),
    pauseChat: async (id) => void paused.push(id),
    resumeChat: async (id) => void resumed.push(id),
    now: () => 100,
    log: () => undefined
  }
  const runner = new AutopilotRunner(d)
  const setGoal = (chatId: string, status: 'working' | 'reached' | 'gaveUp', left?: string) =>
    metas.set(chatId, { ...metas.get(chatId)!, goal: { id: 'g', text: 'x', tries: 15, max: 15, status, at: 0, ...(left ? { left } : {}) } })
  const setCheck = (chatId: string, status: 'passed' | 'gaveUp' | 'running') =>
    metas.set(chatId, { ...metas.get(chatId)!, checkState: { status, round: 0, processId: 'p', at: 1000 } })
  const card = (key: string) => run.cards!.find((c) => c.key === key)!
  const setRun = (patch: Partial<AutopilotRun>) => (run = { ...run, ...patch })
  const setMeta = (id: string, meta: ChatMeta | null) => (meta ? metas.set(id, meta) : metas.delete(id))
  return {
    runner,
    d,
    get run() {
      return run
    },
    sent,
    reviews,
    dirty,
    board,
    comments,
    stopped,
    paused,
    resumed,
    starts,
    merges,
    prBases,
    setConflict: (v: boolean) => (conflict = v),
    setGoal,
    setCheck,
    card,
    setRun,
    setMeta
  }
}

describe('AutopilotRunner', () => {
  it('runs three cards to a report: one PR, one blocked, the one behind it skipped, costs added up', async () => {
    const w = world([pc('a', { covers: ['B1'] }), pc('c', { covers: ['B2'] }), pc('b', { covers: ['B3'], dependsOn: ['c'] })])
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.run.epicBranch).toBe('autopilot/add-csv-export-run1')
    expect(w.card('a')).toMatchObject({ status: 'running', phase: 'working', chatId: 'chat-a', root: '/wt/a' })
    expect(w.card('c').status).toBe('pending') // parallel 1
    expect(w.sent[0]).toMatchObject({
      chatId: 'chat-a',
      text: '/reach-goal The card "Card a" is done, all its work is committed on this branch, and `npm test -- a` passes.'
    })
    expect(w.sent[0].prompt).toContain('Card: Card a')
    expect(w.d.setCheck).toHaveBeenCalledWith('chat-a', 'npm test -- a', 3)

    // a: the goal is reached and the check passes, the review finds nothing: a PR against the epic branch.
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ status: 'done', pr: { number: 1, url: 'https://gh/pr/1' }, reviewRounds: 1 })
    expect(w.board).toContainEqual(['t0', 'review'])
    expect(w.card('c')).toMatchObject({ status: 'running', chatId: 'chat-c' })

    // c: the goal gives up: blocked, and b behind it is skipped; nothing else can move, so the run reports.
    w.setGoal('chat-c', 'gaveUp', 'the parser')
    await w.runner.turnEnded({ chatId: 'chat-c', outcome: 'ok' })
    await w.runner.idle('run1')
    expect(w.card('c')).toMatchObject({
      status: 'blocked',
      reason: 'The goal was not reached after 15 tries.',
      question: 'Still left: the parser'
    })
    expect(w.card('b')).toMatchObject({ status: 'skipped', waitingOn: ['c'] })
    expect(w.stopped).toContain('chat-c')
    expect(w.board).toContainEqual(['t1', 'blocked'])
    expect(w.run.stage).toBe('reported')
    expect(w.run.report).toEqual({
      prs: [{ key: 'a', title: 'Card a', url: 'https://gh/pr/1' }],
      blocked: [
        {
          key: 'c',
          title: 'Card c',
          reason: 'The goal was not reached after 15 tries.',
          question: 'Still left: the parser',
          chatId: 'chat-c'
        }
      ],
      skipped: [{ key: 'b', title: 'Card b', waitingOn: ['c'] }],
      undelivered: ['B2', 'B3'],
      costs: {
        spec: 0.25,
        plan: 0.5,
        cards: [
          { key: 'a', usd: 2 },
          { key: 'c', usd: 1 }
        ],
        total: 3.75
      },
      chats: [
        { key: 'a', chatId: 'chat-a' },
        { key: 'c', chatId: 'chat-c' }
      ]
    })
  })

  it('waits for the goal before review, and sends review findings back until clean', async () => {
    const w = world([pc('a', { covers: ['B1'] })])
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.setGoal('chat-a', 'working')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a').phase).toBe('working')
    w.reviews.push([{ file: 'x.ts', line: 1, problem: 'Bug', fix: 'Fix it' }], [])
    w.setGoal('chat-a', 'reached')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ phase: 'fixing', reviewRounds: 1 })
    expect(w.sent.at(-1)?.text).toContain('1. x.ts:1: Bug')
    await w.runner.turnEnded({ chatId: 'chat-a', outcome: 'ok' })
    await w.runner.idle('run1')
    expect(w.card('a').phase).toBe('fixing') // the check after the fix moves it on
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ status: 'done', reviewRounds: 2 })
  })

  it('blocks a card whose review still finds problems after the last round', async () => {
    const w = world([pc('a')])
    w.reviews.push([{ file: 'x.ts', line: null, problem: 'Bug', fix: 'Fix' }])
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    for (let i = 0; i < 3; i++) {
      await w.runner.checkSettled('chat-a')
      await w.runner.idle('run1')
    }
    expect(w.card('a')).toMatchObject({ status: 'blocked', reason: 'The review still found problems after 3 rounds.' })
    expect(w.card('a').question).toContain('Bug')
  })

  it('nudges once to commit, then blocks a card that still leaves changes', async () => {
    const w = world([pc('a')])
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.dirty.set('/wt/a', 2)
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ phase: 'finishing', nudged: true })
    expect(w.sent.at(-1)?.text).toMatch(/^Commit every change/)
    await w.runner.turnEnded({ chatId: 'chat-a', outcome: 'ok' })
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ status: 'blocked', reason: 'The agent left uncommitted changes.' })
  })

  it('blocks on a check that gives up, on the agent’s questions, and on a stopped turn', async () => {
    const w = world([pc('a'), pc('b'), pc('c')], { parallel: 3 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.setCheck('chat-a', 'gaveUp')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    await w.runner.turnEnded({ chatId: 'chat-b', outcome: 'ok', cardQuestions: true })
    await w.runner.idle('run1')
    await w.runner.turnEnded({ chatId: 'chat-c', outcome: 'stopped' })
    await w.runner.idle('run1')
    expect([w.card('a').reason, w.card('b').reason, w.card('c').reason]).toEqual([
      '`npm test -- a` still fails after 3 rounds.',
      "The card's agent needs an answer.",
      "The agent's turn was stopped."
    ])
    expect(w.run.stage).toBe('reported')
  })

  it('allows the run’s tools and blocks the card on anything else, with the request as its question', async () => {
    const w = world([pc('a')], { tools: ['Bash(npm test:*)'] })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.runner.toolGate('chat-a', 'Edit', { file_path: '/wt/a/src/x.ts' })).toEqual({ allow: true })
    expect(w.runner.toolGate('chat-a', 'Bash', { command: 'npm test' })).toEqual({ allow: true })
    expect(w.runner.toolGate('other', 'Bash', { command: 'rm -rf /' })).toBeNull()
    const r = w.runner.toolGate('chat-a', 'Bash', { command: 'curl https://x' })
    expect(r).toMatchObject({ allow: false, deny: expect.stringContaining('curl https://x') })
    await vi.waitFor(() => expect(w.card('a').status).toBe('blocked'))
    expect(w.card('a').question).toBe('Allow Bash: curl https://x?')
    expect(w.stopped).toContain('chat-a')
  })

  it('blocks every card when the epic branch cannot be made', async () => {
    const w = world([pc('a'), pc('b')])
    vi.mocked(w.d.createEpic).mockRejectedValueOnce(new Error('no origin'))
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.run.cards!.map((c) => c.status)).toEqual(['blocked', 'blocked'])
    expect(w.card('a').reason).toBe('The epic branch could not be made: no origin')
    expect(w.run.stage).toBe('reported')
  })
})

describe('AutopilotRunner cap, pause and restart', () => {
  it('starts nothing past the cap and reports it', async () => {
    const w = world([pc('a'), pc('b')], { spent: () => 15 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.run.cards!.map((c) => c.status)).toEqual(['blocked', 'blocked'])
    expect(w.card('a').reason).toBe('The run reached its spend cap ($15.00 of $15.00).')
    expect(w.sent).toEqual([])
    expect(w.run.stage).toBe('reported')
    expect(w.run.report?.capHit).toEqual({ spentUsd: 15, limitUsd: 15 })
  })
  it('stops running cards when the caps say the cap was hit', async () => {
    const w = world([pc('a'), pc('b')])
    await w.runner.start('run1')
    await w.runner.idle('run1')
    await w.runner.capHit('run1', 15.2)
    expect(w.run.cards!.map((c) => c.status)).toEqual(['blocked', 'blocked'])
    expect(w.stopped).toContain('chat-a')
    expect(w.run.stage).toBe('reported')
  })
  it('holds messages and starts while paused, and sends them at Resume', async () => {
    const w = world([pc('a'), pc('b')], { parallel: 1 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.setRun({ pausedAt: 50 })
    await w.runner.pause('run1')
    expect(w.paused).toEqual(['chat-a'])
    w.reviews.push([{ file: 'x', line: null, problem: 'Bug', fix: 'Fix' }])
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a').phase).toBe('working') // nothing moves while paused
    w.setRun({ pausedAt: undefined })
    await w.runner.resume('run1')
    await w.runner.idle('run1')
    expect(w.resumed).toEqual(['chat-a'])
    expect(w.card('a')).toMatchObject({ phase: 'fixing' })
    expect(w.sent.at(-1)?.text).toContain('Bug')
  })
  it('keeps a message sent while paused on the card until Resume', async () => {
    const w = world([pc('a')])
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.reviews.push([{ file: 'x', line: null, problem: 'Bug', fix: 'Fix' }])
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a') // review sends the findings
    w.sent.length = 0
    w.setRun({ pausedAt: 5 })
    await w.runner.recover('run1') // the restart's nudge, while paused
    expect(w.sent).toEqual([])
    expect(w.card('a').pendingSend?.text).toMatch(/server restarted/) // fixing: the plain note
    w.setRun({ pausedAt: undefined })
    await w.runner.resume('run1')
    await w.runner.idle('run1')
    expect(w.sent.map((x) => x.text)).toEqual([expect.stringMatching(/server restarted/)])
    expect(w.card('a').pendingSend).toBeUndefined()
  })
  it('picks every running card up after a restart: none stays running with nothing behind it', async () => {
    const w = world([pc('a'), pc('b'), pc('c')], { parallel: 3 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    w.sent.length = 0
    w.setMeta('chat-b', null) // its chat is gone
    await w.runner.recover('run1')
    await w.runner.idle('run1')
    // A new goal for each working card, its prompt opening with the restart note.
    expect(w.sent.map((x) => [x.chatId, x.text.slice(0, 11), x.prompt?.slice(0, 20)])).toEqual([
      ['chat-a', '/reach-goal', 'The server restarted'],
      ['chat-c', '/reach-goal', 'The server restarted']
    ])
    expect(w.card('b')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/chat gone/) })
  })
})

describe('AutopilotRunner parallel cards and dependent branches', () => {
  const pass = async (w: ReturnType<typeof world>, key: string) => {
    w.setGoal(`chat-${key}`, 'reached')
    w.setCheck(`chat-${key}`, 'passed')
    await w.runner.checkSettled(`chat-${key}`)
    await w.runner.idle('run1')
  }
  it('runs independent cards at once, up to --parallel', async () => {
    const w = world([pc('a'), pc('b'), pc('c')], { parallel: 2 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.run.cards!.map((c) => c.status)).toEqual(['running', 'running', 'pending'])
    await pass(w, 'a')
    expect(w.card('c').status).toBe('running') // a's slot went to c
  })
  it('stacks a card on the one it depends on: its branch starts there and its PR targets it', async () => {
    const w = world([pc('a'), pc('b', { dependsOn: ['a'] })], { parallel: 2 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.starts).toEqual([['a', 'autopilot/add-csv-export-run1']])
    await pass(w, 'a')
    expect(w.starts[1]).toEqual(['b', 'zumibot/a'])
    expect(w.card('b')).toMatchObject({ status: 'running', prBase: 'zumibot/a' })
    await pass(w, 'b')
    expect(w.prBases).toEqual(['autopilot/add-csv-export-run1', 'zumibot/a'])
    expect(w.merges).toEqual([])
  })
  it('merges the other dependencies in, so a card starts from all their work', async () => {
    const w = world([pc('a'), pc('b'), pc('c', { dependsOn: ['a', 'b'] })], { parallel: 2 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    await pass(w, 'a')
    expect(w.card('c').status).toBe('pending') // b is not done yet
    await pass(w, 'b')
    expect(w.starts.at(-1)).toEqual(['c', 'zumibot/a'])
    expect(w.merges).toEqual([['zumibot/b']])
    expect(w.card('c')).toMatchObject({ status: 'running', prBase: 'zumibot/a' })
  })
  it('blocks a card whose dependencies do not merge', async () => {
    const w = world([pc('a'), pc('b'), pc('c', { dependsOn: ['a', 'b'] })], { parallel: 2 })
    w.setConflict(true)
    await w.runner.start('run1')
    await w.runner.idle('run1')
    await pass(w, 'a')
    await pass(w, 'b')
    expect(w.card('c')).toMatchObject({
      status: 'blocked',
      reason: 'The branches of the cards it depends on conflict: zumibot/b does not merge into zumibot/a.'
    })
    expect(w.run.stage).toBe('reported')
  })
})

describe('AutopilotRunner review fixes', () => {
  it('blocks every card of a run approved after its cap was hit, instead of looping', async () => {
    const w = world([pc('a'), pc('b')])
    w.setRun({ capHitAt: 5, capSpentUsd: 15.4 })
    await w.runner.start('run1')
    await w.runner.idle('run1')
    expect(w.run.cards!.map((c) => c.status)).toEqual(['blocked', 'blocked'])
    expect(w.card('a').reason).toBe('The run reached its spend cap ($15.40 of $15.00).')
    expect(w.sent).toEqual([])
    expect(w.run.stage).toBe('reported')
  })
  it('a Cancel while a card starts leaves no agent running: no message, the card untouched', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const w = world([pc('a')], { chatGate: gate })
    const started = w.runner.start('run1')
    await vi.waitFor(() => expect(release).toBeDefined())
    await new Promise((r) => setTimeout(r, 5))
    w.setRun({ stage: 'cancelled', cards: w.run.cards!.map((c) => ({ ...c, status: 'cancelled' as const })) })
    release()
    await started
    expect(w.sent).toEqual([])
    expect(w.card('a').status).toBe('cancelled')
  })
  // Symlinks need privileges on Windows (backend/tests/CLAUDE.md).
  it.skipIf(process.platform === 'win32')('refuses a write that a symlink in the worktree takes outside it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gate-'))
    try {
      const root = join(dir, 'wt')
      const outside = join(dir, 'checkout')
      await mkdir(root)
      await mkdir(outside)
      await symlink(outside, join(root, 'node_modules'))
      const w = world([pc('a')])
      await w.runner.start('run1')
      await w.runner.idle('run1')
      w.setRun({ cards: w.run.cards!.map((c) => ({ ...c, root })) })
      expect(w.runner.toolGate('chat-a', 'Write', { file_path: 'src/x.ts' })).toEqual({ allow: true })
      expect(w.runner.toolGate('chat-a', 'Write', { file_path: 'node_modules/pkg/index.js' })).toMatchObject({
        allow: false,
        deny: expect.stringMatching(/through a link/)
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('AutopilotRunner review and check robustness', () => {
  it('blocks a card whose review step throws instead of leaving it reviewing', async () => {
    const w = world([pc('a')])
    w.d.diff = async () => {
      throw new Error('git timed out')
    }
    await w.runner.start('run1')
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ status: 'blocked', reason: 'The review could not run: git timed out' })
  })
  it('blocks a card whose PR step throws', async () => {
    const w = world([pc('a')])
    w.d.dirty = async () => {
      throw new Error('index locked')
    }
    await w.runner.start('run1')
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ status: 'blocked', reason: 'The pull request step failed: index locked' })
  })
  it('leaves a card running when its check was stopped: the next turn checks again', async () => {
    const w = world([pc('a')])
    await w.runner.start('run1')
    w.setCheck('chat-a', 'stopped' as never)
    await w.runner.checkSettled('chat-a')
    await w.runner.idle('run1')
    expect(w.card('a')).toMatchObject({ status: 'running', phase: 'working' })
  })
  it('lets other cards move while one waits on its reviewer, and drops an answer that comes after Cancel', async () => {
    const w = world([pc('a'), pc('b')], { parallel: 2 })
    let answer!: (v: { findings: ReviewFinding[] | null; costUsd: number }) => void
    let signal!: AbortSignal
    w.d.review = (o) => {
      signal = o.signal
      return new Promise((r) => (answer = r))
    }
    await w.runner.start('run1')
    w.setGoal('chat-a', 'reached')
    w.setCheck('chat-a', 'passed')
    await w.runner.checkSettled('chat-a') // a waits on its reviewer
    expect(w.card('a').phase).toBe('reviewing')
    await w.runner.turnEnded({ chatId: 'chat-b', outcome: 'stopped' }) // b is not held up behind it
    expect(w.card('b').status).toBe('blocked')
    w.runner.abortReviews('run1')
    expect(signal.aborted).toBe(true)
    answer({ findings: [], costUsd: 0.1 })
    await w.runner.idle('run1')
    expect(w.card('a').phase).toBe('reviewing') // the aborted answer changed nothing
  })
})
