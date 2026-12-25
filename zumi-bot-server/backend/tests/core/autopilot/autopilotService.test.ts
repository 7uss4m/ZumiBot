import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOPILOT_REFUSALS, NO_QUESTIONS_TEXT, SPEC_FIX_MAX, SPEC_SECTIONS } from '@zumibot/shared/autopilot'
import type { ChatMeta } from '@zumibot/shared/types'
import { AutopilotService } from '../../../src/core/autopilot/autopilotService'
import { AUTOPILOT_FILE, AutopilotStore } from '../../../src/core/autopilot/autopilotStore'

const goodSpec = (extra = ''): string =>
  [
    '# CSV export',
    ...SPEC_SECTIONS.map((s) =>
      s === 'Behavior'
        ? `## Behavior\n1. Export button.\n2. One row per day.${extra}`
        : s === 'Acceptance checks'
          ? '## Acceptance checks\n- `npm test` covers B1, B2'
          : `## ${s}\nSome text.`
    )
  ].join('\n\n')

let dir: string
let repo: string
let data: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'autopilot-'))
  repo = join(dir, 'repo')
  data = join(dir, 'data')
  await mkdir(join(repo, 'docs/superpowers/specs'), { recursive: true })
  await mkdir(data)
})
// Retried: a planner started by a test may still be writing the run file as its folder goes.
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

async function setup(over: Partial<ChatMeta> = {}) {
  const meta: ChatMeta = {
    id: 'c1',
    agentName: 'dev',
    sessionId: null,
    cwd: repo,
    title: 't',
    createdAt: 0,
    updatedAt: 0,
    inFlight: false,
    ...over
  }
  const store = new AutopilotStore(join(data, AUTOPILOT_FILE))
  await store.load()
  const submit = vi.fn(async () => undefined)
  const stop = vi.fn(async () => undefined)
  const changed = vi.fn()
  // Planner answers, in order; once used up, the last one repeats.
  const answers: unknown[] = []
  const plan = vi.fn(async (_o: { input: { retry?: { problems?: string; feedback?: string } }; signal: AbortSignal }) => ({
    raw: answers.length > 1 ? answers.shift() : (answers[0] ?? null),
    costUsd: 0.5
  }))
  const addCards = vi.fn(async (_c: string, _m: unknown, subs: unknown[]) => ({ mainId: 'm1', ids: subs.map((_, i) => `s${i + 1}`) }))
  let n = 0
  const pauseChat = vi.fn(async () => undefined)
  const resumeChat = vi.fn(async () => undefined)
  const svc = new AutopilotService({
    store,
    chat: async (id) => (id === meta.id ? meta : null),
    local: async (name) => name === 'loc',
    submit,
    stop,
    changed,
    now: () => 1000,
    newId: () => `r${++n}`,
    today: () => '2026-12-06',
    log: () => undefined,
    plan,
    addCards,
    run: {
      createEpic: async () => undefined,
      merge: async () => ({ ok: true as const, base: 'sha' }),
      newWorktree: async (_r, slug, at) => ({
        cwd: `/wt/${slug}`,
        worktree: { root: `/wt/${slug}`, branch: slug, source: repo, folder: repo, links: [], base: at }
      }),
      createChat: async (o) => ({ id: `chat-${o.key}`, agentName: o.agent, cwd: o.cwd, worktree: o.worktree }) as unknown as ChatMeta,
      chat: async () => null,
      startTask: async () => undefined,
      setCheck: async () => undefined,
      submit: async () => undefined,
      stopChat: () => undefined,
      dirty: async () => 0,
      diff: async () => '',
      review: async () => ({ findings: [], costUsd: 0 }),
      createPr: async () => ({}) as never,
      cardStatus: async () => undefined,
      cardComment: async () => undefined,
      spend: () => 0.3,
      spent: () => 0,
      pauseChat: pauseChat,
      resumeChat: resumeChat
    }
  })
  return { svc, store, meta, submit, stop, changed, answers, plan, addCards, pauseChat, resumeChat }
}

const specFile = () => join(repo, 'docs/superpowers/specs/2026-12-06-add-csv-export-design.md')

