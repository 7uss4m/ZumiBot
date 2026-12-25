import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  AUTOPILOT_NAME,
  AUTOPILOT_REFUSALS,
  SPEC_FEEDBACK_MAX,
  SPEC_FIX_MAX,
  SPEC_TEXT_MAX,
  checkSpec,
  isRunOpen,
  looksLikeSpec,
  parseAutopilot,
  questionCount,
  questionGateText,
  specFileName,
  specFixPrompt,
  specProblemText,
  specRevisePrompt,
  specSlug,
  specWriterPrompt,
  type AutopilotRun,
  type SpecAnswer,
  type SpecProblem,
  PLAN_TRIES,
  NIGHT_QUEUED_TEXT,
  shiftLineText,
  capReasonText,
  runLimit,
  dependencyOrder,
  mainTaskDescription,
  mainTaskTitle,
  parsePlan,
  planProblemText,
  subtaskDescription,
  validatePlan,
  type AutopilotPlan,
  type PlanAnswer,
  type PlanProblem
} from '@zumibot/shared/autopilot'
import { leadingCommand, type SentCommand } from '@zumibot/shared/commands'
import type { TurnEnd } from '@zumibot/shared/notify'
import { isPrivateChat } from '@zumibot/shared/privateChat'
import { isGroup, type ChatMeta } from '@zumibot/shared/types'
import { isInside, writeFileAtomic } from '../fsutil'
import type { AutopilotStore } from './autopilotStore'
import type { PlannerInput } from './planner'
import type { AutopilotCapRef } from '../caps/spendCaps'
import type { AutopilotShiftLine } from '@zumibot/shared/inbox'
import { AutopilotRunner, type RunnerDeps } from './autopilotRunner'

export interface AutopilotDeps {
  store: AutopilotStore
  chat(id: string): Promise<ChatMeta | null>
  /** Whether this agent runs on a local model: its words must not reach the hosted planner and reviewer. */
  local(agent: string): Promise<boolean>
  /** Sends into the chat as the user's own message with a built-in command; resolves when its turn ends. */
  submit(chatId: string, text: string, command: SentCommand): Promise<unknown>
  stop(chatId: string): Promise<void>
  changed(): void // `autopilot:changed`, no payload: tabs read autopilot:list
  now(): number
  newId(): string
  today(): string | Promise<string> // YYYY-MM-DD in the user's time zone, for the spec's file name
  log(line: string): void
  /** One planner call (planner.ts): its raw answer (null when it failed) and what it cost, already recorded in Usage. */
  plan(o: { chatId: string; cwd: string; input: PlannerInput; signal: AbortSignal }): Promise<{ raw: unknown; costUsd: number }>
  /** The approved plan on the board: a main task and its subtasks (TodoService.addPlanCards). */
  addCards(
    chatId: string,
    main: { text: string; description?: string },
    subs: { text: string; description?: string; after: number[] }[],
    folder: string
  ): Promise<{ mainId: string; ids: string[] }>
  /** What the run needs beyond the store (autopilotRunner.ts). */
  run: Omit<RunnerDeps, 'get' | 'list' | 'save' | 'now' | 'log'>
}

// Folders a repo keeps its specs in, first found wins; the last is made when none is there.
const SPEC_DIRS = ['docs/superpowers/specs', 'docs/specs']
const SPEC_FILE_MAX = 1_000_000 // a given spec file past this is not a spec

const isFile = async (p: string): Promise<boolean> => {
  try {
    return (await fs.stat(p)).isFile()
  } catch {
    return false
  }
}

const readText = async (p: string): Promise<string | null> => {
  try {
    return await fs.readFile(p, 'utf8')
  } catch {
    return null
  }
}

/**
 * Autopilot (docs/architecture/autopilot.md). Slice 2: the start, the spec writer's turns in the starting chat, and the spec
 * card's answers. Nothing is planned before the user approves the spec; an approval is never remembered.
 */
export class AutopilotService {
  private readonly runner: AutopilotRunner

