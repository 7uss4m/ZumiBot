import { isArchived } from '@zumibot/shared/archive'
import { CHECK_REFUSALS, checkError, checkResultText, roundsLeft, type ChatCheck, type ChatCheckState } from '@zumibot/shared/chatCheck'
import type { TurnEnd } from '@zumibot/shared/notify'
import type { RunMark } from '@zumibot/shared/runBlocks'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import type { RunEndEvent } from '../processes/processService'

export interface CheckLoopDeps {
  get(chatId: string): Promise<ChatMeta | null>
  items(chatId: string): Promise<ChatItem[]>
  /** Writes what `fn` returns (null writes nothing) and pushes the chat's meta; resolves with the meta it wrote, else null. */
  patch(chatId: string, fn: (cur: ChatMeta) => Partial<Pick<ChatMeta, 'check' | 'checkState'>> | null): Promise<ChatMeta | null>
  /** Starts the check as a process of the chat's agent; resolves with its id. */
  start(chatId: string, agent: string, messageId: string, command: string): Promise<string>
  stop(chatId: string, processId: string): Promise<unknown>
  /** Posts the hidden result through the chat's task queue, as a Run result goes (`'run'`). */
  submit(chatId: string, text: string, run: RunMark): Promise<unknown>
  /**
   * The check failed: a reached `/reach-goal` goal is not met after all. Resolves with the reopened goal's note for the
   * message, or null (no goal, or it ended as not reached since the check gave up).
   */
  goalFailed?(chatId: string, final: boolean): Promise<string | null>
  /** A turn runs in the chat now: a check that ends meanwhile is stale, the turn's own end runs a new one. */
  running(chatId: string): boolean
  /** The check ended for good this time (passed, gave up or stopped): Autopilot moves its card on (autopilot.md). */
  settled?(chatId: string, status: 'passed' | 'gaveUp' | 'stopped'): void
  ended?(chatId: string, how: 'passed' | 'gaveUp' | 'stopped' | 'notRun', rerun: boolean): void
  now(): number
}

/** The turns a check follows: a single chat's own, never a room, an ask, a workflow step or a council member. */
const follows = (e: TurnEnd, meta: ChatMeta): meta is ChatMeta & { check: ChatCheck } =>
  e.outcome === 'ok' &&
  !e.asked &&
  !e.workflow &&
  !e.council &&
  !meta.group &&
  !meta.asked &&
  !meta.workflow &&
  !isArchived(meta) &&
  meta.check !== undefined

const lastOf = <T extends ChatItem['type']>(items: readonly ChatItem[], type: T): Extract<ChatItem, { type: T }> | undefined => {
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.type === type) return items[i] as Extract<ChatItem, { type: T }>
  return undefined
}

/**
 * The check loop (docs/architecture/chat-check.md): after each of a single chat's turns it runs the chat's check command;
 * a failure goes back to the agent as a hidden message, at most `rounds` times in a row since the user's last message.
 * Failures only log a code, never the command or its output.
 */
export class CheckLoop {
  // One step at a time per chat: a quick check can end before its start has saved the process id, so its end waits.
  private readonly steps = new Map<string, Promise<void>>()

  private readonly reruns = new Map<string, boolean>()
  private readonly reported = new Map<string, string>()

  constructor(private readonly d: CheckLoopDeps) {}

  private step(chatId: string, fn: () => Promise<void>): Promise<void> {
    const next = (this.steps.get(chatId) ?? Promise.resolve()).then(fn)
    const tail = next.catch(() => {})
    this.steps.set(chatId, tail)
    void tail.then(() => {
      if (this.steps.get(chatId) === tail) this.steps.delete(chatId)
    })
    return next
  }

  turnEnded(e: TurnEnd): void {
    void this.step(e.chatId, async () => {
      await this.afterTurn(e)
    }).catch((err: unknown) => console.error('check not started:', codeOf(err)))
  }

  /** Whether this turn has a reply and is eligible to start a check. */
  async follows(e: TurnEnd): Promise<boolean> {
    const meta = await this.d.get(e.chatId)
    return !!meta && follows(e, meta) && lastOf(await this.d.items(e.chatId), 'assistant') !== undefined
  }

  /** Rechecks files changed by a proof, keeping its retries out of automatic proof scheduling. */
  async rerun(chatId: string): Promise<boolean> {
    let started = false
    await this.step(chatId, async () => {
      const meta = await this.d.get(chatId)
      if (!meta) return
      started = await this.afterTurn({ chatId, agent: meta.agentName, outcome: 'ok' }, true)
    })
    return started
  }

  private report(chatId: string, id: string, how: 'passed' | 'gaveUp' | 'stopped' | 'notRun'): void {
    if (this.reported.get(chatId) === id) return
    this.reported.set(chatId, id)
    this.d.ended?.(chatId, how, this.reruns.get(chatId) ?? false)
    this.reruns.delete(chatId)
  }

  /** A process's Run end; only a check's is ours. */
  runEnded(e: RunEndEvent): void {
    if (!e.check) return
    void this.step(e.chatId, () => this.afterCheck(e)).catch((err: unknown) => console.error('check result not handled:', codeOf(err)))
  }