describe('AutopilotService.start', () => {
  it('sends the spec writer prompt into the chat as a built-in command', async () => {
    const { svc, submit, changed } = await setup()
    const run = await svc.start('c1', '/autopilot "add CSV export" --cap 15 --parallel 2')
    expect(run).toMatchObject({ stage: 'writing', capUsd: 15, parallel: 2, specGiven: false, specPath: specFile(), agent: 'dev' })
    expect(submit).toHaveBeenCalledOnce()
    const [chatId, text, command] = submit.mock.calls[0] as unknown as [string, string, { name: string; builtin: boolean; prompt: string }]
    expect(chatId).toBe('c1')
    expect(text).toBe('/autopilot "add CSV export" --cap 15 --parallel 2')
    expect(command).toMatchObject({ agent: 'dev', name: 'autopilot', builtin: true })
    expect(command.prompt).toContain('docs/superpowers/specs/2026-12-06-add-csv-export-design.md')
    expect(changed).toHaveBeenCalled()
  })
  it('uses docs/specs when the repo has no superpowers folder', async () => {
    await rm(join(repo, 'docs'), { recursive: true })
    const { svc } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    expect(run.specPath).toBe(join(repo, 'docs/specs/2026-12-06-add-csv-export-design.md'))
  })
  it('takes a spec file path and skips the writer', async () => {
    await writeFile(join(repo, 'mine.md'), goodSpec())
    const { svc, submit } = await setup()
    const run = await svc.start('c1', '/autopilot mine.md --cap 5')
    expect(run).toMatchObject({ stage: 'specReview', specGiven: true, specPath: join(repo, 'mine.md'), problems: [] })
    expect(submit).not.toHaveBeenCalled()
  })
  it('refuses a spec file outside the chat folder', async () => {
    await writeFile(join(dir, 'outside.md'), goodSpec())
    const { svc } = await setup()
    await expect(svc.start('c1', `/autopilot ${join(dir, 'outside.md')} --cap 5`)).rejects.toThrow(AUTOPILOT_REFUSALS.outsideFolder)
  })
  it('writes pasted spec text to a new spec file', async () => {
    const { svc, submit } = await setup()
    const run = await svc.start('c1', `/autopilot --cap 5 "${goodSpec()}"`)
    expect(run.stage).toBe('specReview')
    expect(run.specPath).toMatch(/2026-12-06-csv-export-design\.md$/)
    expect(await readFile(run.specPath, 'utf8')).toContain('## Open risks')
    expect(submit).not.toHaveBeenCalled()
  })
  it('refuses a room, an asked chat, a workflow chat, bad options and a second open run', async () => {
    await expect(
      (await setup({ group: { members: [] } as unknown as ChatMeta['group'] })).svc.start('c1', '/autopilot x --cap 5')
    ).rejects.toThrow(AUTOPILOT_REFUSALS.room)
    await expect((await setup({ asked: {} as ChatMeta['asked'] })).svc.start('c1', '/autopilot x --cap 5')).rejects.toThrow(
      AUTOPILOT_REFUSALS.asked
    )
    await expect((await setup({ workflow: {} as ChatMeta['workflow'] })).svc.start('c1', '/autopilot x --cap 5')).rejects.toThrow(
      AUTOPILOT_REFUSALS.workflow
    )
    for (const [over, text] of [
      [{ private: true }, '/autopilot x --cap 5'],
      [{ agentName: 'loc' }, '/autopilot x --cap 5'],
      [{}, '/autopilot x --cap 5 --agent loc']
    ] as [Partial<ChatMeta>, string][])
      await expect((await setup(over)).svc.start('c1', text)).rejects.toThrow(AUTOPILOT_REFUSALS.local)
    const { svc } = await setup()
    await expect(svc.start('c1', '/autopilot x')).rejects.toThrow(/spend cap/)
    await svc.start('c1', '/autopilot x --cap 5')
    await expect(svc.start('c1', '/autopilot y --cap 5')).rejects.toThrow(AUTOPILOT_REFUSALS.busy)
  })
})