  constructor(private readonly d: AutopilotDeps) {
    this.runner = new AutopilotRunner({
      ...d.run,
      get: (id) => d.store.get(id),
      list: () => d.store.list(),
      save: (run) => this.save(run),
      now: () => d.now(),
      log: (line) => d.log(line)
    })
  }

  list(): AutopilotRun[] {
    return this.d.store.list()
  }

  private openIn(chatId: string): AutopilotRun | undefined {
    return this.d.store.list().find((r) => r.chatId === chatId && isRunOpen(r))
  }

  private async save(run: AutopilotRun): Promise<AutopilotRun> {
    const next = { ...run, updatedAt: this.d.now() }
    await this.d.store.put(next, (r) => !isRunOpen(r))
    this.d.changed()
    return next
  }

  private send(run: AutopilotRun, text: string, prompt: string): void {
    const command: SentCommand = { agent: run.agent, name: AUTOPILOT_NAME, prompt, builtin: true }
    // Not awaited: it settles when the writer's turn ends, which turnEnded handles. A refusal hands the spec to the user.
    this.d.submit(run.chatId, text, command).catch(async (err: unknown) => {
      this.d.log(`autopilot: the spec writer could not start in ${run.chatId}`)
      const cur = this.d.store.get(run.id)
      if (cur?.stage === 'writing')
        await this.save({
          ...cur,
          stage: 'specReview',
          note: `The spec writer could not start: ${err instanceof Error ? err.message : 'error'}`
        })
    })
  }

  private relPath(run: Pick<AutopilotRun, 'cwd' | 'specPath'>): string {
    return relative(run.cwd, run.specPath).split('\\').join('/')
  }

  private async newSpecPath(cwd: string, input: string): Promise<string> {
    let dir = join(cwd, SPEC_DIRS[SPEC_DIRS.length - 1])
    for (const d of SPEC_DIRS) {
      try {
        if ((await fs.stat(join(cwd, d))).isDirectory()) {
          dir = join(cwd, d)
          break
        }
      } catch {
        // not there
      }
    }
    let taken = new Set<string>()
    try {
      taken = new Set(await fs.readdir(dir))
    } catch {
      // made when the spec is written
    }
    return join(dir, specFileName(await this.d.today(), specSlug(input), taken))
  }

  private async problemsOf(path: string): Promise<SpecProblem[] | null> {
    const text = await readText(path)
    return text === null ? null : checkSpec(text).problems
  }

  /** `/autopilot …` typed in a chat: the chat's folder is the repo, its agent writes the spec. */
  async start(chatId: string, text: string): Promise<AutopilotRun> {
    const lead = leadingCommand(text)
    const parsed = parseAutopilot(lead?.name === AUTOPILOT_NAME ? lead.args : text)
    if (!parsed.ok) throw new Error(parsed.error)
    const o = parsed.options
    const meta = await this.d.chat(chatId)
    if (!meta) throw new Error(AUTOPILOT_REFUSALS.noChat)
    if (isGroup(meta)) throw new Error(AUTOPILOT_REFUSALS.room)
    if (meta.asked) throw new Error(AUTOPILOT_REFUSALS.asked)
    if (meta.workflow) throw new Error(AUTOPILOT_REFUSALS.workflow)
    if (isPrivateChat(meta) || (await this.d.local(meta.agentName)) || (o.agent !== undefined && (await this.d.local(o.agent))))
      throw new Error(AUTOPILOT_REFUSALS.local)
    if (this.openIn(chatId)) throw new Error(AUTOPILOT_REFUSALS.busy)
    const cwd = resolve(meta.cwd)
    const now = this.d.now()
    const base: Omit<AutopilotRun, 'stage' | 'specPath' | 'specGiven' | 'problems'> = {
      id: this.d.newId(),
      chatId,
      agent: meta.agentName,
      cwd,
      input: o.input,
      capUsd: o.capUsd,
      parallel: o.parallel,
      night: o.night,
      noQuestions: o.noQuestions,
      ...(o.agent !== undefined ? { workerAgent: o.agent } : {}),
      revisions: 0,
      autoFixes: 0,
      startedAt: now,
      updatedAt: now
    }
    // A one-line input naming a file is the spec itself: no writer.
    if (!o.input.includes('\n')) {
      const path = isAbsolute(o.input) ? resolve(o.input) : resolve(cwd, o.input)
      if (await isFile(path)) {
        if (!isInside(cwd, path, true)) throw new Error(AUTOPILOT_REFUSALS.outsideFolder)
        if ((await fs.stat(path)).size > SPEC_FILE_MAX) throw new Error(AUTOPILOT_REFUSALS.specLong)
        return this.save({ ...base, stage: 'specReview', specPath: path, specGiven: true, problems: (await this.problemsOf(path)) ?? [] })
      }
    }
    const specPath = await this.newSpecPath(cwd, o.input)
    if (looksLikeSpec(o.input)) {
      await fs.mkdir(dirname(specPath), { recursive: true })
      await writeFileAtomic(specPath, o.input.endsWith('\n') ? o.input : `${o.input}\n`)
      return this.save({ ...base, stage: 'specReview', specPath, specGiven: true, problems: checkSpec(o.input).problems })
    }
    // The writer writes the file itself; its folder is made first so the agent never has to.
    await fs.mkdir(dirname(specPath), { recursive: true })
    const run = await this.save({ ...base, stage: 'writing', specPath, specGiven: false, problems: [] })
    this.send(run, text.trim(), specWriterPrompt({ input: o.input, specPath: this.relPath(run), noQuestions: o.noQuestions }))
    return run
  }

