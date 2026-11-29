import { TURN_COST_THROTTLE_MS, turnKey, type TurnCost } from '@zumibot/shared/missionControl'

export interface TurnCostsDeps {
  emit(c: TurnCost): void
  now(): number
  setTimer(fn: () => void, ms: number): { clear(): void }
}

interface Entry {
  chatId: string
  agent: string
  startedAt: number
  endedAt?: number
  // Exact costs of finished attempts; `open` holds the live estimates of attempts not yet given an exact cost.
  settled: number
  open: Map<string, number>
  timer?: { clear(): void }
}

// In-memory cost of each chat+agent's current or last turn. A restart forgets it.
export class TurnCosts {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly d: TurnCostsDeps) {}

  start(chatId: string, agent: string): void {
    const key = turnKey(chatId, agent)
    this.entries.get(key)?.timer?.clear()
    const e: Entry = { chatId, agent, startedAt: this.d.now(), settled: 0, open: new Map() }
    this.entries.set(key, e)
    this.emitNow(e)
  }

  live(attempt: string, chatId: string, agent: string, usd: number): void {
    const e = this.entry(chatId, agent)
    e.open.set(attempt, (e.open.get(attempt) ?? 0) + usd)
    this.emitThrottled(e)
  }

  exact(attempt: string, chatId: string, agent: string, usd: number): void {
    const e = this.entry(chatId, agent)
    e.open.delete(attempt)
    e.settled += usd
    this.emitThrottled(e)
  }

  end(chatId: string, agent: string): void {
    const e = this.entries.get(turnKey(chatId, agent))
    if (!e) return
    e.endedAt = this.d.now()
    this.emitNow(e)
  }

  list(): TurnCost[] {
    return [...this.entries.values()].map(snapshot)
  }

  // No emit: the chat is gone, so nobody shows it.
  forget(chatId: string): void {
    for (const [key, e] of this.entries) {
      if (e.chatId !== chatId) continue
      e.timer?.clear()
      this.entries.delete(key)
    }
  }

  // A call whose start was missed (a turn begun before this service saw it) still counts.
  private entry(chatId: string, agent: string): Entry {
    const key = turnKey(chatId, agent)
    let e = this.entries.get(key)
    if (!e) {
      e = { chatId, agent, startedAt: this.d.now(), settled: 0, open: new Map() }
      this.entries.set(key, e)
    }
    return e
  }

  // Leading-edge hold: the first change arms the timer, later ones ride along, the timer sends the latest value.
  private emitThrottled(e: Entry): void {
    if (e.timer) return
    e.timer = this.d.setTimer(() => {
      e.timer = undefined
      this.d.emit(snapshot(e))
    }, TURN_COST_THROTTLE_MS)
  }

  private emitNow(e: Entry): void {
    e.timer?.clear()
    e.timer = undefined
    this.d.emit(snapshot(e))
  }
}

function snapshot(e: Entry): TurnCost {
  let usd = e.settled
  for (const v of e.open.values()) usd += v
  const out: TurnCost = { chatId: e.chatId, agent: e.agent, usd, startedAt: e.startedAt }
  if (e.endedAt !== undefined) out.endedAt = e.endedAt
  return out
}