describe('AutopilotService.turnEnded', () => {
  it('moves to review once the writer wrote a spec that follows the rules', async () => {
    const { svc } = await setup()
    await svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    await svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    expect(svc.list()[0]).toMatchObject({ stage: 'specReview', problems: [] })
  })
  it('sends the writer back while the spec breaks the rules, then hands it to the user', async () => {
    const { svc, submit } = await setup()
    await svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec('\n3. Unchecked thing.'))
    for (let i = 0; i < SPEC_FIX_MAX; i++) {
      await svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
      expect(svc.list()[0]).toMatchObject({ stage: 'writing', autoFixes: i + 1 })
    }
    expect(submit).toHaveBeenCalledTimes(1 + SPEC_FIX_MAX)
    expect((submit.mock.calls[1] as unknown as [string, string, { prompt: string }])[2].prompt).toContain('B3 has no acceptance check')
    await svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    expect(svc.list()[0]).toMatchObject({ stage: 'specReview', problems: [{ kind: 'uncheckedBehavior', item: 'B3' }] })
  })
  it('notes a writer that wrote nothing, or stopped', async () => {
    const { svc } = await setup()
    await svc.start('c1', '/autopilot add CSV export --cap 5')
    await svc.turnEnded({ chatId: 'c1', outcome: 'stopped' })
    expect(svc.list()[0]).toMatchObject({ stage: 'specReview', note: expect.stringMatching(/stopped/) })
  })
  it('leaves other chats and other stages alone', async () => {
    const { svc } = await setup()
    await svc.start('c1', '/autopilot add CSV export --cap 5')
    await svc.turnEnded({ chatId: 'c2', outcome: 'ok' })
    expect(svc.list()[0].stage).toBe('writing')
  })
})

describe('AutopilotService spec card', () => {
  async function reviewing() {
    const s = await setup()
    await s.svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    await s.svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    return { ...s, id: s.svc.list()[0].id }
  }
  it('approves what the file holds now, the user’s edit included', async () => {
    const { svc, id } = await reviewing()
    await writeFile(specFile(), goodSpec('\n3. Edited by hand.'))
    await expect(svc.answerSpec(id, { kind: 'approve' })).rejects.toThrow(/B3 has no acceptance check/)
    await svc.saveSpec(id, goodSpec())
    const run = await svc.answerSpec(id, { kind: 'approve' })
    expect(run).toMatchObject({ stage: 'planning', approvedAt: 1000, specCostUsd: 0.3 })
    await vi.waitFor(() => expect(svc.list()[0].stage).toBe('planReview')) // the planner (no answer here) is done
  })
  it('reads and saves only the run’s spec, rechecking it', async () => {
    const { svc, id } = await reviewing()
    expect((await svc.readSpec(id)).text).toBe(goodSpec())
    const run = await svc.saveSpec(id, goodSpec('\n3. New.'))
    expect(run.problems).toEqual([{ kind: 'uncheckedBehavior', item: 'B3' }])
    expect(await readFile(specFile(), 'utf8')).toContain('3. New.')
  })
  it('sends Request changes to the writer', async () => {
    const { svc, id, submit } = await reviewing()
    const run = await svc.answerSpec(id, { kind: 'changes', feedback: 'drop B2' })
    expect(run).toMatchObject({ stage: 'writing', revisions: 1 })
    expect((submit.mock.calls.at(-1) as unknown as [string, string, { prompt: string }])[2].prompt).toContain('drop B2')
    await expect(svc.answerSpec(id, { kind: 'changes', feedback: 'more' })).rejects.toThrow(AUTOPILOT_REFUSALS.notReview)
  })
  it('cancels, stopping a writer at work, and keeps the spec file', async () => {
    const { svc, stop } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    expect(await svc.answerSpec(run.id, { kind: 'cancel' })).toMatchObject({ stage: 'cancelled' })
    expect(stop).toHaveBeenCalledWith('c1')
    expect(await readFile(specFile(), 'utf8')).toContain('Goal')
    await expect(svc.answerSpec(run.id, { kind: 'approve' })).rejects.toThrow(AUTOPILOT_REFUSALS.gone)
  })
  it('refuses empty feedback', async () => {
    const { svc, id } = await reviewing()
    await expect(svc.answerSpec(id, { kind: 'changes', feedback: '  ' })).rejects.toThrow(AUTOPILOT_REFUSALS.emptyFeedback)
  })
})