  /** A turn of the starting chat ended: while the writer works, read what it wrote. */
  async turnEnded(e: Pick<TurnEnd, 'chatId' | 'outcome' | 'cardQuestions'>): Promise<void> {
    // At shutdown the server stops every chat: those ends are the restart's, and recover() picks the cards up again.
    if (this.stopping) return
    await this.runner.turnEnded(e)
    const run = this.openIn(e.chatId)
    if (!run || run.stage !== 'writing') return
    const problems = await this.problemsOf(run.specPath)
    if (problems === null) {
      const note =
        e.outcome === 'ok' ? 'The spec writer ended without writing the spec.' : 'The spec writer stopped before the spec was written.'
      await this.save({ ...run, stage: 'specReview', problems: [], note })
      return
    }
    if (problems.length > 0 && e.outcome === 'ok' && run.autoFixes < SPEC_FIX_MAX) {
      const next = await this.save({ ...run, problems, autoFixes: run.autoFixes + 1, revisions: run.revisions + 1 })
      this.send(next, '/autopilot fix the spec', specFixPrompt(problems, this.relPath(next)))
      return
    }
    const { note: _old, ...rest } = run
    await this.save({
      ...rest,
      stage: 'specReview',
      problems,
      ...(e.outcome === 'ok' ? {} : { note: 'The spec writer stopped; the spec may be unfinished.' })
    })
  }

  private live(id: string): AutopilotRun {
    const run = this.d.store.get(id)
    if (!run || !isRunOpen(run)) throw new Error(AUTOPILOT_REFUSALS.gone)
    return run
  }

  /** The spec card's buttons. Approve reads the file again, so the user's own edits are what gets planned. */
  async answerSpec(id: string, a: SpecAnswer): Promise<AutopilotRun> {
    const run = this.live(id)
    if (a.kind === 'cancel') {
      if (run.stage === 'writing') await this.d.stop(run.chatId).catch(() => undefined)
      return this.save({ ...run, stage: 'cancelled' })
    }
    if (a.kind === 'changes') {
      const feedback = a.feedback.trim()
      if (feedback === '') throw new Error(AUTOPILOT_REFUSALS.emptyFeedback)
      if (feedback.length > SPEC_FEEDBACK_MAX) throw new Error(AUTOPILOT_REFUSALS.feedbackLong)
      if (run.stage !== 'specReview') throw new Error(AUTOPILOT_REFUSALS.notReview)
      const { note: _n, ...rest } = run
      const next = await this.save({ ...rest, stage: 'writing', revisions: run.revisions + 1 })
      this.send(next, `/autopilot ${feedback}`, specRevisePrompt(feedback, this.relPath(next)))
      return next
    }
    if (run.stage !== 'specReview') throw new Error(AUTOPILOT_REFUSALS.notReview)
    if (run.capHitAt !== undefined) throw new Error(AUTOPILOT_REFUSALS.capped)
    const text = await readText(run.specPath)
    if (text === null) throw new Error(AUTOPILOT_REFUSALS.noSpec)
    const { problems, behavior } = checkSpec(text)
    if (problems.length > 0) {
      await this.save({ ...run, problems })
      throw new Error(specProblemText(problems))
    }
    const { note: _n, ...rest } = run
    const specCostUsd = this.d.run.spend(new Set([run.chatId]), run.startedAt)
    const next = await this.save({
      ...rest,
      stage: 'planning',
      problems: [],
      approvedAt: this.d.now(),
      behavior,
      planTries: 0,
      specCostUsd
    })
    this.startPlanner(next, {})
    return next
  }

