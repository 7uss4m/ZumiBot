import {
  AUTOPILOT_PR_FOOTER,
  CHECK_ROUNDS,
  COMMIT_NUDGE_TEXT,
  REVIEW_ROUNDS,
  blockedPropagation,
  cardBase,
  cardBrief,
  cardGoalText,
  cardToolRequest,
  epicBranchName,
  prBody,
  readyCards,
  reviewFixText,
  RESUME_TEXT,
  capReasonText,
  runLimit,
  runReport,
  runSettled,
  specSlug,
  toolBlockedText,
  type AutopilotRun,
  type PlanCard,
  type ReviewFinding,
  type RunCard,
  type RunCardState
} from '@zumibot/shared/autopilot'
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { SentCommand } from '@zumibot/shared/commands'
import type { TurnEnd } from '@zumibot/shared/notify'
import { REACH_GOAL_NAME, goalPrompt } from '@zumibot/shared/reachGoal'
import type { TodoStatus } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPr, ChatWorktree } from '@zumibot/shared/types'

/** A path with its symlinks resolved, as far as it exists: a link in the worktree to the user's own checkout points out. */
function realOf(abs: string): string {
  let p = abs
  let tail = ''
  for (;;) {
    try {
      // The filesystem's root ends in a slash; the tail brings its own.
      return realpathSync(p).replace(/\\/g, '/').replace(/\/+$/, '') + tail || '/'
    } catch {
      const parent = dirname(p)
      if (parent === p) return abs
      tail = `/${basename(p)}${tail}`
      p = parent
    }
  }
}

export interface RunnerDeps {
  get(id: string): AutopilotRun | null
  list(): AutopilotRun[]
  save(run: AutopilotRun): Promise<AutopilotRun>
  /** The epic branch with the spec committed, pushed (epicBranch.ts). */
  createEpic(run: AutopilotRun, branch: string): Promise<void>
  /** Merges branches into the card's new worktree (mergeBranches.ts): the commit its own work starts after, or the conflict. */
  merge(root: string, branches: readonly string[]): Promise<{ ok: true; base: string } | { ok: false; branch: string }>
  /** A worktree for the card, on a new branch from `at` (WorktreeService.create). */
  newWorktree(repo: string, slug: string, at: string): Promise<{ cwd: string; worktree: ChatWorktree }>
  /** The card's chat: a task chat in its worktree, marked as the run's, asking for every tool (manual mode). */
  createChat(o: {
    agent: string
    cwd: string
    worktree: ChatWorktree
    title: string
    todoId: string
    runId: string
    key: string
  }): Promise<ChatMeta>
  chat(id: string): Promise<ChatMeta | null>
  /** Assigns the card to the agent in the run's folder and links its chat (To do), as the board's own task start does. */
  startTask(todoId: string, agent: string, chatId: string, folder: string): Promise<void>
  setCheck(chatId: string, command: string, rounds: number): Promise<void>
  /** Into the card's chat through its queue; resolves when the turn ends, so it is never awaited. */
  submit(chatId: string, text: string, command?: SentCommand): Promise<unknown>
  stopChat(chatId: string): void
  dirty(root: string): Promise<number>
  diff(root: string, base: string): Promise<string>
  review(o: {
    chatId: string
    cwd: string
    card: PlanCard
    run: AutopilotRun
    diff: string
    signal: AbortSignal
  }): Promise<{ findings: ReviewFinding[] | null; costUsd: number }>
  createPr(chatId: string, o: { title: string; body: string; base: string; footer: string }): Promise<ChatPr>
  cardStatus(todoId: string, status: TodoStatus): Promise<void>
  cardComment(todoId: string, text: string): Promise<void>
  /** Exact plus estimated spend of these chats since `from` (UsageService.chatsSpend). */
  spend(chatIds: ReadonlySet<string>, from: number): number
  /** What the whole run spent so far, live estimates included (SpendCaps.autopilotSpent). */
  spent(run: AutopilotRun): number
  /** Pause and Resume of one chat (TaskQueue); a chat with no turn running has nothing to pause. */
  pauseChat(chatId: string): Promise<void>
  resumeChat(chatId: string): Promise<void>
  now(): number
  log(line: string): void
}