describe('AutopilotService questions and restart', () => {
  it('gates the writer’s questions only while it writes', async () => {
    const { svc } = await setup()
    expect(svc.questionGate('c1', { questions: [] })).toBeNull()
    await svc.start('c1', '/autopilot add CSV export --cap 5 --no-questions')
    expect(svc.questionGate('c1', { questions: [{}] })).toBe(NO_QUESTIONS_TEXT)
    expect(svc.questionGate('c2', { questions: [{}] })).toBeNull()
  })
  it('keeps runs across a restart and hands an interrupted writer to the user', async () => {
    const { svc } = await setup()
    await svc.start('c1', '/autopilot add CSV export --cap 5')
    const again = await setup()
    await again.svc.recover()
    expect(again.svc.list()[0]).toMatchObject({ stage: 'specReview', note: expect.stringMatching(/restart/) })
  })
})

const pc = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  title: `Card ${key}`,
  goal: `Do ${key}`,
  covers: [] as string[],
  check: 'npm test',
  files: [] as string[],
  dependsOn: [] as string[],
  ...over
})
const goodPlan = {
  cards: [pc('ui', { covers: ['B2'], files: ['src/x.ts'], dependsOn: ['api'] }), pc('api', { covers: ['B1'], files: ['src/x.ts'] })],
  tools: ['Bash(npm test:*)']
}

describe('AutopilotService planning', () => {
  async function approved(planAnswers: unknown[]) {
    const s = await setup()
    s.answers.push(...planAnswers)
    await s.svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    await s.svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    const id = s.svc.list()[0].id
    await s.svc.answerSpec(id, { kind: 'approve' })
    return { ...s, id }
  }
  const settled = async (svc: AutopilotService, stage = 'planReview') => vi.waitFor(() => expect(svc.list()[0].stage).toBe(stage))

  it('plans the approved spec and shows a valid plan for review, nothing on the board yet', async () => {
    const { svc, plan, addCards } = await approved([goodPlan])
    await settled(svc)
    expect(svc.list()[0]).toMatchObject({ plan: goodPlan, planTries: 1, planCostUsd: 0.5, behavior: [{ id: 'B1' }, { id: 'B2' }] })
    expect(plan).toHaveBeenCalledOnce()
    expect(addCards).not.toHaveBeenCalled()
  })
  it('sends a refused plan back with its problems, then takes the fixed one', async () => {
    const cyclic = { cards: [pc('a', { covers: ['B1', 'B2'], dependsOn: ['a'] })], tools: [] }
    const { svc, plan } = await approved([cyclic, goodPlan])
    await settled(svc)
    expect(plan).toHaveBeenCalledTimes(2)
    expect(plan.mock.calls[1][0].input.retry?.problems).toMatch(/cycle: a → a/)
    expect(svc.list()[0]).toMatchObject({ plan: goodPlan, planTries: 2, planCostUsd: 1 })
  })
  it('after the last try shows the last plan with its problems', async () => {
    const uncovered = { cards: [pc('a', { covers: ['B1'] })], tools: [] }
    const { svc, plan } = await approved([uncovered])
    await settled(svc)
    expect(plan).toHaveBeenCalledTimes(3)
    expect(svc.list()[0]).toMatchObject({ plan: uncovered, planProblems: [{ kind: 'uncovered', item: 'B2' }] })
  })
  it('notes a planner that never answered', async () => {
    const { svc } = await approved([null])
    await settled(svc)
    expect(svc.list()[0].plan).toBeUndefined()
    expect(svc.list()[0].note).toMatch(/did not return a plan/)
  })
  it('puts the approved plan on the board in dependency order, refusing an edit that breaks the rules', async () => {
    const { svc, id, addCards } = await approved([goodPlan])
    await settled(svc)
    await expect(svc.answerPlan(id, { kind: 'approve', plan: { cards: [goodPlan.cards[1]], tools: [] } })).rejects.toThrow(
      /No card covers Behavior item B2/
    )
    const run = await svc.answerPlan(id, { kind: 'approve', plan: goodPlan })
    expect(run).toMatchObject({
      stage: 'running',
      mainTodoId: 'm1',
      cards: [
        { key: 'api', todoId: 's1', status: 'pending' },
        { key: 'ui', todoId: 's2', status: 'pending' }
      ]
    })
    // The run starts at once: its first card is under way before the test's folders go.
    await vi.waitFor(() => expect(svc.list()[0].cards?.[0].status).toBe('running'))
    const [chatId, main, subs, folder] = addCards.mock.calls[0] as unknown as [
      string,
      { text: string },
      { text: string; after: number[] }[],
      string
    ]
    expect([chatId, main.text, folder]).toEqual(['c1', 'CSV export', repo])
    expect(subs.map((x) => [x.text, x.after])).toEqual([
      ['Card api', []],
      ['Card ui', [0]]
    ])
  })
  it('replans with the user\u2019s feedback', async () => {
    const { svc, id, plan } = await approved([goodPlan])
    await settled(svc)
    await svc.answerPlan(id, { kind: 'replan', feedback: 'one card' })
    await settled(svc)
    expect(plan.mock.calls[1][0].input.retry?.feedback).toBe('one card')
  })
  it('cancel while planning drops the planner\u2019s answer', async () => {
    const s = await setup()
    let release!: () => void
    s.plan.mockImplementationOnce(async (o) => {
      await new Promise<void>((r) => (release = r))
      expect(o.signal.aborted).toBe(true)
      return { raw: goodPlan, costUsd: 0 }
    })
    await s.svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    await s.svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    const id = s.svc.list()[0].id
    await s.svc.answerSpec(id, { kind: 'approve' })
    await vi.waitFor(() => expect(release).toBeDefined())
    await s.svc.answerPlan(id, { kind: 'cancel' })
    release()
    await new Promise((r) => setTimeout(r, 10))
    expect(s.store.get(id)).toMatchObject({ stage: 'cancelled' })
    expect(s.store.get(id)?.plan).toBeUndefined()
  })
  it('hands a planner a restart cut off to the user', async () => {
    const s = await setup()
    s.plan.mockImplementation(() => new Promise(() => undefined))
    await s.svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    await s.svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    await s.svc.answerSpec(s.svc.list()[0].id, { kind: 'approve' })
    const again = await setup()
    await again.svc.recover()
    expect(again.svc.list()[0]).toMatchObject({ stage: 'planReview', note: expect.stringMatching(/restart stopped the planner/) })
  })
})