  // ---------- The plan ----------

  private readonly planning = new Map<string, AbortController>()
  private stopping = false // the server is shutting down

  private startPlanner(run: AutopilotRun, retry: { feedback?: string }): void {
    this.planning.get(run.id)?.abort()
    const ac = new AbortController()
    this.planning.set(run.id, ac)
    this.planLoop(run.id, retry, ac.signal)
      .catch((err: unknown) => this.d.log(`autopilot: planning failed for ${run.id}: ${err instanceof Error ? err.message : 'error'}`))
      .finally(() => {
        if (this.planning.get(run.id) === ac) this.planning.delete(run.id)
      })
  }

  /**
   * The planner, then the server's own check, up to PLAN_TRIES calls: a refused plan goes back with its problems. A valid
   * plan, or the last one with its problems, goes to the plan card; nothing is put on the board before the user approves.
   */
  private async planLoop(id: string, retry: { feedback?: string }, signal: AbortSignal): Promise<void> {
    const first = this.d.store.get(id)
    if (!first || first.stage !== 'planning') return
    const spec = (await readText(first.specPath)) ?? ''
    const behavior = first.behavior ?? []
    let previous: unknown = first.plan
    let problems: string | undefined
    let last: { plan: AutopilotPlan; problems: PlanProblem[] } | null = null
    for (let tries = 1; tries <= PLAN_TRIES; tries++) {
      const before = this.d.store.get(id)
      if (before && this.planCapped(before)) {
        const spent = (before.specCostUsd ?? 0) + (before.planCostUsd ?? 0)
        await this.save({
          ...before,
          stage: 'planReview',
          capHitAt: this.d.now(),
          capSpentUsd: spent,
          note: capReasonText(spent, runLimit(before))
        })
        return
      }
      const out = await this.d.plan({
        chatId: first.chatId,
        cwd: first.cwd,
        input: {
          specPath: this.relPath(first),
          spec,
          behavior,
          retry: {
            ...(previous !== undefined ? { previous } : {}),
            ...(problems ? { problems } : {}),
            ...(retry.feedback ? { feedback: retry.feedback } : {})
          }
        },
        signal
      })
      const cur = this.d.store.get(id)
      // Cancelled (or a restart's recovery) while the planner worked: its answer is dropped.
      if (signal.aborted || !cur || cur.stage !== 'planning') return
      await this.save({ ...cur, planTries: tries, planCostUsd: (cur.planCostUsd ?? 0) + out.costUsd })
      if (out.raw === null) {
        problems = AUTOPILOT_REFUSALS.planFailed
        continue
      }
      const parsed = parsePlan(out.raw)
      if (!parsed.ok) {
        problems = parsed.error
        previous = out.raw
        continue
      }
      const found = validatePlan(
        parsed.plan,
        behavior.map((b) => b.id)
      )
      last = { plan: parsed.plan, problems: found }
      if (found.length === 0) break
      problems = planProblemText(found)
      previous = parsed.plan
    }
    const cur = this.d.store.get(id)
    if (signal.aborted || !cur || cur.stage !== 'planning') return
    const { note: _n, plan: _p, planProblems: _pp, ...rest } = cur
    await this.save({
      ...rest,
      stage: 'planReview',
      ...(last
        ? { plan: last.plan, planProblems: last.problems }
        : { note: `${AUTOPILOT_REFUSALS.planFailed}. Try again, or cancel the run.` })
    })
  }

