import {
  cleanInputText,
  INPUT_COMMAND_MAX,
  INPUT_PROMPT_MAX,
  inputKindOf,
  type InputProgram,
  type InputRequest,
  type InputStatus
} from '@zumibot/shared/terminalInput'

export interface InputOwner {
  chatId: string
  turnId: string
  agent: () => string
}

export type InputFailure = 'cancelled' | 'expired' | 'interrupted' | 'unavailable'
export type InputOutcome = { ok: true; value: string } | { ok: false; status: InputFailure }

export interface InputTimers {
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
}

export interface InputRequestsDependencies {
  waitMs: number
  now: () => number
  newId: () => string
  timers?: InputTimers
}

// A few at once per turn (sudo and git in one pipeline); more is a loop nobody can answer.
export const INPUT_PENDING_PER_TURN = 3

type Pending = {
  request: InputRequest
  resolve: (outcome: InputOutcome) => void
  cleanup: () => void
  timer: ReturnType<typeof setTimeout>
  // The pending card is stored before any final update, even when the end comes at once.
  published: Promise<void>
}

const realTimers: InputTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (timer) => clearTimeout(timer)
}

/**
 * The server's pending terminal prompts. An answer lives here only until the waiting helper takes it: it is never put into a
 * card, a log or an error. Cards reach the chat through the callback the attempt registered under its turn id.
 */
export class InputRequests {
  private readonly pending = new Map<string, Pending>()
  private readonly callbacks = new Map<string, (request: InputRequest) => Promise<void>>()
  private readonly timers: InputTimers

  constructor(private readonly deps: InputRequestsDependencies) {
    this.timers = deps.timers ?? realTimers
  }

  registerTurn(turnId: string, onCard: (request: InputRequest) => Promise<void>): () => void {
    this.callbacks.set(turnId, onCard)
    return () => {
      if (this.callbacks.get(turnId) !== onCard) return
      this.callbacks.delete(turnId)
      for (const entry of [...this.pending.values()]) if (entry.request.turnId === turnId) this.finish(entry.request.id, 'interrupted')
    }
  }

  private async publish(request: InputRequest): Promise<void> {
    await this.callbacks.get(request.turnId)?.({ ...request })
  }

  ask(owner: InputOwner, o: { program: InputProgram; prompt: string; command?: string }, signal: AbortSignal): Promise<InputOutcome> {
    if (signal.aborted) return Promise.resolve({ ok: false, status: 'interrupted' })
    // Never a prompt nobody can see: a turn without a card callback cannot be answered.
    if (!this.callbacks.has(owner.turnId)) return Promise.resolve({ ok: false, status: 'unavailable' })
    if ([...this.pending.values()].filter((p) => p.request.turnId === owner.turnId).length >= INPUT_PENDING_PER_TURN)
      return Promise.resolve({ ok: false, status: 'unavailable' })
    const prompt = cleanInputText(o.prompt, INPUT_PROMPT_MAX)
    const command = o.command === undefined ? '' : cleanInputText(o.command, INPUT_COMMAND_MAX)
    const request: InputRequest = {
      id: this.deps.newId(),
      chatId: owner.chatId,
      turnId: owner.turnId,
      agent: owner.agent(),
      kind: inputKindOf(o.program, prompt),
      program: o.program,
      prompt,
      ...(command ? { command } : {}),
      createdAt: this.deps.now(),
      status: 'pending'
    }
    return new Promise((resolve) => {
      const abort = () => this.finish(request.id, 'interrupted')
      signal.addEventListener('abort', abort, { once: true })
      const published = this.publish(request)
      const timer = this.timers.setTimeout(() => this.finish(request.id, 'expired'), this.deps.waitMs)
      this.pending.set(request.id, { request, resolve, cleanup: () => signal.removeEventListener('abort', abort), timer, published })
      // A card that cannot be stored must not leave the program waiting for an answer nobody can give.
      void published.catch(() => this.finish(request.id, 'interrupted'))
    })
  }

  /** A login link: a card with nothing to answer. False when the turn has no card to show it on. */
  async link(owner: InputOwner, url: string): Promise<boolean> {
    if (!this.callbacks.has(owner.turnId)) return false
    const request: InputRequest = {
      id: this.deps.newId(),
      chatId: owner.chatId,
      turnId: owner.turnId,
      agent: owner.agent(),
      kind: 'link',
      prompt: '',
      url,
      createdAt: this.deps.now(),
      status: 'link'
    }
    try {
      await this.publish(request)
      return true
    } catch {
      return false
    }
  }

  /** Send (a value) or Cancel (null); false = nothing waiting for this chat under that id (a stale click). */
  answer(chatId: string, requestId: string, value: string | null): boolean {
    const entry = this.pending.get(requestId)
    if (!entry || entry.request.chatId !== chatId) return false
    if (value === null) this.finish(requestId, 'cancelled')
    else this.finish(requestId, 'answered', value)
    return true
  }

  stopChat(chatId: string): void {
    for (const entry of [...this.pending.values()]) if (entry.request.chatId === chatId) this.finish(entry.request.id, 'interrupted')
  }

  pendingIds(chatId: string): string[] {
    return [...this.pending.values()].filter((p) => p.request.chatId === chatId).map((p) => p.request.id)
  }

  close(): void {
    for (const entry of [...this.pending.values()]) this.finish(entry.request.id, 'interrupted')
  }

  private finish(id: string, status: Exclude<InputStatus, 'pending' | 'link'>, value?: string): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    entry.cleanup()
    this.timers.clearTimeout(entry.timer)
    void (async () => {
      try {
        await entry.published
      } catch {
        /* Still release the waiter when storing the card failed. */
      }
      entry.request.status = status
      try {
        await this.publish(entry.request)
      } catch {
        /* Storing must not strand a program. */
      }
      entry.resolve(value !== undefined ? { ok: true, value } : { ok: false, status: status as InputFailure })
    })()
  }
}