describe('AutopilotService report', () => {
  it('dismisses only a reported run', async () => {
    const { svc, store } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    await expect(svc.dismissReport(run.id)).rejects.toThrow(AUTOPILOT_REFUSALS.notReported)
    await store.put({ ...store.get(run.id)!, stage: 'reported' }, () => true)
    expect(await svc.dismissReport(run.id)).toMatchObject({ dismissedAt: 1000 })
  })
})

describe('AutopilotService run controls and cap', () => {
  it('pauses and resumes the spec writer\u2019s chat', async () => {
    const { svc, pauseChat, resumeChat } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    expect(await svc.control(run.id, 'pause')).toMatchObject({ pausedAt: 1000 })
    expect(pauseChat).toHaveBeenCalledWith('c1')
    expect((await svc.control(run.id, 'resume')).pausedAt).toBeUndefined()
    expect(resumeChat).toHaveBeenCalledWith('c1')
    expect(await svc.control(run.id, 'cancel')).toMatchObject({ stage: 'cancelled' })
    await expect(svc.control(run.id, 'pause')).rejects.toThrow(AUTOPILOT_REFUSALS.gone)
  })
  it('counts the starting chat while the spec is written, and holds the writer at the cap', async () => {
    const { svc, store } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    expect(svc.capRefOf('c1')).toMatchObject({ runId: run.id, baseUsd: 0, capUsd: 5, limitUsd: 5, capped: false })
    expect([...svc.capRefOf('c1')!.chatIds]).toEqual(['c1'])
    expect(svc.capRefOf('other')).toBeNull()
    await svc.capHit(run.id, 5.1)
    expect(store.get(run.id)).toMatchObject({ capHitAt: 1000, note: 'The run reached its spend cap ($5.10 of $5.00).' })
    await svc.raise(run.id, 10.1)
    expect(store.get(run.id)).toMatchObject({ capLimitUsd: 10.1 })
    expect(store.get(run.id)?.capHitAt).toBeUndefined()
  })
  it('stops planning at the cap', async () => {
    const s = await setup()
    await s.svc.start('c1', '/autopilot add CSV export --cap 0.3')
    await writeFile(specFile(), goodSpec())
    await s.svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    const id = s.svc.list()[0].id
    await s.svc.answerSpec(id, { kind: 'approve' }) // the spec stage spent 0.3 of 0.3
    await vi.waitFor(() => expect(s.svc.list()[0].stage).toBe('planReview'))
    expect(s.plan).not.toHaveBeenCalled()
    expect(s.svc.list()[0].note).toMatch(/spend cap/)
  })
})