  /** The plan card's buttons. Approve takes the user's edited plan and checks it again; only then are the cards made. */
  async answerPlan(id: string, a: PlanAnswer): Promise<AutopilotRun> {
    const run = this.live(id)
    if (a.kind === 'cancel') return this.cancel(run)
    if (run.stage !== 'planReview') throw new Error(AUTOPILOT_REFUSALS.notPlanReview)
    if (a.kind === 'replan') {
      const feedback = a.feedback.trim()
      if (feedback.length > SPEC_FEEDBACK_MAX) throw new Error(AUTOPILOT_REFUSALS.feedbackLong)
      const { note: _n, ...rest } = run
      const next = await this.save({ ...rest, stage: 'planning', planTries: 0 })
      this.startPlanner(next, feedback ? { feedback } : {})
      return next
    }
    if (run.capHitAt !== undefined) throw new Error(AUTOPILOT_REFUSALS.capped)
    const parsed = parsePlan(a.plan)
    if (!parsed.ok) throw new Error(parsed.error)
    const behavior = run.behavior ?? []
    const problems = validatePlan(
      parsed.plan,
      behavior.map((b) => b.id)
    )
    if (problems.length > 0) throw new Error(planProblemText(problems))
    const cards = dependencyOrder(parsed.plan.cards)
    const plan: AutopilotPlan = { cards, tools: parsed.plan.tools }
    const spec = (await readText(run.specPath)) ?? ''
    const specRel = this.relPath(run)
    const index = new Map(cards.map((c, i) => [c.key, i]))
    const made = await this.d.addCards(
      run.chatId,
      { text: mainTaskTitle(spec, run.input), description: mainTaskDescription(specRel, behavior) },
      cards.map((c) => ({
        text: c.title,
        description: subtaskDescription(c, behavior, specRel),
        after: c.dependsOn.map((d) => index.get(d)!)
      })),
      run.cwd
    )
    const { note: _n, planProblems: _pp, ...rest } = run
    const now = this.d.now()
    // A night run waits for Night Shift's next shift (nightOpened) or Start now; any other starts now.
    const saved = await this.save({
      ...rest,
      stage: run.night ? 'ready' : 'running',
      plan,
      planApprovedAt: now,
      ...(run.night ? { note: NIGHT_QUEUED_TEXT } : { runStartedAt: now }),
      mainTodoId: made.mainId,
      cards: cards.map((c, i) => ({ key: c.key, todoId: made.ids[i], status: 'pending' as const }))
    })
    if (saved.stage === 'running') void this.runner.start(saved.id)
    return saved
  }

  /** Cancel at any stage: stops the spec writer, the planner and every card's agent; keeps the spec, worktrees, branches and PRs. */
  private async cancel(run: AutopilotRun): Promise<AutopilotRun> {
    this.planning.get(run.id)?.abort()
    this.runner.abortReviews(run.id)
    if (run.stage === 'writing') await this.d.stop(run.chatId).catch(() => undefined)
    for (const c of run.cards ?? []) if (c.status === 'running' && c.chatId) await this.d.stop(c.chatId).catch(() => undefined)
    const cards = run.cards?.map((c) => (c.status === 'running' || c.status === 'pending' ? { ...c, status: 'cancelled' as const } : c))
    return this.save({ ...run, stage: 'cancelled', ...(cards ? { cards } : {}) })
  }