/**
 * Runs an approved plan (docs/architecture/autopilot.md): one agent per card in its own worktree, toward `/reach-goal`
 * with the card's check command, then the reviewer, then a PR against the run's epic branch. A card that fails, runs out of
 * tries or needs the user is blocked with the reason; cards behind it are skipped, the rest carry on. When nothing can move,
 * the run reports. Never pushes to the default branch, never merges, never forces.
 */
export class AutopilotRunner {
  // One step at a time per run, so two turn ends never start the same card twice.
  private readonly chains = new Map<string, Promise<void>>()

  constructor(private readonly d: RunnerDeps) {}

  /** True, and the run held, when it spent its cap: checked before each card starts and each review call. */
  private async capReached(runId: string): Promise<boolean> {
    const run = this.d.get(runId)
    if (!run) return true
    // Capped before (in the spec or plan stage, or a step ago): its cards are blocked now, so pump finds nothing to start.
    if (run.capHitAt !== undefined) {
      await this.capNow(runId, run.capSpentUsd ?? this.d.spent(run))
      return true
    }
    const spent = this.d.spent(run)
    if (spent < runLimit(run) - 1e-9) return false
    await this.capNow(runId, spent)
    return true
  }

  /** The cap was reached (SpendCaps or a check here): no card starts again, running ones stop, the run reports. */
  capHit(runId: string, spentUsd: number): Promise<void> {
    return this.step(runId, async () => {
      await this.capNow(runId, spentUsd)
      await this.pump(runId)
    })
  }

  private async capNow(runId: string, spent: number): Promise<void> {
    const run = this.d.get(runId)
    if (!run || run.stage !== 'running') return
    const limit = runLimit(run)
    if (run.capHitAt === undefined) await this.d.save({ ...run, capHitAt: this.d.now(), capSpentUsd: spent })
    const reason = capReasonText(spent, limit)
    for (const c of this.d.get(runId)?.cards ?? [])
      if (c.status === 'running' || c.status === 'pending') await this.blockNow(runId, c.key, reason)
  }

  /** The user's Resume of the whole run: held messages go out, and every card picks up where its last event left it. */
  resume(runId: string): Promise<void> {
    return this.step(runId, async () => {
      const run = this.d.get(runId)
      if (!run || run.stage !== 'running' || run.pausedAt !== undefined) return
      for (const c of run.cards ?? []) {
        if (c.status !== 'running' || !c.chatId) continue
        await this.d.resumeChat(c.chatId).catch(() => undefined)
        if (c.pendingSend) {
          const { pendingSend, ...rest } = c
          await this.patchCard(runId, c.key, { ...rest, pendingSend: undefined })
          this.send(c.chatId, pendingSend.text, pendingSend.command)
        } else await this.reevaluate(runId, c.key)
      }
      // Paused before its first card (a night run, say): the epic branch comes first.
      if (run.epicBranch) await this.pump(runId)
      else await this.startNow(runId)
    })
  }

  /** The user's Pause of the whole run: every running card's turn pauses; nothing starts or is sent until Resume. */
  async pause(runId: string): Promise<void> {
    for (const c of this.d.get(runId)?.cards ?? [])
      if (c.status === 'running' && c.chatId) await this.d.pauseChat(c.chatId).catch(() => undefined)
  }

  /**
   * At start, for a run that was running: no turn survived the restart, so each running card is picked up again: its agent
   * is told to carry on, a review or a PR step runs again. A card whose chat or worktree is gone is blocked. None stays
   * "running" with nothing behind it.
   */
  recover(runId: string): Promise<void> {
    return this.step(runId, async () => {
      const run = this.d.get(runId)
      if (!run || run.stage !== 'running') return
      for (const c of run.cards ?? []) {
        if (c.status !== 'running') continue
        const meta = c.chatId ? await this.d.chat(c.chatId) : null
        if (!meta || !c.chatId) {
          await this.blockNow(runId, c.key, 'A server restart found the card\u2019s chat gone.')
          continue
        }
        if (c.phase === 'reviewing' || c.phase === 'finishing') {
          if (run.pausedAt === undefined) await (c.phase === 'reviewing' ? this.review(runId, c.key) : this.finish(runId, c.key))
          continue
        }
        await this.patchCard(runId, c.key, { phaseAt: this.d.now() })
        // Working: a new /reach-goal, since the goal the restart cut off ended as stopped. Fixing: the goal is long reached.
        if (c.phase === 'working') {
          const { text, command } = this.goalMessage(run, this.planCard(run, c.key), meta.agentName, true)
          this.send(c.chatId, text, command)
        } else this.send(c.chatId, RESUME_TEXT)
      }
      if (run.epicBranch) await this.pump(runId)
      else await this.startNow(runId)
    })
  }