describe('AutopilotService shutdown', () => {
  it('ignores the turn ends the shutdown itself causes', async () => {
    const { svc } = await setup()
    await svc.start('c1', '/autopilot add CSV export --cap 5')
    svc.stop()
    await svc.turnEnded({ chatId: 'c1', outcome: 'stopped' })
    expect(svc.list()[0].stage).toBe('writing')
  })
})

describe('AutopilotService night runs', () => {
  async function planReady(night: boolean) {
    const s = await setup()
    s.answers.push({
      cards: [{ key: 'a', title: 'A', goal: 'g', covers: ['B1', 'B2'], check: 'npm test', files: [], dependsOn: [] }],
      tools: []
    })
    await s.svc.start('c1', `/autopilot add CSV export --cap 5${night ? ' --night' : ''}`)
    await writeFile(specFile(), goodSpec())
    await s.svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    const id = s.svc.list()[0].id
    await s.svc.answerSpec(id, { kind: 'approve' })
    await vi.waitFor(() => expect(s.svc.list()[0].stage).toBe('planReview'))
    const run = await s.svc.answerPlan(id, { kind: 'approve', plan: s.svc.list()[0].plan! })
    return { ...s, id, run }
  }
  it('queues a night run once spec and plan are approved, and starts it when a shift opens', async () => {
    const { svc, id, run } = await planReady(true)
    expect(run).toMatchObject({ stage: 'ready', note: expect.stringMatching(/Queued for the night/) })
    svc.nightOpened('shift1')
    await vi.waitFor(() => expect(svc.list()[0].cards?.[0].status).toBe('running'))
    expect(svc.list()[0]).toMatchObject({ stage: 'running', shiftId: 'shift1' })
    expect(svc.list()[0].note).toBeUndefined()
    expect(svc.shiftLines('shift1')).toEqual([
      { runId: id, chatId: 'c1', title: 'Autopilot: add CSV export', headline: 'Running: 0 of 1 cards done.' }
    ])
    expect(svc.shiftLines('other')).toEqual([])
  })
  it('starts a queued night run now on request, and refuses Start now on any other', async () => {
    const { svc, id } = await planReady(true)
    expect(await svc.control(id, 'start')).toMatchObject({ stage: 'running' })
    await vi.waitFor(() => expect(svc.list()[0].cards?.[0].status).toBe('running'))
    await expect(svc.control(id, 'start')).rejects.toThrow(AUTOPILOT_REFUSALS.notQueued)
  })
  it('leaves a run that is not for the night alone when a shift opens', async () => {
    const { svc } = await planReady(false)
    await vi.waitFor(() => expect(svc.list()[0].cards?.[0].status).toBe('running'))
    svc.nightOpened('shift1')
    expect(svc.list()[0].shiftId).toBeUndefined()
  })
})

describe('AutopilotService question limit', () => {
  it('lets the writer ask 5 questions over several cards, then refuses', async () => {
    const { svc, store } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    const ask = (n: number) => ({ questions: Array.from({ length: n }, (_, i) => ({ question: `q${i}` })) })
    expect(svc.questionGate('c1', ask(4))).toBeNull()
    expect(svc.questionGate('c1', ask(2))).toMatch(/You have 1 left/) // counted before the save landed
    await vi.waitFor(() => expect(store.get(run.id)?.questionsAsked).toBe(4))
    expect(svc.questionGate('c1', ask(1))).toBeNull()
    await vi.waitFor(() => expect(store.get(run.id)?.questionsAsked).toBe(5))
    expect(svc.questionGate('c1', ask(1))).toMatch(/already asked your 5 questions/)
  })
})

describe('AutopilotService and a capped run', () => {
  it('refuses to approve the spec once the cap was hit', async () => {
    const { svc } = await setup()
    const run = await svc.start('c1', '/autopilot add CSV export --cap 5')
    await writeFile(specFile(), goodSpec())
    await svc.turnEnded({ chatId: 'c1', outcome: 'ok' })
    await svc.capHit(run.id, 5.2)
    await expect(svc.answerSpec(run.id, { kind: 'approve' })).rejects.toThrow(AUTOPILOT_REFUSALS.capped)
  })
})