  /**
   * The user attached, changed or cleared the check (`chats:setCheck`). A different command starts the loop over: what runs
   * now is for the old one, so it ends. Only the rounds changing keeps the state.
   */
  set(chatId: string, check: ChatCheck | null): Promise<void> {
    return this.step(chatId, () => this.setNow(chatId, check))
  }

  private async setNow(chatId: string, check: ChatCheck | null): Promise<void> {
    if (check) {
      const bad = checkError(check)
      if (bad) throw new Error(bad)
    }
    const meta = await this.d.get(chatId)
    if (!meta) throw new Error('Chat not found')
    if (meta.group) throw new Error(CHECK_REFUSALS.room)
    const prev = meta.checkState
    const same = check !== null && meta.check?.command === check.command
    await this.d.patch(chatId, () => (same ? { check } : { check: check ?? undefined, checkState: undefined }))
    if (!same && prev?.status === 'running' && prev.processId) {
      await this.d.stop(chatId, prev.processId).catch(() => {})
      this.report(chatId, prev.processId, 'notRun')
    }
  }

  private async afterTurn(e: TurnEnd, rerun = false): Promise<boolean> {
    const meta = await this.d.get(e.chatId)
    if (!meta || !follows(e, meta)) return false
    const items = await this.d.items(e.chatId)
    const reply = lastOf(items, 'assistant')
    if (!reply) return false
    const prev = meta.checkState
    // The turn answered our own result, or a /reach-goal nudge the result reopened: anything the user sent starts over.
    const run = lastOf(items, 'user')?.run
    const retry = prev?.processId != null && run !== undefined && (run.processId === prev.processId || run.goal === true)
    this.reruns.set(e.chatId, rerun || (retry && (this.reruns.get(e.chatId) ?? false)))
    const round = retry && !rerun ? prev.round : 0
    if (prev?.status === 'running' && prev.processId) await this.d.stop(e.chatId, prev.processId).catch(() => {})
    let processId: string
    try {
      processId = await this.d.start(e.chatId, meta.agentName, reply.id, meta.check.command)
    } catch (err) {
      // A limit or a closing chat: the state says it did not run, the next turn tries again.
      await this.d.patch(e.chatId, () => ({ checkState: { status: 'stopped', round, processId: null, at: this.d.now() } }))
      this.d.ended?.(e.chatId, 'notRun', this.reruns.get(e.chatId) ?? false)
      this.reruns.delete(e.chatId)
      console.error('check not started:', codeOf(err))
      return false
    }
    await this.d.patch(e.chatId, () => ({ checkState: { status: 'running', round, processId, at: this.d.now() } }))
    return true
  }

  private async afterCheck(e: RunEndEvent): Promise<void> {
    const meta = await this.d.get(e.chatId)
    const state = meta?.checkState
    // A check the user cleared or replaced, or one a newer turn superseded.
    if (!meta || !meta.check || state?.processId !== e.id) return
    const at = this.d.now()
    if (e.end === null || (e.end.kind === 'stopped' && e.end.by === 'user') || this.d.running(e.chatId) || isArchived(meta)) {
      if (
        await this.d.patch(e.chatId, (cur) =>
          cur.checkState?.processId === e.id ? { checkState: { ...state, status: 'stopped', at } } : null
        )
      ) {
        this.d.settled?.(e.chatId, 'stopped')
        if (!this.d.running(e.chatId)) this.report(e.chatId, e.id, 'stopped')
      }
      return
    }
    if (e.end.kind === 'exit' && e.end.code === 0) {
      if (
        await this.d.patch(e.chatId, (cur) =>
          cur.checkState?.processId === e.id ? { checkState: { status: 'passed', round: 0, processId: e.id, at } } : null
        )
      ) {
        this.d.settled?.(e.chatId, 'passed')
        this.report(e.chatId, e.id, 'passed')
      }
      return
    }
    if (!roundsLeft(meta.check, state)) {
      await this.d.goalFailed?.(e.chatId, true)
      if (
        await this.d.patch(e.chatId, (cur) =>
          cur.checkState?.processId === e.id ? { checkState: { ...state, status: 'gaveUp', at } } : null
        )
      ) {
        this.d.settled?.(e.chatId, 'gaveUp')
        this.report(e.chatId, e.id, 'gaveUp')
      }
      return
    }
    const round = state.round + 1
    await this.d.patch(e.chatId, (cur) =>
      cur.checkState?.processId === e.id ? { checkState: { status: 'failing', round, processId: e.id, at } } : null
    )
    const note = (await this.d.goalFailed?.(e.chatId, false)) ?? null
    const result = checkResultText({ command: e.command, output: e.output, cut: e.cut, end: e.end, round, rounds: meta.check.rounds })
    const text = note === null ? result : `${result}\n\n${note}`
    // Not awaited: a single chat's submit settles at its turn's end, and that turn's end is the next step of this chat.
    void this.d.submit(e.chatId, text, { processId: e.id }).catch((err: unknown) => console.error('check result not sent:', codeOf(err)))
  }
}

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'error'
}