  /** Pause, Resume and Cancel of the whole run, at any open stage. */
  async control(id: string, action: 'pause' | 'resume' | 'cancel' | 'start'): Promise<AutopilotRun> {
    const run = this.live(id)
    if (action === 'cancel') return this.cancel(run)
    if (action === 'start') {
      if (run.stage !== 'ready') throw new Error(AUTOPILOT_REFUSALS.notQueued)
      return this.startQueued(run, undefined)
    }
    if (action === 'pause') {
      if (run.pausedAt !== undefined) return run
      const next = await this.save({ ...run, pausedAt: this.d.now() })
      if (run.stage === 'writing') await this.d.run.pauseChat(run.chatId).catch(() => undefined)
      // A planner call cannot pause: it is dropped, and Resume asks again.
      if (run.stage === 'planning') this.planning.get(id)?.abort()
      if (run.stage === 'running') await this.runner.pause(id)
      return next
    }
    if (run.pausedAt === undefined) return run
    const { pausedAt: _p, ...rest } = run
    const next = await this.save(rest)
    if (next.stage === 'writing') await this.d.run.resumeChat(next.chatId).catch(() => undefined)
    if (next.stage === 'planning') this.startPlanner(next, {})
    if (next.stage === 'running') void this.runner.resume(id)
    return next
  }

  // ---------- The spend cap (SpendCaps' autopilot scope) ----------

  /** What the caps judge for a run: the spec stage is the starting chat; from the plan on, the card chats plus what came before. */
  capRefOfRun(run: AutopilotRun): AutopilotCapRef {
    const spec = run.stage === 'writing' || run.stage === 'specReview'
    const cards = (run.cards ?? []).flatMap((c) => (c.chatId ? [c.chatId] : []))
    return {
      runId: run.id,
      startedAt: spec ? run.startedAt : (run.runStartedAt ?? run.startedAt),
      chatIds: new Set(spec ? [run.chatId] : cards),
      baseUsd: spec ? 0 : (run.specCostUsd ?? 0) + (run.planCostUsd ?? 0),
      capUsd: run.capUsd,
      limitUsd: runLimit(run),
      capped: run.capHitAt !== undefined
    }
  }

  /** The open run a chat's spend counts for: the starting chat while the spec is written, a card's chat while the run runs. */
  capRefOf(chatId: string): AutopilotCapRef | null {
    for (const run of this.d.store.list()) {
      if (!isRunOpen(run)) continue
      if ((run.stage === 'writing' || run.stage === 'specReview') && run.chatId === chatId) return this.capRefOfRun(run)
      if (run.stage === 'running' && run.cards?.some((c) => c.chatId === chatId)) return this.capRefOfRun(run)
    }
    return null
  }

  async capHit(runId: string, spentUsd: number): Promise<void> {
    const run = this.d.store.get(runId)
    if (!run || !isRunOpen(run)) return
    if (run.stage === 'running') return this.runner.capHit(runId, spentUsd)
    if (run.capHitAt !== undefined) return
    await this.save({ ...run, capHitAt: this.d.now(), capSpentUsd: spentUsd, note: capReasonText(spentUsd, runLimit(run)) })
  }

  /** A Resume past the cap on one of the run's chats: one more cap's worth (SpendCaps.override). */
  async raise(runId: string, limitUsd: number): Promise<void> {
    const run = this.d.store.get(runId)
    if (!run || !isRunOpen(run)) return
    // Before the plan the cap only paused the writer, so the run goes on; from the plan on its cards are already blocked.
    const spec = run.stage === 'writing' || run.stage === 'specReview'
    const { capHitAt: _h, capSpentUsd: _s, ...rest } = run
    await this.save({ ...(spec ? rest : run), capLimitUsd: limitUsd })
  }

  private planCapped(run: AutopilotRun): boolean {
    return (run.specCostUsd ?? 0) + (run.planCostUsd ?? 0) >= runLimit(run) - 1e-9
  }

  // ---------- Night runs ----------

  /** A queued night run starts: now (Start now) or in the shift that just opened. */
  private async startQueued(run: AutopilotRun, shiftId: string | undefined): Promise<AutopilotRun> {
    const { note: _n, ...rest } = run
    const saved = await this.save({ ...rest, stage: 'running', runStartedAt: this.d.now(), ...(shiftId ? { shiftId } : {}) })
    // A paused run waits for Resume, which starts its cards.
    if (saved.pausedAt === undefined) void this.runner.start(saved.id)
    return saved
  }

