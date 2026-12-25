import { chatSource } from '@zumibot/shared/privateChat'
import { isArchived } from '@zumibot/shared/archive'
import { leadingCommand } from '@zumibot/shared/commands'
import type { TurnEnd } from '@zumibot/shared/notify'
import { GOAL_CHECK_LEFT, GOAL_TRIES, REACH_GOAL_NAME, goalNudge, goalVerdict, type ChatGoal } from '@zumibot/shared/reachGoal'
import type { RunMark } from '@zumibot/shared/runBlocks'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'

export interface GoalLoopDeps {
  get(chatId: string): Promise<ChatMeta | null>
  items(chatId: string): Promise<ChatItem[]>
  /** Writes what `fn` returns (null writes nothing) and pushes the chat's meta. */
  patch(chatId: string, fn: (cur: ChatMeta) => Partial<Pick<ChatMeta, 'goal'>> | null): Promise<unknown>
  /** Posts the hidden nudge through the chat's task queue, as a Run result goes (`'run'`). */
  submit(chatId: string, text: string, run: RunMark): Promise<unknown>
  now(): number
}

const lastOf = <T extends ChatItem['type']>(items: readonly ChatItem[], type: T): Extract<ChatItem, { type: T }> | undefined => {
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.type === type) return items[i] as Extract<ChatItem, { type: T }>
  return undefined
}

/**
 * The `/reach-goal` loop (docs/architecture/reach-goal.md): after each turn of a chat with a working goal it reads the
 * reply's last line. "Goal reached." ends it; anything else sends the agent back to work with a hidden nudge, until the
 * tries run out. Failures only log a code, never the goal or the reply.
 */
export class GoalLoop {
  // One step at a time per chat, so a Stop never races the turn end that reads the goal.
  private readonly steps = new Map<string, Promise<unknown>>()

  constructor(private readonly d: GoalLoopDeps) {}

  private step<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.steps.get(chatId) ?? Promise.resolve()).then(fn)
    const tail = next.catch(() => {})
    this.steps.set(chatId, tail)
    void tail.then(() => {
      if (this.steps.get(chatId) === tail) this.steps.delete(chatId)
    })
    return next
  }

  /** Resolves true when a nudge went out, so the agent's next turn is the goal's and nothing else should start one. */
  turnEnded(e: TurnEnd): Promise<boolean> {
    return this.step(e.chatId, () => this.afterTurn(e)).catch((err: unknown) => {
      console.error('goal turn not handled:', codeOf(err))
      return false
    })
  }

  /**
   * The chat's check command failed after the goal was reached (chat-check.md): the goal is not met after all. With tries
   * left and the check still sending its output back (`final` false) the goal works again; resolves with it, so the check's
   * message can carry the goal. Else it ends as not reached. A goal that is not `reached` is left as it is.
   */
  checkFailed(chatId: string, final: boolean): Promise<ChatGoal | null> {
    return this.step(chatId, async () => {
      let open: ChatGoal | null = null
      await this.d.patch(chatId, (cur) => {
        const g = cur.goal
        if (!g || g.status !== 'reached') return null
        const at = this.d.now()
        if (final || g.tries >= g.max) return { goal: { ...g, status: 'gaveUp', left: GOAL_CHECK_LEFT, at } }
        open = { ...g, status: 'working', left: GOAL_CHECK_LEFT, at }
        return { goal: open }
      })
      return open
    })
  }

  /** The chip's Stop on a working goal; on an ended one, Dismiss removes it. */
  stop(chatId: string): Promise<void> {
    return this.step(chatId, async () => {
      await this.d.patch(chatId, (cur) => {
        if (!cur.goal) return null
        return cur.goal.status === 'working' ? { goal: { ...cur.goal, status: 'stopped', at: this.d.now() } } : { goal: undefined }
      })
    })
  }

  private async afterTurn(e: TurnEnd): Promise<boolean> {
    if (e.asked || e.workflow || e.council) return false
    const meta = await this.d.get(e.chatId)
    if (!meta || meta.group || chatSource(meta) === 'private') return false
    const items = await this.d.items(e.chatId)
    const user = lastOf(items, 'user')
    const at = this.d.now()
    // The turn that answered `/reach-goal` sets the goal; the server resolved the command, so its text is the goal.
    const starting = user?.command?.builtin === true && user.command.name === REACH_GOAL_NAME && meta.goal?.id !== user.id
    const goal: ChatGoal | undefined = starting
      ? { id: user.id, text: leadingCommand(user.text)?.args ?? '', tries: 0, max: GOAL_TRIES, status: 'working', at }
      : meta.goal
    if (!goal || goal.status !== 'working') return false
    const set = (g: ChatGoal) => this.d.patch(e.chatId, () => ({ goal: g }))
    if (e.outcome !== 'ok' || isArchived(meta)) {
      await set({ ...goal, status: 'stopped', at })
      return false
    }
    const tries = goal.tries + 1
    const verdict = goalVerdict(lastOf(items, 'assistant')?.text ?? '')
    const left = verdict.left !== undefined ? { left: verdict.left } : {}
    const { left: _old, ...base } = goal
    if (verdict.reached) {
      await set({ ...base, tries, status: 'reached', at })
      return false
    }
    if (tries >= goal.max) {
      await set({ ...base, ...left, tries, status: 'gaveUp', at })
      return false
    }
    const next: ChatGoal = { ...base, ...left, tries, status: 'working', at }
    await set(next)
    // Not awaited: a single chat's submit settles at its turn's end, and that turn's end is the next step of this chat.
    void this.d
      .submit(e.chatId, goalNudge(next), { processId: goal.id, goal: true })
      .catch((err: unknown) => console.error('goal nudge not sent:', codeOf(err)))
    return true
  }
}

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'error'
}