  /** What a card's last events left it waiting for, acted on now (after a Resume). */
  private async reevaluate(runId: string, key: string): Promise<void> {
    const run = this.d.get(runId)
    const c = run?.cards?.find((x) => x.key === key)
    if (!run || !c || c.status !== 'running' || !c.chatId) return
    if (c.phase === 'reviewing') return this.review(runId, key)
    if (c.phase === 'finishing') return this.finish(runId, key)
    const meta = await this.d.chat(c.chatId)
    const check = meta?.checkState
    if (!meta || !check || check.at < (c.phaseAt ?? 0)) return
    if (check.status === 'gaveUp')
      return this.blockNow(runId, key, `\`${this.planCard(run, key).check}\` still fails after ${CHECK_ROUNDS} rounds.`)
    if (check.status !== 'passed') return
    if (c.phase === 'working' && meta.goal && meta.goal.status !== 'reached') return
    await this.review(runId, key)
  }

  private step(runId: string, work: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(runId) ?? Promise.resolve()
    const next = prev
      .then(work)
      .catch((err: unknown) => this.d.log(`autopilot: run step failed for ${runId}: ${err instanceof Error ? err.message : 'error'}`))
    this.chains.set(runId, next)
    return next
  }

  private find(chatId: string): { run: AutopilotRun; card: RunCardState } | null {
    for (const run of this.d.list()) {
      if (run.stage !== 'running') continue
      const card = run.cards?.find((c) => c.chatId === chatId && c.status === 'running')
      if (card) return { run, card }
    }
    return null
  }

  /** The cards with their plan dependencies, for the pure scheduler. */
  private graph(run: AutopilotRun): RunCard[] {
    const deps = new Map((run.plan?.cards ?? []).map((c) => [c.key, c.dependsOn]))
    return (run.cards ?? []).map((c) => ({ key: c.key, status: c.status, dependsOn: deps.get(c.key) ?? [] }))
  }

  private planCard(run: AutopilotRun, key: string): PlanCard {
    const c = run.plan?.cards.find((x) => x.key === key)
    if (!c) throw new Error(`No card ${key} in the plan`)
    return c
  }

  /** Null, with nothing written, once the run is no longer running: a Cancel mid-step wins over the step's own writes. */
  private async patchCard(runId: string, key: string, patch: Partial<RunCardState>): Promise<AutopilotRun | null> {
    const run = this.d.get(runId)
    if (!run?.cards || run.stage !== 'running') return null
    return this.d.save({ ...run, cards: run.cards.map((c) => (c.key === key ? { ...c, ...patch } : c)) })
  }

  /** The plan was approved: make the epic branch, then start what can start. */
  start(runId: string): Promise<void> {
    return this.step(runId, () => this.startNow(runId))
  }

  private async startNow(runId: string): Promise<void> {
    {
      const run = this.d.get(runId)
      if (!run || run.stage !== 'running') return
      if (!run.epicBranch) {
        const branch = epicBranchName(specSlug(run.input), run.id)
        try {
          await this.d.createEpic(run, branch)
        } catch (err) {
          const why = `The epic branch could not be made: ${err instanceof Error ? err.message : 'error'}`
          const cur = this.d.get(runId)!
          await this.d.save({
            ...cur,
            cards: (cur.cards ?? []).map((c) => (c.status === 'pending' ? { ...c, status: 'blocked' as const, reason: why } : c))
          })
          await this.settle(runId)
          return
        }
        await this.d.save({ ...this.d.get(runId)!, epicBranch: branch })
      }
      await this.pump(runId)
    }
  }