  /** Night Shift opened a shift: every run queued for the night starts in it, oldest first. It never waits on the user. */
  nightOpened(shiftId: string): void {
    const queued = this.d.store
      .list()
      .filter((r) => r.stage === 'ready' && r.night)
      .sort((a, b) => a.startedAt - b.startedAt)
    for (const run of queued)
      this.startQueued(run, shiftId).catch((err: unknown) =>
        this.d.log(`autopilot: a night run did not start: ${err instanceof Error ? err.message : 'error'}`)
      )
  }

  /** The runs a shift started, as its report lists them now. */
  shiftLines(shiftId: string): AutopilotShiftLine[] {
    return this.d.store
      .list()
      .filter((r) => r.shiftId === shiftId)
      .map((r) => ({
        runId: r.id,
        chatId: r.chatId,
        title: `Autopilot: ${r.input.split('\n')[0].slice(0, 80)}`,
        headline: shiftLineText(r)
      }))
  }

  /** Closes the report card; the run stays in the list. */
  async dismissReport(id: string): Promise<AutopilotRun> {
    const run = this.d.store.get(id)
    if (!run || run.stage !== 'reported') throw new Error(AUTOPILOT_REFUSALS.notReported)
    return this.save({ ...run, dismissedAt: this.d.now() })
  }

  /** CheckLoop's settled hook. */
  checkSettled(chatId: string): void {
    if (!this.stopping) void this.runner.checkSettled(chatId)
  }

  /** ChatService's toolGate. */
  toolGate(chatId: string, tool: string, input: unknown): { allow: true } | { allow: false; deny: string } | null {
    return this.runner.toolGate(chatId, tool, input)
  }

  /** The spec card's Edit: the run's own spec file, never another path. */
  async readSpec(id: string): Promise<{ path: string; text: string; problems: SpecProblem[] }> {
    const run = this.d.store.get(id)
    if (!run) throw new Error(AUTOPILOT_REFUSALS.gone)
    const text = await readText(run.specPath)
    if (text === null) throw new Error(AUTOPILOT_REFUSALS.noSpec)
    return { path: this.relPath(run), text, problems: checkSpec(text).problems }
  }

  async saveSpec(id: string, text: string): Promise<AutopilotRun> {
    const run = this.live(id)
    if (run.stage !== 'specReview') throw new Error(AUTOPILOT_REFUSALS.notReview)
    if (text.length > SPEC_TEXT_MAX) throw new Error(AUTOPILOT_REFUSALS.specLong)
    await writeFileAtomic(run.specPath, text)
    return this.save({ ...run, problems: checkSpec(text).problems })
  }

  /** ChatService's questionGate: only the writer's questions, only while it writes, at most 5 over the whole spec. */
  questionGate(chatId: string, input: unknown): string | null {
    const run = this.openIn(chatId)
    if (run?.stage !== 'writing') return null
    const refusal = questionGateText(input, run.noQuestions, run.questionsAsked ?? 0)
    if (refusal !== null) return refusal
    // The store's memory takes the new count before this returns (its file is written behind), so a second card in the
    // same turn already sees this one.
    void this.save({ ...run, questionsAsked: (run.questionsAsked ?? 0) + questionCount(input) }).catch((err: unknown) =>
      this.d.log(`autopilot: the question count was not saved: ${err instanceof Error ? err.message : 'error'}`)
    )
    return null
  }

  /** At start: a writer or planner cut off by a restart has nothing left to end, so what it had goes to the user. */
  async recover(): Promise<void> {
    for (const run of this.d.store.list())
      if (run.stage === 'writing') {
        const problems = (await this.problemsOf(run.specPath)) ?? []
        await this.save({
          ...run,
          stage: 'specReview',
          problems,
          note: 'A server restart stopped the spec writer; the spec may be unfinished.'
        })
      } else if (run.stage === 'planning') {
        await this.save({ ...run, stage: 'planReview', note: 'A server restart stopped the planner. Try again, or cancel the run.' })
      } else if (run.stage === 'running') {
        await this.runner.recover(run.id)
      }
  }

  /** Stops planner calls at shutdown; recover() hands their runs to the user at the next start. */
  stop(): void {
    this.stopping = true
    this.runner.abortReviews()
    for (const ac of this.planning.values()) ac.abort()
    this.planning.clear()
  }
}
