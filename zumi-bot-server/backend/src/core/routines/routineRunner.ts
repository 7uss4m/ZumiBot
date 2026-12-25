import { chatSource, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import {
  defaultRunTitle,
  limitPolicyOf,
  missedPolicyOf,
  quietOf,
  sessionPolicyOf,
  ROUTINE_MAX_ACTIVE_RUNS,
  ROUTINE_MAX_LIMIT_WAITS,
  type ConditionCheck,
  type Routine,
  type RoutineRun,
  type SkipReason,
  type WebhookCall
} from '@zumibot/shared/routines'
import { isAsked } from '@zumibot/shared/agentAsk'
import { engineReturnDue, engineReturnPending } from '@zumibot/shared/engineSwitch'
import { continueText, resumeTime } from '@zumibot/shared/limitResume'
import { flattenCall, renderPrompt } from '@zumibot/shared/routineFields'
import { isLocalAgent, LOCAL_REFUSALS } from '@zumibot/shared/engine'
import { capSkipText } from '@zumibot/shared/spendCaps'
import { mergeSeen, readSeen, rememberedEnd, rememberedProbeMessage, type HeldFinding } from '@zumibot/shared/remembering'
import {
  WATCH_PROBE_TIMEOUT_MS,
  approvalTurn,
  changedTurn,
  endedTurn,
  failingTurn,
  probeMessage,
  readVerdict
} from '@zumibot/shared/watches'
import type { RoutineFailure } from '@zumibot/shared/notify'
import { isGroup, type AgentSummary, type ChatItem, type ChatMeta, type ChatPush, type LimitHit } from '@zumibot/shared/types'
import type { Engine, EngineCaps } from '@zumibot/shared/engine'
import { refuseZumiBot, refuseCodexMembers } from '../groupMembers'
import type { ChatStore } from '../store/chatStore'
import type { TaskQueue } from '../chat/taskQueue'
import type { CommandResolver } from '../chat/commandResolver'
import { hiddenItems } from '../chat/versions'
import { startFresh } from '../chat/freshStart'
import { runFolder } from '../chat/scratchFolder'
import { capRefusalAtRun, type CapEngines } from '../caps/capEngines'
import type { ProbeEnd } from '../btw/sideQuestions'
import { failStreakOf, lastFinding, quietOutcome, switchedOff } from './quietRun'
import type { RoutineStore } from './routineStore'
import { isEmbedChat } from '../embeds/embedChats'

export interface RoutineRunnerDeps {
  store: RoutineStore
  chats: Pick<ChatStore, 'get' | 'create' | 'createGroup' | 'update' | 'updateGroup' | 'loadItems' | 'loadVersions'>
  tasks: Pick<TaskQueue, 'submit'>
  // A leading `/name` in the saved prompt becomes the agent's command; absent, every prompt is sent as plain text.
  commands?: Pick<CommandResolver, 'forRoutine'>
  agents(): Promise<AgentSummary[]>
  isRunning(chatId: string): boolean
  builtInCwd(agentName: string): string | null
  // Makes the fresh folder a new chat or room with no saved folder runs in.
  freshFolder?(): Promise<string>
  changed(): void
  now(): number
  newId(): string
  // Jev's check of a webhook call against the routine's condition; null while Jev is off (the call runs, as before).
  condition?(condition: string, call: WebhookCall): Promise<ConditionCheck | null>
  // Once per run that ends failed, after its status is saved. A throw in it never reaches the run.
  onFailed?(e: RoutineFailure): void
  // For the wait until a usage limit lifts; a real timer when absent.
  setTimer?(fn: () => void, ms: number): { clear(): void }
  // Puts a new room at the top of a sidebar section, telling every tab. Absent: rooms stay outside the sections.
  placeRoom?(chatId: string, sectionId: string): Promise<void>
  // What each engine can do (default engineCaps): a new room takes a Codex member only while Codex rooms are on.
  caps?(engine: Engine): EngineCaps
  // Spend caps: the first of these agents that is past its daily cap, or null; a run that would start one is skipped.
  capGate?(agents: string[]): Promise<string | null>
  // Spend caps: whether the routine's cap can hold for its agents' engines now (they may have changed since the save).
  capEngines?: Pick<CapEngines, 'routine'>
  // A quiet routine's check (SideQuestions.probe): never rejects. Absent, a quiet run fails.
  probe?(chatId: string, agent: string, message: string, o: { signal: AbortSignal; timeoutMs: number; fresh?: true }): Promise<ProbeEnd>
  // Remembered threads: weekly budget gate, spend accounting, and holding findings for timed release.
  // enabled: the "Remember loose ends" switch; while off a remembered run never probes or spends.
  remembered?: {
    enabled(): boolean
    overBudget(): Promise<boolean>
    spent(usd: number): void
    found(f: HeldFinding): Promise<void>
  }
  // A quiet refresh can be the first thing after the reset: reseeds the chat before the probe, as a turn would.
  returnToClaude?(chatId: string): Promise<ChatMeta | null>
  // Hub routines (docs/architecture/hub.md): the label of the paired server a routine runs on (its agent's or its
  // chat's), or null. Such a run is recorded waiting for that server, which takes it and runs it there.
  peerOf?(routine: Routine): string | null
  // Tells the paired servers a run is waiting for them.
  peerWaiting?(): void
}

export { LIMIT_RESUME_MARGIN_MS, LIMIT_RESUME_MIN_MS } from '@zumibot/shared/limitResume'
const MAX_TIMER_MS = 2 ** 31 - 1

// resumeAt: set while the run waits for the usage limit to lift. paused: the user paused its turn; Resume moves it on.
interface ActiveRun {
  routineId: string
  messageId: string
  waits?: number
  resumeAt?: number
  timer?: { clear(): void } | null
  paused?: true
  resumes?: number
  // Set only for delivery turns posted by postHeld so the delivery cost alone goes to remembered.spent on settle.
  delivery?: { baseCostUsd: number; addedUsd: number }
}

export class RoutineRunner {
  private readonly active = new Map<string, Map<string, ActiveRun>>()
  private readonly eventQueues = new Map<string, Promise<void>>()
  private readonly starting = new Map<string, number>()
  // Quiet runs not finished (waiting for the chat's earlier probe, or probing): runId -> its routine and chat.
  private readonly probes = new Map<string, { routineId: string; chatId: string }>()
  private readonly probeQueues = new Map<string, Promise<void>>() // chatId -> the last probe queued there
  private readonly probeAborts = new Set<AbortController>()
  private readonly rememberedAborts = new Set<AbortController>()
  private stopped = false

  private async items(chatId: string): Promise<ChatItem[]> {
    if (chatSource(await this.d.chats.get(chatId)) === 'private') throw new Error(PRIVATE_REFUSAL)
    return this.d.chats.loadItems(chatId)
  }

  constructor(private readonly d: RoutineRunnerDeps) {}

  /** At shutdown: no wait may resume while the chats stop. The waits stay stored, and recover() arms them again. */
  stop(): void {
    this.stopped = true
    for (const runs of this.active.values()) {
      for (const run of runs.values()) {
        run.timer?.clear()
        run.timer = null
      }
    }
    // A probe stopped here leaves its run `running`: recover() fails it at the next start, as for any run cut off.
    for (const abort of this.probeAborts) abort.abort()
  }

  /** "Remember loose ends" was switched off: remembered probes in flight stop now (their runs end skipped `off`). */
  abortRemembered(): void {
    for (const abort of this.rememberedAborts) abort.abort()
  }

  /** A watch reached its end and was switched off (the scheduler calls this instead of run): its chat is told, once. */
  async ended(routine: Routine): Promise<void> {
    // Remembered threads fade out silently: never disturb the chat when nothing happened.
    if (routine.watch?.remembered) {
      if (await this.d.store.update(routine.id, (r) => (r.enabled || r.nextRunAt !== null ? switchedOff(r) : null))) {
        this.d.changed()
      }
      return
    }
    if (routine.target.kind !== 'chat') return
    const chat = await this.d.chats.get(routine.target.chatId)
    if (!chat) return
    const run: RoutineRun = {
      id: this.d.newId(),
      routineId: routine.id,
      via: 'schedule',
      status: 'running',
      late: false,
      chatId: null,
      messageId: null,
      startedAt: this.d.now(),
      verdict: 'same'
    }
    await this.d.store.addRun(run)
    this.d.changed()
    await this.postTurn(routine, run, chat, endedTurn(routine.name), {})
  }

  /** Releases a remembered thread's held finding into its chat on the original run, returning false if gone. */
  async postHeld(routineId: string, runId: string, text: string): Promise<boolean> {
    const routine = await this.d.store.get(routineId)
    if (!routine || routine.target.kind !== 'chat') return false
    const run = await this.d.store.getRun(routineId, runId)
    if (!run) return false
    const chat = await this.d.chats.get(routine.target.chatId)
    if (!chat) return false
    const delivery = routine.watch?.remembered ? { baseCostUsd: run.costUsd ?? 0, addedUsd: 0 } : undefined
    return this.postTurn(routine, run, chat, text, { status: 'running', held: undefined, endedAt: undefined }, delivery)
  }

  activeCount(routineId: string): number {
    let count = this.starting.get(routineId) ?? 0
    for (const p of this.probes.values()) if (p.routineId === routineId) count++
    for (const runs of this.active.values()) {
      for (const run of runs.values()) if (run.routineId === routineId) count++
    }
    return count
  }

  /**
   * The messages of this chat's active runs, read at once: a run's own usage-limit policy decides about its turn, so a
   * chat's limit wait (LimitResumes) leaves it alone. Synchronous, so it sees the runs before chatIdle settles them.
   */
  messagesOf(chatId: string): Set<string> {
    return new Set([...(this.active.get(chatId)?.values() ?? [])].map((run) => run.messageId))
  }

  /** The routine whose run is active in this chat, so a notification can tell a routine's turn from a person's. */
  routineOfChat(chatId: string): string | null {
    for (const run of this.active.get(chatId)?.values() ?? []) return run.routineId
    return null
  }

  /**
   * `o.taken`: a hub run this server took (docs/architecture/hub.md), run under the hub's id; the hub has already
   * applied the missed policy and the webhook condition.
   */
  async run(
    routine: Routine,
    via: RoutineRun['via'],
    o: { late?: boolean; call?: WebhookCall; taken?: { runId: string; startedAt: number } } = {}
  ): Promise<RoutineRun> {
    const run: RoutineRun = {
      id: o.taken?.runId ?? this.d.newId(),
      routineId: routine.id,
      via,
      status: 'running',
      late: o.late ?? false,
      chatId: null,
      messageId: null,
      startedAt: o.taken?.startedAt ?? this.d.now()
    }
    // Late only when ZumiBot was off or asleep at the due time: the routine may want that run dropped.
    if (via === 'schedule' && run.late && missedPolicyOf(routine) === 'skip') {
      run.status = 'skipped'
      run.skipReason = 'missed'
      run.endedAt = this.d.now()
      await this.d.store.addRun(run)
      this.d.changed()
      return run
    }
    // Before the cap: a slow check must not hold one of the routine's start slots. Only real calls: Run now is the user
    // asking for this run.
    const condition = via === 'webhook' && routine.trigger.kind === 'webhook' && !o.taken ? routine.trigger.condition : undefined
    if (condition && o.call && this.d.condition) {
      const check = await this.d.condition(condition, o.call).catch((): ConditionCheck => ({ met: null }))
      if (check) run.condition = check
      if (check?.met === false) {
        run.status = 'skipped'
        run.endedAt = this.d.now()
        await this.d.store.addRun(run)
        this.d.changed()
        return run
      }
    }
    const peer = o.taken ? null : (this.d.peerOf?.(routine) ?? null)
    if (peer !== null) return this.waitForPeer(routine, run, peer, o.call)
    // An agent past its daily spend cap: no automatic start for it until the user allows more (or the day ends).
    const over = this.d.capGate ? await this.d.capGate(await this.agentsOf(routine)).catch((): string | null => null) : null
    if (over !== null) {
      run.status = 'skipped'
      run.skipReason = 'cap'
      run.error = capSkipText(over)
      run.endedAt = this.d.now()
      await this.d.store.addRun(run)
      this.d.changed()
      return run
    }
    // A cap that can't hold for an agent's engine (it may have changed since the save) fails the run, never runs it uncapped.
    const uncapped = await capRefusalAtRun(this.d.capEngines && (() => this.d.capEngines!.routine(routine)))
    if (uncapped !== null) {
      run.status = 'failed'
      run.error = uncapped
      run.endedAt = this.d.now()
      await this.d.store.addRun(run)
      this.d.changed()
      this.failed(run.routineId, null, 'start')
      return run
    }
    if (this.activeCount(routine.id) >= ROUTINE_MAX_ACTIVE_RUNS) {
      run.status = 'failed'
      run.error = 'Too many runs in progress'
      run.endedAt = this.d.now()
      await this.d.store.addRun(run)
      this.d.changed()
      this.failed(run.routineId, null, 'start')
      return run
    }
    if (quietOf(routine)) return this.quiet(routine, run)

    this.starting.set(routine.id, (this.starting.get(routine.id) ?? 0) + 1)
    let reservationReleased = false
    const releaseReservation = () => {
      if (reservationReleased) return
      reservationReleased = true
      this.releaseStarting(routine.id)
    }
    try {
      await this.d.store.addRun(run)
      this.d.changed()
      const chat = await this.target(routine)
      // Not in a paused chat: the paused session and its subagent results must survive for Resume to continue.
      if (routine.target.kind === 'chat' && sessionPolicyOf(routine) === 'fresh' && chat.pause === undefined)
        await startFresh(this.d.chats, chat)
      run.chatId = chat.id
      const messageId = this.d.newId()
      run.messageId = messageId
      this.addActive(chat.id, run.id, { routineId: routine.id, messageId })
      releaseReservation()

      let text = routine.prompt
      if (via === 'webhook' || (via === 'manual' && routine.trigger.kind === 'webhook')) {
        const call = o.call ?? (routine.trigger.kind === 'webhook' ? routine.trigger.sample : null)
        const rendered = renderPrompt(text, call ? flattenCall(call) : {})
        text = rendered.text
        if (rendered.missing.length > 0) run.missingFields = rendered.missing
      }

      await this.d.store.updateRun(routine.id, run.id, {
        chatId: run.chatId,
        messageId: run.messageId,
        ...(run.missingFields ? { missingFields: run.missingFields } : {})
      })
      // Push it now: without this the UI keeps the chatless record until the run ends, so Open chat stays hidden.
      this.d.changed()
      // From the agent file as it is now, after the run names its chat; a refusal (a name several members have) fails the run.
      const command = await this.d.commands?.forRoutine(chat.id, routine.prompt, text, routine.command)
      // submit resolves after a single chat's whole turn, so only observe its rejection. 'routine': a paused chat holds
      // the message for Resume instead of starting the agent (a full tray rejects it, which fails the run below).
      // A command that makes to-dos asks for the list here too, as a send of it does; a leading `/todo` stays plain text.
      const sent = this.d.tasks.submit(
        chat.id,
        text,
        [],
        undefined,
        messageId,
        command,
        command?.todos === true ? true : undefined,
        'routine'
      )
      void sent.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        void this.serialize(chat.id, () => this.finish(run, 'failed', message, 'start')).catch(logError)
      })
    } catch (error) {
      releaseReservation()
      // The record may not have been written if its initial persistence failed.
      const message = error instanceof Error ? error.message : String(error)
      await this.finish(run, 'failed', message, 'start')
    }
    return run
  }

  /**
   * A run on a paired server: kept waiting here until that server takes it. One waiting run at a time per routine, so a
   * server that was off for a week runs once on its return, not once per missed time.
   */
  private async waitForPeer(routine: Routine, run: RoutineRun, peer: string, call: WebhookCall | undefined): Promise<RoutineRun> {
    const waiting = ((await this.d.store.runs())[routine.id] ?? []).some((r) => r.peer === peer && r.status === 'waiting')
    if (waiting) {
      run.status = 'skipped'
      run.skipReason = 'missed'
      run.error = `The last run is still waiting for ${peer}`
      run.endedAt = this.d.now()
    } else {
      run.status = 'waiting'
      run.peer = peer
      if (call) run.call = call
    }
    await this.d.store.addRun(run)
    this.d.changed()
    if (run.status === 'waiting') this.d.peerWaiting?.()
    return run
  }

  chatIdle(chatId: string): void {
    void this.serialize(chatId, async () => {
      const runs = [...(this.active.get(chatId)?.entries() ?? [])]
      if (runs.length === 0) return
      const chat = await this.d.chats.get(chatId)
      if (!chat) return
      const items = await this.items(chatId)
      for (const [runId, active] of runs) {
        if ((chat.tasks ?? []).some((task) => task.id === active.messageId)) continue
        const turn = turnOf(items, active.messageId)
        if (!turn) {
          await this.finishIfReplaced(chatId, runId, active.messageId)
          continue
        }
        // Waiting for the limit to lift, or paused: only the user moving on ends it (Resume moves a paused run on first).
        if (active.resumeAt !== undefined || active.paused) {
          if (turn.over) await this.continuedByHand(chatId, runId)
          continue
        }
        // A later message means this turn is over, even though the chat already runs the next one.
        if (!turn.over && this.d.isRunning(chatId)) continue
        await this.settle(chatId, runId, turn.items)
      }
    }).catch(logError)
  }

  chatPush(push: ChatPush): void {
    if (push.kind !== 'approvals') return
    void this.serialize(push.chatId, async () => {
      const runs = [...(this.active.get(push.chatId)?.entries() ?? [])]
      if (runs.length === 0) return
      const chat = await this.d.chats.get(push.chatId)
      if (!chat) return
      const items = await this.items(push.chatId)
      for (const [runId, active] of runs) {
        if ((chat.tasks ?? []).some((task) => task.id === active.messageId)) continue
        const turn = turnOf(items, active.messageId)
        if (!turn && (await this.finishIfReplaced(push.chatId, runId, active.messageId))) continue
        if (active.resumeAt !== undefined || active.paused) {
          if (turn?.over) await this.continuedByHand(push.chatId, runId)
          continue
        }
        // The cards belong to a later turn: this run is over, so it must not show as waiting.
        if (turn?.over) await this.settle(push.chatId, runId, turn.items)
        else await this.changeStatus(active.routineId, runId, push.pending > 0 ? 'waiting' : 'running')
      }
    }).catch(logError)
  }

  /** The agents a run of this routine would start: its new chat's, its new room's members, or its chat's now. */
  private async agentsOf(routine: Routine): Promise<string[]> {
    if (quietOf(routine)) {
      const agent = await this.probeAgent(routine)
      return agent === null ? [] : [agent]
    }
    const t = routine.target
    if (t.kind === 'new-chat') return [t.agent]
    if (t.kind === 'new-group') return [...t.members]
    const chat = await this.d.chats.get(t.chatId)
    return !chat ? [] : isGroup(chat) ? [...chat.group.members] : [chat.agentName]
  }

  /** The runs open in this chat, each with the message whose turn it follows now, for the spend caps. */
  runsIn(chatId: string): { routineId: string; runId: string; messageId: string }[] {
    return [...(this.active.get(chatId)?.entries() ?? [])].map(([runId, a]) => ({ routineId: a.routineId, runId, messageId: a.messageId }))
  }

  /**
   * A turn's cost in this chat (ChatService's onRunCost, before the turn ends): a run counts it only while that turn answers the
   * run's own message, as a workflow's Agent step does, so the user's own turn in the chat is never the run's.
   */
  chatCost(chatId: string, usd: number): void {
    if (!(usd > 0)) return
    void this.serialize(chatId, async () => {
      const runs = this.runsIn(chatId)
      if (runs.length === 0) return
      const items = await this.items(chatId)
      let counted = false
      for (const { routineId, runId, messageId } of runs) {
        const turn = turnOf(items, messageId)
        if (!turn || turn.over) continue
        await this.d.store.changeRun(routineId, runId, (r) => ({ costUsd: (r.costUsd ?? 0) + usd }))
        const active = this.active.get(chatId)?.get(runId)
        if (active?.delivery) active.delivery.addedUsd += usd
        counted = true
      }
      if (counted) this.d.changed()
    }).catch(logError)
  }

  /** Spend caps: its cap paused the run (not twice for one crossing), or Resume allows it up to `limit`. */
  async capMark(routineId: string, runId: string, mark: { capped: true } | { limit: number }): Promise<void> {
    const patch: Partial<RoutineRun> = 'capped' in mark ? { capped: true } : { capLimitUsd: mark.limit, capped: undefined }
    if (await this.d.store.changeRun(routineId, runId, () => patch)) this.d.changed()
  }

  /**
   * Resume of a paused chat (TaskQueue, before its Continue goes in under messageId): each run the pause stopped follows
   * that turn now, as after a usage limit's `continue`. Queued behind the paused turn's own idle, which marks the run.
   */
  chatResumed(chatId: string, messageId: string): void {
    void this.serialize(chatId, async () => {
      for (const [runId, active] of [...(this.active.get(chatId)?.entries() ?? [])]) {
        if (!active.paused) continue
        const resumes = (active.resumes ?? 0) + 1
        if (!(await this.d.store.updateRun(active.routineId, runId, { status: 'running', messageId, resumes }))) {
          this.removeActive(chatId, runId) // the routine was deleted
          continue
        }
        active.messageId = messageId
        active.resumes = resumes
        delete active.paused
        this.d.changed()
      }
    }).catch(logError)
  }

  taskDropped(chatId: string, messageId: string): void {
    void this.serialize(chatId, async () => {
      const runs = [...(this.active.get(chatId)?.entries() ?? [])]
      for (const [runId, active] of runs) {
        if (active.messageId === messageId) {
          await this.finishById(chatId, runId, 'failed', 'Removed from the queue', 'user')
        }
      }
    }).catch(logError)
  }

  chatRemoved(chatId: string): void {
    void this.serialize(chatId, async () => {
      const runs = [...(this.active.get(chatId)?.keys() ?? [])]
      for (const runId of runs) {
        await this.finishById(chatId, runId, 'failed', 'Chat was deleted', 'user')
      }
    }).catch(logError)
  }

  async recover(): Promise<void> {
    const all = await this.d.store.runs()
    for (const [routineId, runs] of Object.entries(all)) {
      for (const run of runs) {
        if (run.status !== 'running' && run.status !== 'waiting' && run.status !== 'limited' && run.status !== 'paused') continue
        // Its chat is on a paired server, which reports on it (docs/architecture/hub.md).
        if (run.peer !== undefined) continue
        // Untouched, not even failed: sync switches the local copy of a routine off, and the machine where it is on
        // resumes the wait. A write here would make this runs file the newer one and overwrite that machine's record.
        if (run.status === 'limited' && !(await this.d.store.get(routineId))?.enabled) continue
        // A quiet run never has a message: it was a probe, and the process that ran it is gone.
        const owner = run.messageId ? null : await this.d.store.get(routineId)
        if (owner && quietOf(owner)) {
          await this.changeStatus(routineId, run.id, 'failed', 'Interrupted', true)
          continue
        }
        const chat = run.chatId ? await this.d.chats.get(run.chatId) : null
        if (chat && run.messageId && run.status === 'limited') {
          const active: ActiveRun = { routineId, messageId: run.messageId, waits: run.waits ?? 0, resumes: run.resumes ?? 0 }
          this.addActive(chat.id, run.id, active)
          this.arm(chat.id, run.id, active, run.resumeAt ?? this.d.now())
          continue
        }
        if (chat && run.messageId && (chat.tasks ?? []).some((task) => task.id === run.messageId)) {
          this.addActive(chat.id, run.id, { routineId, messageId: run.messageId, resumes: run.resumes ?? 0 })
          continue
        }
        // It waits for Resume, also when a restart ended its pausing turn (recoverInterrupted landed the pause). Nothing is
        // written for one already paused: a synced copy of the VPS's runs stays as it came.
        if (chat && run.messageId && (run.status === 'paused' || (await this.landedPaused(chat, run.messageId)))) {
          this.addActive(chat.id, run.id, {
            routineId,
            messageId: run.messageId,
            waits: run.waits ?? 0,
            resumes: run.resumes ?? 0,
            paused: true
          })
          if (run.status !== 'paused') await this.changeStatus(routineId, run.id, 'paused')
          continue
        }
        await this.changeStatus(routineId, run.id, 'failed', 'Interrupted by a restart', true, 'restart', run.chatId)
      }
    }
  }

  /** Who runs a quiet routine's check: the watch's agent, else a single chat's own. Null: a room with no agent named. */
  private async probeAgent(routine: Routine): Promise<string | null> {
    if (routine.watch?.agent) return routine.watch.agent
    if (routine.target.kind !== 'chat') return null
    const chat = await this.d.chats.get(routine.target.chatId)
    return chat && !isGroup(chat) ? chat.agentName : null
  }

  /**
   * A quiet run: the check goes to a probe, behind any earlier probe in the same chat (one at a time per chat, so two watches
   * never fork the chat's session together). Returns the open run at once, as a visible run does: a probe takes minutes, and the
   * scheduler's tick must not wait for it.
   */
  private async quiet(routine: Routine, run: RoutineRun): Promise<RoutineRun> {
    const chatId = routine.target.kind === 'chat' ? routine.target.chatId : ''
    this.probes.set(run.id, { routineId: routine.id, chatId })
    try {
      await this.d.store.addRun(run)
      this.d.changed()
    } catch (error) {
      this.probes.delete(run.id)
      await this.finish(run, 'failed', error instanceof Error ? error.message : String(error))
      return run
    }
    const queued = (this.probeQueues.get(chatId) ?? Promise.resolve()).then(() => this.probeRun(routine, run, chatId))
    const tail = queued.catch(logError).finally(() => {
      this.probes.delete(run.id)
      if (this.probeQueues.get(chatId) === tail) this.probeQueues.delete(chatId)
    })
    this.probeQueues.set(chatId, tail)
    return run
  }

  private async probeRun(routine: Routine, run: RoutineRun, chatId: string): Promise<void> {
    const abort = new AbortController()
    this.probeAborts.add(abort)
    try {
      if (this.stopped) return
      const remembered = routine.watch?.remembered
      if (remembered) this.rememberedAborts.add(abort)
      // The switch off: no probe and no spend, whether the schedule or Run now started it.
      if (remembered && this.d.remembered && !this.d.remembered.enabled()) return await this.skipRun(routine, run, 'off')
      if (remembered && this.d.remembered && (await this.d.remembered.overBudget())) return await this.skipRun(routine, run, 'budget')
      const chat = await this.d.chats.get(chatId)
      if (!chat) return await this.chatGone(routine, run)
      // Before the return time the refresh waits. Once it is due, the chat reseeds and this probe runs on Claude.
      if (engineReturnPending(chat) && !engineReturnDue(chat, this.d.now())) {
        if (await this.d.store.updateRun(routine.id, run.id, { status: 'skipped', endedAt: this.d.now() })) this.d.changed()
        return
      }
      if (engineReturnDue(chat, this.d.now())) await this.d.returnToClaude?.(chatId)
      // These can never succeed on a retry: the user hears of them at once, not after two silent days.
      // An asked chat belongs to the agent that asked, as for a visible run.
      if (isAsked(chat) || isEmbedChat(chat)) return await this.quietFailed(run, 'This chat is read-only', chatId)
      const agent = await this.probeAgent(routine)
      if (agent === null) return await this.quietFailed(run, 'A quiet routine in a room needs an agent', chatId)
      if (!this.d.probe) return await this.quietFailed(run, 'Quiet routines are not available', chatId)
      const runs = (await this.d.store.runs())[routine.id] ?? []
      const latestRem = remembered ? ((await this.d.store.get(routine.id))?.watch?.remembered ?? remembered) : undefined
      const message = latestRem
        ? rememberedProbeMessage(latestRem, routine.prompt, routine.timeZone)
        : probeMessage(routine.prompt, lastFinding(runs, routine.timeZone))
      // It never rejects; a throw is still a failed check, never a crashed run.
      const end = await Promise.resolve()
        .then(() =>
          this.d.probe!(chatId, agent, message, {
            signal: abort.signal,
            timeoutMs: WATCH_PROBE_TIMEOUT_MS,
            ...(latestRem ? { fresh: true as const } : {})
          })
        )
        .catch((error: unknown): ProbeEnd => failedEnd(error))
      if (latestRem) this.recordSpend(end.costUsd)
      if (this.stopped) return
      // Switched off while it ran: nothing it found is kept or held (the seen list stays as it was too).
      if (latestRem && this.d.remembered && !this.d.remembered.enabled()) return await this.skipRun(routine, run, 'off')
      await this.conclude(routine, run, chatId, end, runs)
    } catch (error) {
      // Anything unexpected before the probe ran is a failed check like a failed probe: it counts toward the streak.
      if (!this.stopped) await this.failedCheck(routine, run, chatId, error)
    } finally {
      this.probeAborts.delete(abort)
      this.rememberedAborts.delete(abort)
    }
  }

  private async skipRun(routine: Routine, run: RoutineRun, skipReason: SkipReason): Promise<void> {
    if (await this.d.store.updateRun(routine.id, run.id, { status: 'skipped', skipReason, endedAt: this.d.now() })) this.d.changed()
  }

  /** What a finished probe means for its run, and the visible turn it may post. */
  private async conclude(routine: Routine, run: RoutineRun, chatId: string, end: ProbeEnd, runs: RoutineRun[]): Promise<void> {
    const remembered = routine.watch?.remembered
    const outcome = quietOutcome(end, failStreakOf(runs, run.id), Boolean(remembered))
    const patch: Partial<RoutineRun> = {
      verdict: outcome.verdict,
      costUsd: end.costUsd,
      ...(outcome.summary !== undefined ? { summary: outcome.summary } : {}),
      ...(outcome.error !== undefined ? { error: outcome.error } : {})
    }
    if (remembered) {
      const now = this.d.now()
      const parsed = readSeen(end.answer, now)
      const isFinding = outcome.verdict === 'changed' || outcome.verdict === 'done'
      if (isFinding && !(await this.d.chats.get(chatId))) return await this.chatGone(routine, run)
      if (parsed.seen.length > 0 || isFinding || outcome.switchOff) {
        const updatedRoutine = await this.d.store.update(routine.id, (r) => {
          if (!r.watch?.remembered) return outcome.switchOff ? switchedOff(r) : null
          const rem = {
            ...r.watch.remembered,
            ...(parsed.seen.length > 0 ? { seen: mergeSeen(r.watch.remembered.seen, parsed.seen) } : {}),
            ...(isFinding ? { lastNewAt: now } : {})
          }
          const next: Routine = {
            ...r,
            watch: { ...r.watch, remembered: rem },
            ...(isFinding ? { endsAt: rememberedEnd(r.watch.createdAt, now) } : {})
          }
          return outcome.switchOff ? switchedOff(next) : next
        })
        if (updatedRoutine) this.d.changed()
      }
      if (isFinding) {
        const updatedRun = await this.d.store.updateRun(routine.id, run.id, { ...patch, status: 'done', held: true, endedAt: now })
        if (updatedRun) {
          this.d.changed()
          await this.d.remembered?.found({
            routineId: routine.id,
            runId: run.id,
            chatId,
            body: readVerdict(parsed.answer).body,
            foundAt: now
          })
        }
        return
      }
      const ended: Partial<RoutineRun> =
        outcome.status === 'skipped'
          ? { status: 'skipped', skipReason: 'limit', costUsd: end.costUsd }
          : { ...patch, status: outcome.status }
      if (await this.d.store.updateRun(routine.id, run.id, { ...ended, endedAt: now })) this.d.changed()
      return
    }
    if (outcome.turn === 'none') {
      const ended: Partial<RoutineRun> =
        outcome.status === 'skipped'
          ? { status: 'skipped', skipReason: 'limit', costUsd: end.costUsd }
          : { ...patch, status: outcome.status }
      if (await this.d.store.updateRun(routine.id, run.id, { ...ended, endedAt: this.d.now() })) this.d.changed()
      return
    }
    // Re-read: the chat may have been deleted while the probe ran.
    const now = await this.d.chats.get(chatId)
    if (!now) return await this.chatGone(routine, run)
    // Off before the turn goes in, so the turn's "the watch is now off" is already true.
    if (outcome.switchOff && (await this.d.store.update(routine.id, (r) => switchedOff(r)))) this.d.changed()
    const body = readVerdict(end.answer).body
    const text =
      outcome.turn === 'approval'
        ? approvalTurn(routine.name, routine.prompt)
        : outcome.turn === 'failing'
          ? failingTurn(routine.name, outcome.error ?? 'unknown error')
          : changedTurn(routine.name, outcome.turn, body)
    await this.postTurn(routine, run, now, text, patch)
  }

  /** The check failed before or around the probe (not in it): the same path as a failed probe, streak and failing turn included. */
  private async failedCheck(routine: Routine, run: RoutineRun, chatId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    try {
      // A throw after the run's turn went in leaves that turn to settle the run.
      const stored = await this.d.store.getRun(routine.id, run.id)
      if (stored?.messageId || (stored && stored.status !== 'running')) return
      const runs = (await this.d.store.runs())[routine.id] ?? []
      await this.conclude(routine, run, chatId, failedEnd(error), runs)
    } catch {
      await this.quietFailed(run, message).catch(logError)
    }
  }

  /**
   * A quiet run that failed with no turn. `chatId`: a failure that can never succeed (a setup the routine cannot run in), which
   * notifies at once; a transient one goes through `failedCheck` and only the second in a row speaks, in the chat.
   */
  private async quietFailed(run: RoutineRun, error: string, chatId?: string): Promise<void> {
    if (await this.d.store.updateRun(run.routineId, run.id, { status: 'failed', verdict: 'unclear', error, endedAt: this.d.now() })) {
      this.d.changed()
      if (chatId !== undefined) this.failed(run.routineId, chatId, 'start')
    }
  }

  /** The chat is gone: nothing to watch for, so the routine goes off rather than failing at every run. */
  private async chatGone(routine: Routine, run: RoutineRun): Promise<void> {
    await this.d.store.update(routine.id, (r) => switchedOff(r))
    if (await this.d.store.updateRun(routine.id, run.id, { status: 'failed', error: 'The chat is gone', endedAt: this.d.now() })) {
      this.d.changed()
    }
  }

  /**
   * Sends a visible routine turn that the run follows from here (the same path as a normal run's message, so settle, the usage
   * limit and approval waits all apply). In a room it is addressed to the watch's agent.
   */
  private async postTurn(
    routine: Routine,
    run: RoutineRun,
    chat: ChatMeta,
    text: string,
    patch: Partial<RoutineRun>,
    delivery?: ActiveRun['delivery']
  ): Promise<boolean> {
    const messageId = this.d.newId()
    run.chatId = chat.id
    run.messageId = messageId
    this.addActive(chat.id, run.id, { routineId: routine.id, messageId, ...(delivery ? { delivery } : {}) })
    if (!(await this.d.store.updateRun(routine.id, run.id, { ...patch, chatId: chat.id, messageId }))) {
      this.removeActive(chat.id, run.id) // the routine was deleted
      return false
    }
    this.d.changed()
    const to = isGroup(chat) && routine.watch ? `@${routine.watch.agent} ` : ''
    // A remembered delivery's instruction is the agent's alone: hidden as a Run result is, so the chat shows only the reply.
    const sent = delivery
      ? this.d.tasks.submit(chat.id, to + text, [], undefined, messageId, undefined, undefined, 'routine', undefined, {
          run: { processId: routine.id, remembered: true }
        })
      : this.d.tasks.submit(chat.id, to + text, [], undefined, messageId, undefined, undefined, 'routine')
    void sent.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      void this.serialize(chat.id, () => this.finish(run, 'failed', message, 'start')).catch(logError)
    })
    return true
  }

  /** The chat is paused, and the pause landed in this message's turn, the last one. */
  private async landedPaused(chat: ChatMeta, messageId: string): Promise<boolean> {
    if (chat.pause !== 'paused') return false
    const turn = turnOf(await this.items(chat.id), messageId)
    return turn !== null && !turn.over && pausedIn(turn.items)
  }

  private async target(routine: Routine): Promise<ChatMeta> {
    const target = routine.target
    const loadable = async (names: string[]): Promise<AgentSummary[]> => {
      const agents = await this.d.agents()
      for (const name of names) {
        const agent = agents.find((row) => row.name === name && row.error === null)
        if (!agent) throw new Error(`Agent "${name}" not found`)
        if (isLocalAgent(agent)) throw new Error(LOCAL_REFUSALS.userOnly(name))
      }
      return agents
    }
    if (target.kind === 'chat') {
      const chat = await this.d.chats.get(target.chatId)
      if (!chat) throw new Error('Chat not found')
      if (chatSource(chat) === 'private') throw new Error(PRIVATE_REFUSAL)
      // An asked chat belongs to the agent that asked, so a routine saved before the rule must not write into it.
      if (isAsked(chat) || isEmbedChat(chat)) throw new Error('This chat is read-only')
      // A group room runs with the members it has left; a single chat has no one else to answer.
      if (!isGroup(chat)) await loadable([chat.agentName])
      return chat
    }

    if (target.kind === 'new-group') refuseZumiBot(target.members) // a routine saved before the rule, or edited by hand
    const agents = await loadable(target.kind === 'new-chat' ? [target.agent] : target.members)
    // Read at run time, so it covers the editor's and Zumi Bot's saves and a member switched to Codex after the save.
    if (target.kind === 'new-group') refuseCodexMembers(target.members, agents, this.d.caps)

    const chat =
      target.kind === 'new-chat'
        ? await this.d.chats.create(target.agent, this.d.builtInCwd(target.agent) ?? (await runFolder(target.cwd, this.d.freshFolder)))
        : await this.d.chats.createGroup(target.members, await runFolder(target.cwd, this.d.freshFolder), target.role)
    const title = target.title ?? defaultRunTitle(routine.name, routine.timeZone, this.d.now())
    const named = await this.d.chats.update(chat.id, { title })
    if (target.kind === 'new-group' && target.section && this.d.placeRoom) {
      // Only where it shows: a failed sidebar write must not fail the run, which goes on in the room either way.
      try {
        await this.d.placeRoom(named.id, target.section)
      } catch (err) {
        console.error('placing a routine room failed:', err instanceof Error ? err.message : err)
      }
    }
    return named
  }

  private addActive(chatId: string, runId: string, run: ActiveRun): void {
    const runs = this.active.get(chatId) ?? new Map<string, ActiveRun>()
    runs.set(runId, run)
    this.active.set(chatId, runs)
  }

  private releaseStarting(routineId: string): void {
    const count = (this.starting.get(routineId) ?? 1) - 1
    if (count > 0) this.starting.set(routineId, count)
    else this.starting.delete(routineId)
  }

  private removeActive(chatId: string | null, runId: string): void {
    if (!chatId) return
    const runs = this.active.get(chatId)
    runs?.get(runId)?.timer?.clear()
    runs?.delete(runId)
    if (runs?.size === 0) this.active.delete(chatId)
  }

  private async finish(run: RoutineRun, status: 'done' | 'failed', error?: string, cause?: RoutineFailure['cause']): Promise<void> {
    const active = run.chatId ? this.active.get(run.chatId)?.get(run.id) : undefined
    const updated = await this.d.store.updateRun(run.routineId, run.id, {
      status,
      ...(error !== undefined ? { error } : {}),
      endedAt: this.d.now()
    })
    if (updated) {
      run.status = status
      run.endedAt = updated.endedAt
      if (error !== undefined) run.error = error
      this.d.changed()
      if (status === 'failed' && cause) this.failed(run.routineId, run.chatId, cause)
    }
    if (active) this.reportDeliverySpend(active, updated)
    this.removeActive(run.chatId, run.id)
  }

  /**
   * Ends the run from its own turn's items: a usage limit by the routine's policy, else the first error, else a stop or
   * a shutdown, else done. A turn the user paused (with no error but a limit) is not over: the run waits for Resume.
   */
  private async settle(chatId: string, runId: string, turn: ChatItem[]): Promise<void> {
    const errors = turn.filter((item): item is Extract<ChatItem, { type: 'error' }> => item.type === 'error')
    const limits = errors.flatMap((item) => (item.limit ? [item.limit] : []))
    // A paused chat sends nothing by itself, so a limit that ended a pausing turn is waited out by Resume, not the reset.
    if (limits.length === errors.length && pausedIn(turn)) return this.pauseRun(chatId, runId)
    // Only when the limit is all that went wrong: waiting out another error would only hit it again.
    if (errors.length > 0 && limits.length === errors.length && (await this.limitHit(chatId, runId, limits))) return
    const error = errors[0]
    if (error) await this.finishById(chatId, runId, 'failed', error.text, 'turn')
    else if (turn.some((item) => item.type === 'notice' && item.kind === 'stopped')) {
      await this.finishById(chatId, runId, 'failed', 'Stopped', 'user')
    } else if (turn.some((item) => item.type === 'notice' && item.kind === 'interrupted')) {
      // Same text as recover(): stopAll interrupts a turn only when the server goes down.
      await this.finishById(chatId, runId, 'failed', 'Interrupted by a restart', 'restart')
    } else await this.finishById(chatId, runId, 'done')
  }

  /** Silent: the user paused the run on purpose, and it is not over. Resume (chatResumed) carries it on. */
  private async pauseRun(chatId: string, runId: string): Promise<void> {
    const active = this.active.get(chatId)?.get(runId)
    if (!active) return
    if (!(await this.d.store.updateRun(active.routineId, runId, { status: 'paused' }))) {
      this.removeActive(chatId, runId) // the routine was deleted
      return
    }
    active.paused = true
    this.d.changed()
  }

  /** Skips the run, or makes it wait for the reset. False: it ends failed like any error (reset unknown, too many waits). */
  private async limitHit(chatId: string, runId: string, limits: LimitHit[]): Promise<boolean> {
    const active = this.active.get(chatId)?.get(runId)
    if (!active) return true
    if (limitPolicyOf(await this.d.store.get(active.routineId)) === 'skip') {
      await this.skipById(chatId, runId, 'limit')
      return true
    }
    const resets = limits.map((l) => l.resetsAt)
    const waits = (active.waits ?? 0) + 1
    if (resets.some((at) => at === null) || waits > ROUTINE_MAX_LIMIT_WAITS) return false
    // A room waits for the last member's reset: continuing earlier would stop that member again.
    const resumeAt = resumeTime(limits, this.d.now())
    if (!(await this.d.store.updateRun(active.routineId, runId, { status: 'limited', resumeAt, waits }))) {
      this.removeActive(chatId, runId) // the routine was deleted
      return true
    }
    active.waits = waits
    this.d.changed()
    this.arm(chatId, runId, active, resumeAt)
    return true
  }

  private arm(chatId: string, runId: string, active: ActiveRun, resumeAt: number): void {
    active.timer?.clear()
    active.resumeAt = resumeAt
    if (this.stopped) return
    const ms = Math.min(MAX_TIMER_MS, Math.max(0, resumeAt - this.d.now()))
    const set =
      this.d.setTimer ??
      ((fn: () => void, delay: number) => {
        const t = setTimeout(fn, delay)
        t.unref()
        return { clear: () => clearTimeout(t) }
      })
    active.timer = set(() => {
      active.timer = null
      if (this.stopped) return
      if (ms === MAX_TIMER_MS)
        this.arm(chatId, runId, active, resumeAt) // longer than one timer can hold
      else void this.serialize(chatId, () => this.resume(chatId, runId)).catch(logError)
    }, ms)
  }

  /** Sends `continue` into the run's chat (to each member the limit stopped, in a room); the run follows that turn. */
  private async resume(chatId: string, runId: string): Promise<void> {
    const active = this.active.get(chatId)?.get(runId)
    if (!active || active.resumeAt === undefined || this.stopped) return
    const turn = turnOf(await this.items(chatId), active.messageId)
    if (!turn) {
      if (!(await this.finishIfReplaced(chatId, runId, active.messageId)))
        await this.finishById(chatId, runId, 'failed', 'Chat not found', 'start')
      return
    }
    if (turn.over) return this.continuedByHand(chatId, runId)
    // A paused chat sends nothing by itself, and a `continue` here would end its pause: the user's hold wins.
    if ((await this.d.chats.get(chatId))?.pause !== undefined) return this.continuedByHand(chatId, runId)
    const messageId = this.d.newId()
    if (!(await this.d.store.updateRun(active.routineId, runId, { status: 'running', messageId, resumeAt: undefined }))) {
      this.removeActive(chatId, runId)
      return
    }
    active.messageId = messageId
    delete active.resumeAt
    this.d.changed()
    const limits = turn.items.flatMap((item) => (item.type === 'error' && item.limit ? [item.limit] : []))
    void this.d.tasks
      .submit(chatId, continueText(limits), [], undefined, messageId, undefined, undefined, 'routine')
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        void this.serialize(chatId, () => this.finishById(chatId, runId, 'failed', message, 'start')).catch(logError)
      })
  }

  // Silent like a stop: the user took the chat over, so nothing is left for the routine to report.
  private continuedByHand(chatId: string, runId: string): Promise<void> {
    return this.finishById(chatId, runId, 'failed', 'Continued by hand', 'user')
  }

  private async skipById(chatId: string, runId: string, skipReason: SkipReason): Promise<void> {
    const active = this.active.get(chatId)?.get(runId)
    if (!active) return
    const updated = await this.d.store.updateRun(active.routineId, runId, { status: 'skipped', skipReason, endedAt: this.d.now() })
    if (updated) this.d.changed()
    this.reportDeliverySpend(active, updated)
    this.removeActive(chatId, runId)
  }

  /**
   * An edit or resend moves the run's message into the hidden versions, so its turn never shows again: the run would
   * stay unfinished (and count toward the cap). The hidden items only settle the status, never feed a prompt.
   */
  private async finishIfReplaced(chatId: string, runId: string, messageId: string): Promise<boolean> {
    const hidden = hiddenItems(await this.d.chats.loadVersions(chatId))
    if (!hidden.some((item) => item.type === 'user' && item.id === messageId)) return false
    await this.finishById(chatId, runId, 'failed', 'Replaced by an edit or resend', 'user')
    return true
  }

  private async finishById(
    chatId: string,
    runId: string,
    status: 'done' | 'failed',
    error?: string,
    cause?: RoutineFailure['cause']
  ): Promise<void> {
    const active = this.active.get(chatId)?.get(runId)
    if (!active) return
    const updated = await this.changeStatus(active.routineId, runId, status, error, true, cause, chatId)
    this.reportDeliverySpend(active, updated)
    this.removeActive(chatId, runId)
  }

  private async changeStatus(
    routineId: string,
    runId: string,
    status: RoutineRun['status'],
    error?: string,
    ended = false,
    cause?: RoutineFailure['cause'],
    chatId: string | null = null
  ): Promise<RoutineRun | null> {
    const patch: Partial<RoutineRun> = { status }
    if (error !== undefined) patch.error = error
    if (ended) patch.endedAt = this.d.now()
    const updated = await this.d.store.updateRun(routineId, runId, patch)
    if (updated) {
      this.d.changed()
      if (status === 'failed' && cause) this.failed(routineId, chatId, cause)
    }
    return updated
  }

  private reportDeliverySpend(active: ActiveRun, updated: RoutineRun | null): void {
    if (!active.delivery) return
    const usd = active.delivery.addedUsd > 0 ? active.delivery.addedUsd : Math.max(0, (updated?.costUsd ?? 0) - active.delivery.baseCostUsd)
    this.recordSpend(usd)
  }

  private recordSpend(usd: number): void {
    if (!(usd > 0)) return
    try {
      this.d.remembered?.spent(usd)
    } catch (error) {
      logError(error)
    }
  }

  // Fire and forget: a notification problem must never change how a run ends.
  private failed(routineId: string, chatId: string | null, cause: RoutineFailure['cause']): void {
    try {
      this.d.onFailed?.({ routineId, chatId, cause })
    } catch (error) {
      logError(error)
    }
  }

  private serialize(chatId: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.eventQueues.get(chatId) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    this.eventQueues.set(
      chatId,
      next.catch(() => undefined)
    )
    return next
  }
}

/**
 * A run's own turn: the items after its message up to the next user message. Only real sends add user items, and a
 * chat (a group room too) takes one send per run, so the next one starts a new turn and this one is over.
 */
function turnOf(items: ChatItem[], messageId: string): { items: ChatItem[]; over: boolean } | null {
  const index = items.findIndex((item) => item.id === messageId && item.type === 'user')
  if (index < 0) return null
  const next = items.findIndex((item, at) => at > index && item.type === 'user')
  return { items: items.slice(index + 1, next < 0 ? undefined : next), over: next >= 0 }
}

/** The user's pause landed in these items. */
function pausedIn(items: ChatItem[]): boolean {
  return items.some((item) => item.type === 'notice' && item.kind === 'userPaused')
}

/** A probe that threw: a failed check with its message. */
function failedEnd(error: unknown): ProbeEnd {
  return { ok: false, answer: '', error: error instanceof Error ? error.message : String(error), needsApproval: false, costUsd: 0 }
}

function logError(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error))
}