  /** Skips what waits on a blocked card, starts the ready ones, reports when nothing can move. Called inside a step. */
  private async pump(runId: string): Promise<void> {
    // Again until nothing new starts: a card that fails at its start frees its slot and may skip others at once.
    for (;;) {
      let run = this.d.get(runId)
      if (!run || run.stage !== 'running' || !run.cards) return
      const skips = new Map(blockedPropagation(this.graph(run)).map((s) => [s.key, s.waitingOn]))
      if (skips.size > 0) {
        run = await this.d.save({
          ...run,
          cards: run.cards.map((c) =>
            skips.has(c.key) ? { ...c, status: 'skipped' as const, waitingOn: skips.get(c.key)!, endedAt: this.d.now() } : c
          )
        })
        for (const [key, waitingOn] of skips) {
          const todoId = run.cards!.find((c) => c.key === key)!.todoId
          await this.d
            .cardComment(todoId, `Autopilot skipped this card: it waits on ${waitingOn.join(', ')}, which is blocked.`)
            .catch(() => undefined)
        }
      }
      // Paused: nothing new starts. Capped: capNow already blocked every pending card.
      if (run.pausedAt !== undefined) return
      const ready = readyCards(this.graph(run), run.parallel)
      if (ready.length === 0) break
      if (await this.capReached(runId)) continue
      for (const key of ready) await this.startCard(runId, key)
    }
    await this.settle(runId)
  }

  private async settle(runId: string): Promise<void> {
    const run = this.d.get(runId)
    if (!run || run.stage !== 'running' || !run.cards || !runSettled(this.graph(run))) return
    const report = runReport(run, {
      specCost: run.specCostUsd ?? 0,
      cardCost: (chatId) => {
        const c = run.cards!.find((x) => x.chatId === chatId)
        return this.d.spend(new Set([chatId]), c?.startedAt ?? run.startedAt)
      }
    })
    await this.d.save({ ...run, stage: 'reported', reportedAt: this.d.now(), report })
  }

  private async startCard(runId: string, key: string): Promise<void> {
    const run = this.d.get(runId)!
    const card = this.planCard(run, key)
    const state = run.cards!.find((c) => c.key === key)!
    const agent = run.workerAgent ?? run.agent
    try {
      // Stacked on what it depends on: their work is in its branch from the start, and its PR shows only its own.
      const base = cardBase(card, run.cards!, run.epicBranch!)
      if (!base) return this.blockNow(runId, key, 'A card it depends on has no branch.')
      const { cwd, worktree } = await this.d.newWorktree(run.cwd, key, base.start)
      if (base.merge.length > 0) {
        const merged = await this.d.merge(worktree.root, base.merge)
        if (!merged.ok)
          return this.blockNow(
            runId,
            key,
            `The branches of the cards it depends on conflict: ${merged.branch} does not merge into ${base.start}.`
          )
        worktree.base = merged.base
      }
      const chat = await this.d.createChat({ agent, cwd, worktree, title: card.title, todoId: state.todoId, runId, key })
      await this.d.startTask(state.todoId, agent, chat.id, run.cwd)
      await this.d.setCheck(chat.id, card.check, CHECK_ROUNDS)
      const marked = await this.patchCard(runId, key, {
        status: 'running',
        phase: 'working',
        chatId: chat.id,
        branch: worktree.branch,
        root: worktree.root,
        prBase: base.prBase,
        startedAt: this.d.now(),
        phaseAt: this.d.now(),
        reviewRounds: 0
      })
      // Cancelled while it started: its chat gets no message, so no agent runs outside the run.
      if (!marked) return
      await this.d.cardStatus(state.todoId, 'progress').catch(() => undefined)
      const { text, command } = this.goalMessage(run, card, agent)
      this.send(chat.id, text, command)
    } catch (err) {
      await this.blockNow(runId, key, `The card could not start: ${err instanceof Error ? err.message : 'error'}`)
    }
  }

  /** The card's `/reach-goal` message: the brief, then the goal's own rules; after a restart, the note to carry on first. */
  private goalMessage(run: AutopilotRun, card: PlanCard, agent: string, restarted = false): { text: string; command: SentCommand } {
    const goal = cardGoalText(card)
    const brief = cardBrief(card, { behavior: run.behavior ?? [], specPath: this.specRel(run), tools: run.plan?.tools ?? [] })
    const prompt = `${restarted ? `${RESUME_TEXT}\n\n` : ''}${brief}\n\n${goalPrompt(goal)}`
    return { text: `/${REACH_GOAL_NAME} ${goal}`, command: { agent, name: REACH_GOAL_NAME, prompt, builtin: true } }
  }

  private specRel(run: AutopilotRun): string {
    const base = run.cwd.replace(/[\\/]+$/, '')
    return run.specPath.startsWith(base + '/') || run.specPath.startsWith(base + '\\')
      ? run.specPath.slice(base.length + 1).replace(/\\/g, '/')
      : run.specPath
  }

  private send(chatId: string, text: string, command?: SentCommand): void {
    const hit = this.find(chatId)
    // Only a running card of a running run gets a message: after a Cancel nothing reaches an agent the gate no longer covers.
    if (!hit) {
      this.d.log(`autopilot: a message to ${chatId} was dropped: its card is not running`)
      return
    }
    // A paused run sends nothing: the message waits on the card for Resume.
    if (hit.run.pausedAt !== undefined) {
      void this.patchCard(hit.run.id, hit.card.key, { pendingSend: { text, ...(command ? { command } : {}) } })
      return
    }
    this.d.submit(chatId, text, command).catch((err: unknown) => {
      const hit = this.find(chatId)
      if (hit)
        void this.block(
          hit.run.id,
          hit.card.key,
          `A message to the card's agent was refused: ${err instanceof Error ? err.message : 'error'}`
        )
    })
  }

  /** Blocks a card (outside a step): the reason on the run and the board, its chat stopped, the rest carries on. */
  block(runId: string, key: string, reason: string, question?: string): Promise<void> {
    return this.step(runId, async () => {
      await this.blockNow(runId, key, reason, question)
      await this.pump(runId)
    })
  }

  private async blockNow(runId: string, key: string, reason: string, question?: string): Promise<void> {
    const run = this.d.get(runId)
    const card = run?.cards?.find((c) => c.key === key)
    if (!run || !card || card.status === 'blocked' || card.status === 'done') return
    await this.patchCard(runId, key, { status: 'blocked', reason, ...(question ? { question } : {}), endedAt: this.d.now() })
    if (card.chatId) this.d.stopChat(card.chatId)
    await this.d.cardStatus(card.todoId, 'blocked').catch(() => undefined)
    await this.d
      .cardComment(card.todoId, `Autopilot blocked this card: ${reason}${question ? `\n\n${question}` : ''}`)
      .catch(() => undefined)
  }

  /** A turn of some chat ended: a card's agent may need the user, have given up, or have committed after a nudge. */
  turnEnded(e: Pick<TurnEnd, 'chatId' | 'outcome' | 'cardQuestions'>): Promise<void> {
    const hit = this.find(e.chatId)
    if (!hit) return Promise.resolve()
    const { run, card } = hit
    return this.step(run.id, async () => {
      const cur = this.d.get(run.id)?.cards?.find((c) => c.key === card.key)
      if (!cur || cur.status !== 'running') return
      if (e.cardQuestions)
        return this.blockAndPump(run.id, card.key, "The card's agent needs an answer.", 'Its questions wait on the card.')
      if (e.outcome !== 'ok')
        return this.blockAndPump(run.id, card.key, `The agent's turn ${e.outcome === 'stopped' ? 'was stopped' : 'failed'}.`)
      const meta = await this.d.chat(e.chatId)
      if (!meta) return this.blockAndPump(run.id, card.key, "The card's chat is gone.")
      if (cur.phase === 'working') {
        const g = meta.goal
        if (g?.status === 'gaveUp')
          return this.blockAndPump(
            run.id,
            card.key,
            `The goal was not reached after ${g.tries} tries.`,
            g.left ? `Still left: ${g.left}` : undefined
          )
        if (g?.status === 'stopped') return this.blockAndPump(run.id, card.key, 'The goal was stopped.')
        return // working on, or reached: the check's end moves it on
      }
      if (cur.phase === 'finishing' && this.d.get(run.id)?.pausedAt === undefined) return this.finish(run.id, card.key)
      // fixing: the check runs after the fix, and its end moves the card on.
    })
  }

  private async blockAndPump(runId: string, key: string, reason: string, question?: string): Promise<void> {
    await this.blockNow(runId, key, reason, question)
    await this.pump(runId)
  }

  /** The card chat's check ended for good: passed after the goal was reached moves to review; gave up blocks. */
  checkSettled(chatId: string): Promise<void> {
    const hit = this.find(chatId)
    if (!hit) return Promise.resolve()
    return this.step(hit.run.id, async () => {
      const run = this.d.get(hit.run.id)!
      const cur = run.cards?.find((c) => c.key === hit.card.key)
      if (!cur || cur.status !== 'running' || (cur.phase !== 'working' && cur.phase !== 'fixing')) return
      const meta = await this.d.chat(chatId)
      const state = meta?.checkState?.status
      if (state === 'gaveUp')
        return this.blockAndPump(run.id, cur.key, `\`${this.planCard(run, cur.key).check}\` still fails after ${CHECK_ROUNDS} rounds.`)
      // Stopped (a Resume or the user's message started a turn while it ran, a restart): the next turn's check decides.
      if (state === 'stopped') return
      if (state !== 'passed' || run.pausedAt !== undefined) return // a paused run picks this up at Resume
      // The goal reopens on a failed check and nudges on its own: review waits until the agent says it is done.
      if (cur.phase === 'working' && meta?.goal && meta.goal.status !== 'reached') return
      await this.review(run.id, cur.key)
    })
  }

  /** A review step that throws (git, a write) blocks the card: nothing is left "reviewing" with no event to move it on. */
  private async review(runId: string, key: string): Promise<void> {
    try {
      await this.startReview(runId, key)
    } catch (err) {
      await this.blockAndPump(runId, key, `The review could not run: ${err instanceof Error ? err.message : 'error'}`)
    }
  }

  private async startReview(runId: string, key: string): Promise<void> {
    if (await this.capReached(runId)) return
    const run = await this.patchCard(runId, key, { phase: 'reviewing', phaseAt: this.d.now() })
    if (!run) return
    const state = run.cards!.find((c) => c.key === key)!
    const card = this.planCard(run, key)
    const meta = await this.d.chat(state.chatId!)
    const root = meta?.worktree?.root
    if (!meta || !root) return this.blockAndPump(runId, key, "The card's worktree is gone.")
    const diff = await this.d.diff(root, meta.worktree?.base ?? run.epicBranch!)
    if (diff.trim() === '') return this.blockAndPump(runId, key, 'Nothing is committed on the card\u2019s branch.')
    const id = `${runId}:${key}`
    this.reviews.get(id)?.abort()
    const ac = new AbortController()
    this.reviews.set(id, ac)
    // Off the run's step chain: a reviewer can take minutes, and the other cards' turn ends, checks and gate blocks must
    // not wait behind it. Its answer comes back as a step of its own; Cancel and shutdown abort it.
    void this.d
      .review({ chatId: state.chatId!, cwd: root, card, run, diff, signal: ac.signal })
      .then(
        (out) => this.step(runId, () => (ac.signal.aborted ? Promise.resolve() : this.applyReview(runId, key, out))),
        (err: unknown) =>
          this.step(runId, () =>
            ac.signal.aborted
              ? Promise.resolve()
              : this.blockAndPump(runId, key, `The reviewer failed: ${err instanceof Error ? err.message : 'error'}`)
          )
      )
      .finally(() => {
        if (this.reviews.get(id) === ac) this.reviews.delete(id)
      })
  }

  // Reviewer calls in flight, by `<run>:<card>`.
  private readonly reviews = new Map<string, AbortController>()

  /** Stops the reviewer calls of a run (its Cancel), or of every run (shutdown: recover() reviews again at the next start). */
  abortReviews(runId?: string): void {
    for (const [id, ac] of this.reviews)
      if (runId === undefined || id.startsWith(`${runId}:`)) {
        ac.abort()
        this.reviews.delete(id)
      }
  }

  private async applyReview(runId: string, key: string, out: { findings: ReviewFinding[] | null; costUsd: number }): Promise<void> {
    try {
      const before = this.d.get(runId)?.cards?.find((c) => c.key === key)
      if (!before || before.status !== 'running' || before.phase !== 'reviewing') return // blocked or cancelled meanwhile
      const after = await this.patchCard(runId, key, { reviewCostUsd: (before.reviewCostUsd ?? 0) + out.costUsd })
      const cur = after?.cards?.find((c) => c.key === key)
      if (!cur || cur.status !== 'running') return
      if (out.findings === null) return this.blockAndPump(runId, key, 'The reviewer did not answer.')
      const rounds = (cur.reviewRounds ?? 0) + 1
      if (out.findings.length === 0) {
        await this.patchCard(runId, key, { reviewRounds: rounds })
        return this.finish(runId, key)
      }
      const text = reviewFixText(out.findings, rounds, REVIEW_ROUNDS)
      if (rounds >= REVIEW_ROUNDS) {
        await this.patchCard(runId, key, { reviewRounds: rounds })
        return this.blockAndPump(runId, key, `The review still found problems after ${REVIEW_ROUNDS} rounds.`, text)
      }
      await this.patchCard(runId, key, { phase: 'fixing', phaseAt: this.d.now(), reviewRounds: rounds })
      this.send(cur.chatId!, text)
    } catch (err) {
      await this.blockAndPump(runId, key, `The review could not finish: ${err instanceof Error ? err.message : 'error'}`)
    }
  }

  /** Resolves once the run has no step queued or running (tests; the reviewer's answer is a step of its own). */
  async idle(runId: string): Promise<void> {
    for (;;) {
      const p = this.chains.get(runId)
      await p
      await new Promise((r) => setTimeout(r, 0))
      if (this.chains.get(runId) === p && ![...this.reviews.keys()].some((id) => id.startsWith(`${runId}:`))) return
    }
  }

  /** Commit check (one nudge), push and PR against the epic branch, the card to In review. A step that throws blocks the card. */
  private async finish(runId: string, key: string): Promise<void> {
    try {
      await this.finishNow(runId, key)
    } catch (err) {
      await this.blockAndPump(runId, key, `The pull request step failed: ${err instanceof Error ? err.message : 'error'}`)
    }
  }

  private async finishNow(runId: string, key: string): Promise<void> {
    const run = await this.patchCard(runId, key, { phase: 'finishing', phaseAt: this.d.now() })
    if (!run) return
    const state = run.cards!.find((c) => c.key === key)!
    const meta = await this.d.chat(state.chatId!)
    const root = meta?.worktree?.root
    if (!root) return this.blockAndPump(runId, key, "The card's worktree is gone.")
    if ((await this.d.dirty(root)) > 0) {
      if (state.nudged) return this.blockAndPump(runId, key, 'The agent left uncommitted changes.')
      await this.patchCard(runId, key, { nudged: true })
      this.send(state.chatId!, COMMIT_NUDGE_TEXT)
      return
    }
    const card = this.planCard(run, key)
    // Cancelled while the tree was read: nothing is pushed.
    if (this.d.get(runId)?.stage !== 'running') return
    try {
      const pr = await this.d.createPr(state.chatId!, {
        title: card.title,
        body: prBody(card, {
          behavior: run.behavior ?? [],
          specPath: this.specRel(run),
          epicBranch: run.epicBranch!,
          reviewRounds: state.reviewRounds ?? 0
        }),
        base: state.prBase ?? run.epicBranch!,
        footer: AUTOPILOT_PR_FOOTER
      })
      await this.patchCard(runId, key, { status: 'done', pr: { number: pr.number, url: pr.url }, endedAt: this.d.now() })
      await this.d.cardStatus(state.todoId, 'review').catch(() => undefined)
    } catch (err) {
      await this.blockNow(runId, key, `The pull request could not be opened: ${err instanceof Error ? err.message : 'error'}`)
    }
    await this.pump(runId)
  }

  /** ChatService's toolGate for card chats: the run's allow list; a call outside it blocks the card with it as the question. */
  toolGate(chatId: string, tool: string, input: unknown): { allow: true } | { allow: false; deny: string } | null {
    const hit = this.find(chatId)
    if (!hit) return null
    const meta = hit.card
    const run = hit.run
    // No root known yet (the card is still starting): nothing counts as inside, so every file call is refused.
    const root = meta.root ?? '/\0'
    const request = cardToolRequest(tool, input, { tools: run.plan?.tools ?? [], root, real: realOf })
    if (request === null) return { allow: true }
    void this.block(run.id, meta.key, 'The agent asked for a call outside the run’s allow list.', `Allow ${request}?`)
    return { allow: false, deny: toolBlockedText(request) }
  }
}
